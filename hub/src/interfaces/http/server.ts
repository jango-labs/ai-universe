import crypto from 'node:crypto';
import http from 'node:http';
import type { App } from '../../app.ts';
import fs from 'node:fs';
import path from 'node:path';
import { handleMcp, type JsonRpc, type McpSession } from '../mcp/protocol.ts';
import { handleApi } from './api.ts';
import { COOKIE, Pairing, type PairingOptions } from './session.ts';

/** Device token format: hd_<deviceId>.<secret>. Only a hash of <secret> is stored. */
export function hashSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex');
}

export function createDevice(app: App, name: string, canApprove: boolean): { id: string; token: string } {
  if (!/^[A-Za-z0-9 ._-]{1,40}$/.test(name)) throw new Error('Device name: 1-40 letters, digits, space . _ -');
  const id = crypto.randomBytes(6).toString('hex');
  const secret = crypto.randomBytes(32).toString('base64url');
  app.db
    .prepare('INSERT INTO devices (id, name, token_hash, can_approve, created_at) VALUES (?,?,?,?,?)')
    .run(id, name, hashSecret(secret), canApprove ? 1 : 0, app.clock.now().toISOString());
  return { id, token: `hd_${id}.${secret}` };
}

export function revokeDevice(app: App, nameOrId: string): boolean {
  const r = app.db.prepare('UPDATE devices SET revoked_at = ? WHERE (id = ? OR name = ?) AND revoked_at IS NULL').run(app.clock.now().toISOString(), nameOrId, nameOrId);
  return Number(r.changes) === 1;
}

interface Device {
  id: string;
  name: string;
  can_approve: number;
}

function parseCookie(h: string | undefined, name: string): string | undefined {
  for (const part of (h ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

function authenticate(app: App, header: string | undefined, cookieHeader?: string): { device: Device; via: 'bearer' | 'cookie' } | null {
  const bearer = /^Bearer (hd_[a-f0-9]{12}\.[A-Za-z0-9_-]{20,})$/.exec(header ?? '')?.[1];
  const cookie = parseCookie(cookieHeader, COOKIE);
  const token = bearer ?? cookie;
  if (!token) return null;
  const d = authenticateToken(app, token);
  return d ? { device: d, via: bearer ? 'bearer' : 'cookie' } : null;
}

function authenticateToken(app: App, token: string): Device | null {
  const m = /^hd_([a-f0-9]{12})\.([A-Za-z0-9_-]{20,})$/.exec(token);
  if (!m) return null;
  const row = app.db.prepare('SELECT id, name, can_approve, token_hash, revoked_at FROM devices WHERE id = ?').get(m[1]) as
    | (Device & { token_hash: string; revoked_at: string | null })
    | undefined;
  // Always do one hash comparison so unknown ids and wrong secrets take similar time.
  const given = Buffer.from(hashSecret(m[2]!), 'hex');
  const stored = Buffer.from(row?.token_hash ?? '0'.repeat(64), 'hex');
  const same = given.length === stored.length && crypto.timingSafeEqual(given, stored);
  if (!row || !same || row.revoked_at) return null;
  app.db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(app.clock.now().toISOString(), row.id);
  return { id: row.id, name: row.name, can_approve: row.can_approve };
}

function send(res: http.ServerResponse, code: number, body: unknown): void {
  const s = JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(s) });
  res.end(s);
}

async function readJson(req: http.IncomingMessage, max = 16 * 1024): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  let tooLarge = false;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) { tooLarge = true; chunks.length = 0; if (size > max * 4) throw new Error('too large'); continue; } // keep reading (and dropping) so the sender gets our answer, not a dropped connection
    chunks.push(c as Buffer);
  }
  if (tooLarge) throw new Error('too large');
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

async function readText(req: http.IncomingMessage, max: number): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  let tooLarge = false;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) { tooLarge = true; chunks.length = 0; if (size > max * 2) break; continue; } // keep reading so the sender gets our answer
    if (!tooLarge) chunks.push(c as Buffer);
  }
  if (tooLarge) throw new Error('too large');
  return Buffer.concat(chunks).toString('utf8');
}

function hostAllowed(app: App, hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const host = hostHeader.replace(/:\d+$/, '').toLowerCase();
  if (host === '127.0.0.1' || host === 'localhost' || host === '[::1]') return true;
  if (host.endsWith('.ts.net')) return true;
  return app.config.http.allowedHosts.map((h) => h.toLowerCase()).includes(host);
}

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
const UI_DIR = path.resolve(import.meta.dirname, '..', '..', '..', 'ui');
const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
};

/** Serve the dashboard's own files only, never anything outside the ui folder. */
function serveStatic(pathname: string, res: http.ServerResponse): boolean {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/ui\//, '');
  const file = path.resolve(UI_DIR, rel);
  if (!file.startsWith(UI_DIR + path.sep) || rel.includes('\0')) { send(res, 404, { error: 'not found' }); return true; }
  let data: Buffer;
  try { if (!fs.statSync(file).isFile()) throw new Error('x'); data = fs.readFileSync(file); } catch { send(res, 404, { error: 'not found' }); return true; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'content-length': data.length, ...SECURITY_HEADERS });
  res.end(data);
  return true;
}

export interface ServerOptions {
  pairing?: PairingOptions;
}

export function createHubServer(app: App, opts: ServerOptions = {}): http.Server {
  const pairing = new Pairing(app, opts.pairing);
  const failures = new Map<string, { n: number; since: number }>();
  const mcpSessions = new Map<string, McpSession>();
  return http.createServer(async (req, res) => {
    try {
      // Guard against DNS-rebinding: only expected Host names are served.
      if (!hostAllowed(app, req.headers.host)) return send(res, 421, { error: 'unexpected host' });

      const peer = req.socket.remoteAddress ?? 'unknown';
      const f = failures.get(peer);
      const nowMs = app.clock.now().getTime();
      if (f && nowMs - f.since < 60_000 && f.n >= 5) return send(res, 429, { error: 'too many failed attempts' });

      // Second factor: if Tailscale identity headers are present, they must match the owner's allow-list.
      const tsLogin = req.headers['tailscale-user-login'];
      const allowed = app.config.http.tailscaleAllowedLogins;
      if (allowed.length && typeof tsLogin === 'string' && !allowed.includes(tsLogin)) return send(res, 403, { error: 'tailnet identity not allowed' });

      const url0 = new URL(req.url ?? '/', 'http://hub.local');
      // The dashboard's own pages and the sign-in endpoints are reachable before signing in.
      if (req.method === 'GET' && (url0.pathname === '/' || url0.pathname.startsWith('/ui/'))) return void serveStatic(url0.pathname, res);
      // The dashboard's pages live at /#/calendar and so on. Someone who types or bookmarks /calendar gets taken to the right page, not an error.
      const page = /^\/(?:(?:calendar|trips|agents|chat|approvals|setup|activity|settings)(?:\/[A-Za-z0-9._~-]*){0,3}|health(?:\/[A-Za-z0-9._~-]+){1,3})\/?$/.exec(url0.pathname);
      if (req.method === 'GET' && page) { res.writeHead(302, { location: `/#${url0.pathname.replace(/\/$/, '')}`, 'cache-control': 'no-store' }); return void res.end(); }
      const secure = req.headers['x-forwarded-proto'] === 'https';
      if (req.method === 'POST' && url0.pathname === '/api/pair/start') {
        if (req.headers['x-hub-csrf'] !== '1') return send(res, 403, { error: 'missing header' });
        return send(res, 200, pairing.start());
      }
      if (req.method === 'POST' && url0.pathname === '/api/pair/finish') {
        if (req.headers['x-hub-csrf'] !== '1') return send(res, 403, { error: 'missing header' });
        const b = (await readJson(req)) as { code?: string; deviceName?: string };
        const r = pairing.finish(String(b.code ?? ''), String(b.deviceName ?? 'Browser'));
        if (!r.ok) {
          const cur = failures.get(peer);
          const rec = cur && nowMs - cur.since < 60_000 ? cur : { n: 0, since: nowMs };
          rec.n++; failures.set(peer, rec);
          return send(res, 401, r);
        }
        const cookie = `${COOKIE}=${r.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secure ? '; Secure' : ''}`;
        res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': cookie, 'cache-control': 'no-store' });
        return void res.end(JSON.stringify({ ok: true }));
      }

      const authed = authenticate(app, req.headers.authorization, req.headers.cookie);
      const device = authed?.device ?? null;
      if (url0.pathname.startsWith('/api/') && !device) return send(res, 401, { error: 'not signed in' });
      // The dashboard API is for the owner's signed-in browser only. The assistant's connection (which can never approve) is not allowed in.
      if (url0.pathname.startsWith('/api/') && device && !device.can_approve) return send(res, 403, { error: 'This connection is not allowed to use the dashboard.' });
      if (url0.pathname.startsWith('/api/') && authed?.via === 'cookie' && req.method !== 'GET') {
        // Cookie sessions must prove the request came from the dashboard itself.
        const origin = req.headers.origin;
        if (req.headers['x-hub-csrf'] !== '1' || (origin && new URL(origin).host !== req.headers.host)) return send(res, 403, { error: 'request blocked (cross-site)' });
      }
      if (!device) {
        const cur = f && nowMs - f.since < 60_000 ? f : { n: 0, since: nowMs };
        cur.n++;
        failures.set(peer, cur);
        return send(res, 401, { error: 'authentication required' });
      }
      failures.delete(peer);

      const url = new URL(req.url ?? '/', 'http://hub.local');

      // The health upload key can do exactly one thing: send health data to one address. Nothing else is open to it.
      const isSyncKey = device.name.startsWith('health-sync');
      if (isSyncKey && url.pathname !== '/ingest/health') return send(res, 403, { error: 'This key can only send health data.' });
      if (url.pathname === '/ingest/health') {
        if (!isSyncKey || authed?.via !== 'bearer') return send(res, 403, { error: 'Use the health upload key from the Health page.' });
        if (req.method !== 'POST') return send(res, 405, { error: 'POST your health data as JSON.' });
        let text: string;
        try { text = await readText(req, 60 * 1024 * 1024); } catch { return send(res, 413, { error: 'That is larger than 60 MB. Send a smaller date range.' }); }
        const r = app.health.importer.importJson(text, 'push', { push: true });
        app.audit.write({ agent: 'health', triggerKind: 'system', tool: 'health_push', permissionLevel: 'CONFIRM', confirmationRequired: false, actionPerformed: `received a health data push (${r.status})`, result: r.status === 'failed' ? 'failed' : 'success', actorDevice: device.id });
        return send(res, r.status === 'failed' ? 400 : 200, { ok: r.status !== 'failed', status: r.status, note: r.note });
      }

      if (url.pathname.startsWith('/api/')) {
        const body = ['POST', 'PUT', 'DELETE'].includes(req.method ?? '') && url.pathname !== '/api/health/upload' ? ((await readJson(req, url.pathname === '/api/documents' ? 21 * 1024 * 1024 : 128 * 1024).catch((e: Error) => (e.message === 'too large' ? { __tooLarge: true } : {}))) as Record<string, unknown>) : {};
        const handled = await handleApi(app, { req, res, url, device, body, secure, via: authed!.via });
        if (!handled) send(res, 404, { error: 'not found' });
        return;
      }
      const ctx = { agent: 'hub', origin: 'system' as const, deviceId: device.id };

      if (url.pathname === '/mcp') {
        // MCP over HTTP (JSON replies). Same device-token authentication as everything else.
        const sid = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'] : '';
        if (req.method === 'DELETE') { mcpSessions.delete(sid); return send(res, 200, {}); }
        if (req.method !== 'POST') return send(res, 405, { error: 'POST JSON-RPC messages to /mcp' });
        const body = (await readJson(req, 256 * 1024)) as JsonRpc | JsonRpc[];
        let session = sid ? mcpSessions.get(sid) : undefined;
        const msgs = Array.isArray(body) ? body : [body];
        if (!session) {
          session = { id: crypto.randomUUID(), tainted: false, deviceId: device.id };
          if (msgs.some((m) => m.method === 'initialize') || !sid) mcpSessions.set(session.id, session);
        }
        const replies = [];
        for (const m of msgs) {
          const r = await handleMcp(app, session, m);
          if (r) replies.push(r);
        }
        const headers: Record<string, string> = { 'content-type': 'application/json', 'cache-control': 'no-store', 'mcp-session-id': session.id };
        if (replies.length === 0) { res.writeHead(202, headers); return void res.end(); }
        const out = JSON.stringify(Array.isArray(body) ? replies : replies[0]);
        res.writeHead(200, { ...headers, 'content-length': String(Buffer.byteLength(out)) });
        return void res.end(out);
      }
      if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true });
      if (req.method === 'GET' && url.pathname === '/status') return send(res, 200, await app.gateway.invoke('hub_status', {}, ctx));
      if (req.method === 'GET' && url.pathname === '/confirmations') {
        if (!device.can_approve) return send(res, 403, { error: 'this device may not view approvals' });
        return send(res, 200, app.gateway.listConfirmations('pending').map((c) => ({
          id: c.id, tool: c.tool, description: c.human_description, affected: JSON.parse(c.affected_parties), undoable: Boolean(c.undoable), expiresAt: c.expires_at,
        })));
      }
      const m = /^\/confirmations\/([0-9a-f-]{36})\/decide$/.exec(url.pathname);
      if (req.method === 'POST' && m) {
        if (!device.can_approve) return send(res, 403, { error: 'this device is not allowed to approve actions' });
        const body = (await readJson(req)) as { decision?: string };
        if (body.decision !== 'approve' && body.decision !== 'reject') return send(res, 400, { error: 'decision must be approve or reject' });
        const out = await app.gateway.decide(m[1]!, body.decision, { channel: 'device', name: device.name, deviceId: device.id });
        return send(res, 200, out);
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      app.log.warn('http error', { message: e instanceof Error ? e.message : 'unknown' });
      send(res, 400, { error: 'bad request' });
    }
  });
}

export async function startServer(app: App, port?: number, opts: ServerOptions = {}): Promise<http.Server> {
  const server = createHubServer(app, opts);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    // Always loopback. Remote devices reach this only through `tailscale serve`.
    server.listen(port ?? app.config.http.port, app.config.http.host, () => resolve());
  });
  return server;
}
