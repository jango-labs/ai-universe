import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { App } from '../../app.ts';
import { makeOrchestrator } from '../../app.ts';
import { getOrCreateBackupKey } from '../../core/crypto.ts';
import { pruneSnapshots, snapshotDb } from '../../core/db/index.ts';
import { ClaudeCodeModel, findClaudeBinary } from '../../core/model/claude-code.ts';
import { chooseEngine, enginePref, forgetLocalStatus, localStatus, pickLocalModel, type EnginePref } from '../../core/model/engine.ts';
import { ModelUnavailableError, text as modelText, type Msg } from '../../core/model/index.ts';
import { backupTest, renderPlist, revokeAll } from '../../core/ops.ts';
import { MCP_TOKEN_SECRET } from '../mcp/bridge.ts';
import { GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, revokeToken } from '../../services/email/gmail.ts';
import { gmailSetup } from '../../services/email/gmail-setup.ts';
import { YAHOO_APP_PASSWORD } from '../../services/email/imap.ts';
import { createDevice, revokeDevice } from './server.ts';
import type { ApiContext } from './api.ts';
import { json } from './api.ts';

const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.slice(0, max) : '');
const bad = (c: ApiContext, msg: string, code = 400): boolean => json(c.res, code, { error: msg });
const LABEL = 'com.personalaihub.hub';
const plistPath = (): string => path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const PROJECT = path.resolve(import.meta.dirname, '..', '..', '..');

export function claudeSignedIn(): boolean | null {
  const b = findClaudeBinary();
  if (!b) return null;
  const r = spawnSync(b, ['auth', 'status'], { encoding: 'utf8', cwd: os.tmpdir(), timeout: 15_000 });
  try { return Boolean((JSON.parse(r.stdout) as { loggedIn?: boolean }).loggedIn); } catch { return false; }
}

/** The Hub gets its OWN https port on your Tailscale name. Port 443 may already serve something else (for example your Prompt Library) and is never touched. */
export const TAILSCALE_HUB_PORT = 8443;
const TAILSCALE_BINS = ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', '/usr/bin/tailscale'];
export function tailscaleBin(): string | null {
  return TAILSCALE_BINS.find((b) => fs.existsSync(b)) ?? null;
}

/** Background jobs the dashboard starts (sign-in flows that take a while). */
const jobs: { gmail: { state: 'idle' | 'waiting' | 'done' | 'failed'; message: string }; model: { state: 'idle' | 'waiting' | 'done' | 'failed'; message: string }; chatBusy: boolean } = {
  gmail: { state: 'idle', message: '' }, model: { state: 'idle', message: '' }, chatBusy: false,
};

function saveBackupFolder(app: App, folder: string): void {
  const file = process.env.HUB_CONFIG ?? path.join(PROJECT, 'config', 'hub.config.json');
  let cur: Record<string, unknown> = {};
  try { cur = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>; } catch { /* new file */ }
  cur.backupDir = folder;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cur, null, 2) + '\n');
  app.config.backupDir = folder;
}

export async function handleSystemApi(app: App, c: ApiContext, h: { auditOwner: (app: App, c: ApiContext, tool: string, what: string, target?: unknown) => void }): Promise<boolean> {
  const { url, res, req } = c;
  const p = url.pathname;
  const m = req.method ?? 'GET';

  // ---------- email ----------
  if (m === 'GET' && p === '/api/email') {
    return json(res, 200, {
      accounts: app.email.accountsStatus(), gmailClientSet: Boolean(app.secrets.get(GMAIL_CLIENT_ID) && app.secrets.get(GMAIL_CLIENT_SECRET)), connect: jobs.gmail,
      skipSenders: app.context.value<string[]>('email', 'skip_senders') ?? [], trustedSenders: app.context.value<string[]>('email', 'trusted_senders') ?? [],
      reviewQueue: app.email.queue().map((i) => ({ id: i.id, kind: i.kind, subtype: i.subtype, title: i.fields.title, date: i.fields.date, time: i.fields.time, endTime: i.fields.endTime, place: i.fields.place, from: i.accounts, confidence: i.confidence, suggestedAction: i.suggestedAction, suspicious: i.suspicious, flags: i.flags, snippet: i.snippet, evidence: i.fields.evidence })),
    });
  }
  if (m === 'POST' && p === '/api/email/gmail/credentials') {
    const id = str(c.body.clientId, 200).trim();
    const secret = str(c.body.clientSecret, 200).trim();
    if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(id)) return bad(c, 'The client ID should end in ".apps.googleusercontent.com". Copy it again from Google Cloud > Credentials.');
    if (secret.length < 10) return bad(c, 'The client secret looks too short.');
    app.secrets.set(GMAIL_CLIENT_ID, id);
    app.secrets.set(GMAIL_CLIENT_SECRET, secret);
    h.auditOwner(app, c, 'gmail_credentials', 'stored the Google app credentials in the Keychain');
    return json(res, 200, { ok: true });
  }
  if (m === 'POST' && p === '/api/email/gmail/connect') {
    if (jobs.gmail.state === 'waiting') return json(res, 200, jobs.gmail);
    jobs.gmail = { state: 'waiting', message: 'A Google page should open in your browser. Approve "View your email messages and settings" only.' };
    void gmailSetup({ secrets: app.secrets, openUrl: (u) => { if (process.platform === 'darwin') spawn('open', [u], { stdio: 'ignore' }).unref(); jobs.gmail.message = `If no page opened, open this address yourself: ${u}`; } })
      .then((r) => { app.email.setAddress('gmail', r.address ?? ''); jobs.gmail = { state: 'done', message: `Gmail connected${r.address ? ` (${r.address})` : ''}, read-only.` }; h.auditOwner(app, c, 'gmail_connect', 'connected Gmail (read-only)'); })
      .catch((e: Error) => { jobs.gmail = { state: 'failed', message: e.message }; });
    return json(res, 200, jobs.gmail);
  }
  if (m === 'GET' && p === '/api/email/gmail/connect') return json(res, 200, jobs.gmail);
  if (m === 'POST' && p === '/api/email/yahoo') {
    const addr = str(c.body.address, 120).trim();
    const pw = str(c.body.appPassword, 100).replace(/\s/g, '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) return bad(c, 'That does not look like an email address.');
    if (pw.length < 8) return bad(c, 'The app password looks too short. It is the 16-letter one Yahoo generates for you.');
    app.secrets.set(YAHOO_APP_PASSWORD, pw);
    app.email.setAddress('yahoo', addr);
    h.auditOwner(app, c, 'yahoo_connect', 'stored the Yahoo app password in the Keychain');
    const probe = (await app.email.pollAll()).find((x) => x.account === 'yahoo');
    return json(res, 200, { ok: probe?.status === 'ok', status: probe?.status, error: probe?.error ?? null });
  }
  if (m === 'POST' && p === '/api/email/poll') return json(res, 200, { results: await app.email.pollAll() });
  if (m === 'POST' && p === '/api/email/revoke') {
    const which = str(c.body.account, 10);
    if (which === 'gmail') { const t = app.secrets.get(GMAIL_REFRESH_TOKEN); const ok = t ? await revokeToken(t) : false; app.secrets.delete(GMAIL_REFRESH_TOKEN); h.auditOwner(app, c, 'gmail_disconnect', 'disconnected Gmail'); return json(res, 200, { ok: true, googleNotified: ok, note: 'Also remove the Hub at myaccount.google.com/permissions to be sure.' }); }
    if (which === 'yahoo') { app.secrets.delete(YAHOO_APP_PASSWORD); h.auditOwner(app, c, 'yahoo_disconnect', 'disconnected Yahoo'); return json(res, 200, { ok: true, note: 'Also delete the app password in Yahoo Account Security.' }); }
    return bad(c, 'account must be gmail or yahoo');
  }

  // ---------- chat with Agent 1 ----------
  if (m === 'GET' && p === '/api/model') return json(res, 200, { found: Boolean(findClaudeBinary()), signedIn: claudeSignedIn(), login: jobs.model });
  if (m === 'POST' && p === '/api/model/login') {
    const b = findClaudeBinary();
    if (!b) return bad(c, 'Claude Code was not found on this Mac.');
    if (jobs.model.state === 'waiting') return json(res, 200, jobs.model);
    jobs.model = { state: 'waiting', message: 'Your browser should open so you can sign in with your Claude account. Come back here when it says you are signed in.' };
    const child = spawn(b, ['auth', 'login'], { cwd: os.tmpdir(), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d: Buffer) => { out += d.toString(); const u = /https:\/\/\S+/.exec(out)?.[0]; if (u && process.platform === 'darwin') { spawn('open', [u], { stdio: 'ignore' }).unref(); jobs.model.message = `If no page opened, open this address: ${u}`; } });
    child.on('close', (code) => { jobs.model = code === 0 ? { state: 'done', message: 'Signed in.' } : { state: 'failed', message: 'Sign-in did not finish. Try again.' }; });
    setTimeout(() => child.kill(), 5 * 60_000).unref();
    return json(res, 200, jobs.model);
  }
  // ---------- which AI answers ----------
  if (m === 'GET' && p === '/api/ai') {
    const st = await localStatus(true);
    const chosen = st.reachable ? pickLocalModel(app, st) : null;
    const pref = enginePref(app);
    return json(res, 200, {
      pref, local: { reachable: st.reachable, version: st.version, models: st.models, running: st.running, chosen, configured: app.context.value<string>('ai', 'local_model') ?? null },
      cloud: { found: Boolean(findClaudeBinary()), signedIn: claudeSignedIn() },
      effective: pref === 'cloud' ? 'cloud' : chosen ? 'local' : pref === 'local' ? 'none' : 'cloud',
      healthNote: 'Questions about your health are answered by the local AI with no permission needed, because nothing leaves this Mac. The cloud AI can see health data only if you allow it under Health > Privacy.',
    });
  }
  if (m === 'POST' && p === '/api/ai/settings') {
    try {
      if ('engine' in c.body) { if (!['auto', 'local', 'cloud'].includes(String(c.body.engine))) return bad(c, 'Choose automatic, this Mac, or Claude.'); app.context.setActive({ namespace: 'ai', key: 'engine', value: c.body.engine, decidedBy: 'owner' }); }
      if ('localModel' in c.body) {
        const name = str(c.body.localModel, 80);
        const st = await localStatus(true);
        if (name && !st.models.some((x) => x.name === name)) return bad(c, 'That model is not installed, or it cannot use tools.');
        const cur = app.context.activeFact('ai', 'local_model');
        if (!name) { if (cur) app.context.forget(cur.id); } else app.context.setActive({ namespace: 'ai', key: 'local_model', value: name, decidedBy: 'owner' });
      }
    } catch (e) { return bad(c, (e as Error).message.replace(/^ai\.[a-z_]+: /, '')); }
    forgetLocalStatus();
    h.auditOwner(app, c, 'ai_settings', 'changed which AI answers questions');
    return json(res, 200, { ok: true });
  }
  if (m === 'POST' && p === '/api/ai/test') {
    const want = (['auto', 'local', 'cloud'].includes(String(c.body.engine)) ? c.body.engine : 'auto') as EnginePref;
    const eng = await (app.chooseEngine ?? ((w: EnginePref) => chooseEngine(app, w)))(want);
    if ('error' in eng) return json(res, 200, { ok: false, error: eng.error });
    const t0 = Date.now();
    try {
      const r = await eng.model.complete({ system: 'You are a connection test. Reply with the single word: ready', messages: [{ role: 'user', content: [modelText('Say the word.')] }], tools: [] });
      const reply = r.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join(' ').trim().slice(0, 80);
      return json(res, 200, { ok: true, label: eng.label, seconds: Math.round((Date.now() - t0) / 100) / 10, reply });
    } catch (e) { return json(res, 200, { ok: false, label: eng.label, error: e instanceof ModelUnavailableError ? e.message : 'The AI did not answer.' }); }
  }

  // ---------- ask the agents ----------
  if (m === 'POST' && p === '/api/chat') {
    const text = str(c.body.message, 2000).trim();
    if (!text) return bad(c, 'Type a message first.');
    const agent = ['schedule', 'travel', 'health', 'photography', 'knowledge', 'meals', 'home', 'admin', 'purchases', 'finance'].includes(String(c.body.agent)) ? (c.body.agent as 'schedule' | 'travel' | 'health' | 'photography' | 'knowledge' | 'meals' | 'home' | 'admin' | 'purchases' | 'finance') : undefined;
    const want = (['auto', 'local', 'cloud'].includes(String(c.body.engine)) ? c.body.engine : 'auto') as EnginePref;
    // A few earlier turns, so follow-up questions make sense. Only plain text is accepted.
    const history: Msg[] = Array.isArray(c.body.history)
      ? (c.body.history as { role?: unknown; text?: unknown }[]).slice(-6).filter((x) => (x.role === 'user' || x.role === 'assistant') && typeof x.text === 'string' && x.text.trim())
        .map((x) => ({ role: x.role as 'user' | 'assistant', content: [modelText(String(x.text).slice(0, 3000))] }))
      : [];
    while (history.length && history[0]!.role !== 'user') history.shift();
    if (jobs.chatBusy) return bad(c, 'Still thinking about your last message. Give it a moment.', 429);
    jobs.chatBusy = true;
    const t0 = Date.now();
    try {
      const eng = await (app.chooseEngine ?? ((w: EnginePref) => chooseEngine(app, w)))(want);
      if ('error' in eng) return json(res, 200, { unavailable: eng.error });
      const { orchestrator } = makeOrchestrator(app, eng.model);
      const r = await orchestrator.handle(text, { deviceId: c.device.id, agent, history: history.length && history[history.length - 1]!.role === 'user' ? history.slice(0, -1) : history });
      const engine = { kind: eng.kind, label: eng.label, why: eng.why };
      if (r.unavailable) return json(res, 200, { unavailable: r.unavailable, engine });
      if (r.blocked) return json(res, 200, { intent: r.intent, agent: r.agent, blocked: r.blocked, engine });
      const ids = r.result!.pendingConfirmations;
      const pending = app.gateway.listConfirmations('pending').filter((x) => ids.includes(x.id)).map((x) => ({ id: x.id, description: x.human_description, level: x.perm_class }));
      return json(res, 200, { intent: r.intent, agent: r.agent, engine, seconds: Math.round((Date.now() - t0) / 100) / 10, reply: r.result!.final, corrected: r.result!.violations.length > 0, ungrounded: r.result!.ungrounded, pending, steps: r.result!.trace.map((t) => ({ tool: t.tool, status: t.status })) });
    } finally { jobs.chatBusy = false; }
  }

  // ---------- system ----------
  if (m === 'GET' && p === '/api/system') {
    const last = (k: string): string | null => (app.db.prepare('SELECT value FROM meta WHERE key = ?').get(k) as { value: string } | undefined)?.value ?? null;
    const ts = tailscaleBin();
    return json(res, 200, {
      dataDir: app.config.dataDir, backupDir: app.config.backupDir, lastBackup: last('last_backup_at'), lastRestoreTest: last('last_restore_test_at'), platform: process.platform,
      service: { installed: fs.existsSync(plistPath()) }, tailscale: { found: Boolean(ts), serve: ts ? tailscaleStatus(ts) : null },
      devices: app.db.prepare('SELECT id, name, can_approve AS canApprove, created_at AS createdAt, last_seen_at AS lastSeenAt FROM devices WHERE revoked_at IS NULL ORDER BY created_at').all(),
      thisDevice: c.device.id,
    });
  }
  if (m === 'POST' && p === '/api/system/backup-folder') {
    const f = str(c.body.path, 400).trim();
    if (!path.isAbsolute(f) || f.includes('..') || f === app.config.dataDir || f.startsWith(app.config.dataDir + path.sep)) return bad(c, 'Give a full folder path outside the Hub data folder, for example /Volumes/MyBackupDrive/HubBackups');
    try { fs.mkdirSync(f, { recursive: true, mode: 0o700 }); } catch { return bad(c, 'That folder could not be created. Is the drive connected?'); }
    saveBackupFolder(app, f);
    h.auditOwner(app, c, 'backup_folder', 'chose the backup folder');
    return json(res, 200, { ok: true });
  }
  if (m === 'POST' && p === '/api/system/backup') {
    if (!app.config.backupDir || !fs.existsSync(app.config.backupDir)) return bad(c, 'The backup folder is not set or is not available (is the drive connected?).');
    const f = snapshotDb(app.db, app.config.backupDir, getOrCreateBackupKey(app.secrets), 'daily', app.clock);
    app.documents.backupTo(app.config.backupDir);
    app.health.backupTo(app.config.backupDir, getOrCreateBackupKey(app.secrets));
    app.finance.backupTo(app.config.backupDir, getOrCreateBackupKey(app.secrets));
    pruneSnapshots(app.config.backupDir, 'daily', app.config.backup.keepDaily);
    app.db.prepare("INSERT INTO meta(key,value) VALUES('last_backup_at',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(app.clock.now().toISOString());
    h.auditOwner(app, c, 'backup_run', 'made an encrypted backup');
    return json(res, 200, { ok: true, file: path.basename(f) });
  }
  if (m === 'POST' && p === '/api/system/backup-test') return json(res, 200, backupTest(app));
  if (m === 'POST' && p === '/api/system/service') {
    if (process.platform !== 'darwin') return bad(c, 'This only works on a Mac.');
    const uid = String(process.getuid?.() ?? 501);
    if (c.body.action === 'install') {
      const tpl = fs.readFileSync(path.join(PROJECT, 'deploy', 'com.personalaihub.hub.plist.template'), 'utf8');
      fs.mkdirSync(path.dirname(plistPath()), { recursive: true });
      fs.mkdirSync(path.join(app.config.dataDir, 'logs'), { recursive: true });
      fs.writeFileSync(plistPath(), renderPlist(tpl, { node: process.execPath, project: PROJECT, logDir: path.join(app.config.dataDir, 'logs'), configPath: process.env.HUB_CONFIG }));
      h.auditOwner(app, c, 'service_install', 'set the Hub to start automatically');
      // Loading it would stop and restart this very process; the next login (or a restart) picks it up.
      return json(res, 200, { ok: true, note: 'Done. The Hub will now start by itself whenever you log in to this Mac.' });
    }
    if (c.body.action === 'uninstall') { fs.rmSync(plistPath(), { force: true }); h.auditOwner(app, c, 'service_uninstall', 'turned off automatic start'); void uid; return json(res, 200, { ok: true, note: 'The Hub will no longer start by itself after the next restart.' }); }
    return bad(c, 'action must be install or uninstall');
  }
  if (m === 'POST' && p === '/api/system/revoke-all') {
    if (c.body.confirm !== 'REVOKE EVERYTHING') return bad(c, 'Type REVOKE EVERYTHING exactly to continue.');
    const exp = str(c.body.exportFolder, 400).trim();
    if (c.body.wipe === true && !exp) return bad(c, 'To delete the database you must also choose an export folder, so nothing is lost.');
    const steps = await revokeAll(app, { wipe: c.body.wipe === true, exportParent: exp ? path.resolve(exp) : undefined });
    return json(res, 200, { steps });
  }
  if (m === 'POST' && p === '/api/devices/revoke') {
    const id = str(c.body.id, 20);
    return json(res, 200, { ok: revokeDevice(app, id) });
  }

  // ---------- connecting the Claude app (so you can chat there too) ----------
  const cfgFile = path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  const entry = { command: process.execPath, args: [path.join(PROJECT, 'src', 'cli', 'index.ts'), 'mcp-bridge'] };
  if (m === 'GET' && p === '/api/system/claude-app') {
    let connected = false;
    try { connected = Boolean((JSON.parse(fs.readFileSync(cfgFile, 'utf8')) as { mcpServers?: Record<string, unknown> }).mcpServers?.['personal-ai-hub']); } catch { /* none */ }
    return json(res, 200, { configFile: cfgFile, exists: fs.existsSync(cfgFile), connected, entry });
  }
  if (m === 'POST' && p === '/api/system/claude-app') {
    app.db.prepare("UPDATE devices SET revoked_at = ? WHERE name = 'claude-mcp' AND revoked_at IS NULL").run(app.clock.now().toISOString());
    app.db.prepare("DELETE FROM devices WHERE name = 'claude-mcp'").run();
    const d = createDevice(app, 'claude-mcp', false);
    app.secrets.set(MCP_TOKEN_SECRET, d.token);
    let cfg: { mcpServers?: Record<string, unknown> } = {};
    try { cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch { /* new */ }
    if (fs.existsSync(cfgFile)) fs.copyFileSync(cfgFile, `${cfgFile}.before-personal-ai-hub`);
    cfg.mcpServers = { ...(cfg.mcpServers ?? {}), 'personal-ai-hub': entry };
    fs.mkdirSync(path.dirname(cfgFile), { recursive: true });
    fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + '\n');
    h.auditOwner(app, c, 'claude_app_connect', 'connected the Claude app to the Hub (read and propose only)');
    return json(res, 200, { ok: true, note: 'Connected. Quit and reopen the Claude app. This connection can read and propose, but can never approve anything.' });
  }

  // ---------- remote access over Tailscale (private to your devices; never public) ----------
  if (m === 'POST' && p === '/api/system/tailscale') {
    const bin = tailscaleBin();
    if (!bin) return bad(c, 'Tailscale was not found on this Mac. Install and sign in to the Tailscale app first.');
    const port = String(app.config.http.port);
    const args = c.body.action === 'disable' ? ['serve', `--https=${TAILSCALE_HUB_PORT}`, 'off'] : ['serve', '--bg', `--https=${TAILSCALE_HUB_PORT}`, `http://127.0.0.1:${port}`];
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 30_000 });
    if (r.status !== 0) return bad(c, `Tailscale said: ${(r.stderr || r.stdout || 'it did not work').trim().split('\n')[0]}`);
    h.auditOwner(app, c, 'tailscale_serve', c.body.action === 'disable' ? 'turned off remote access' : 'turned on private remote access over Tailscale');
    return json(res, 200, { ok: true, serve: tailscaleStatus(bin) });
  }
  return false;
}

export function tailscaleStatus(bin: string): { enabled: boolean; url: string | null } {
  const r = spawnSync(bin, ['serve', 'status'], { encoding: 'utf8', timeout: 15_000 });
  const text = `${r.stdout}${r.stderr}`;
  // Only look at the Hub's own port, so other things you serve on this Mac are never mistaken for it.
  const u = new RegExp(`https://[\\w.-]+\\.ts\\.net:${TAILSCALE_HUB_PORT}[^\\s]*`).exec(text)?.[0] ?? null;
  return { enabled: Boolean(u), url: u };
}
