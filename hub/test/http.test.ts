import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import { createDevice, revokeDevice, startServer } from '../src/interfaces/http/server.ts';
import { makeHub, USER } from './helpers.ts';

async function withServer(fn: (h: ReturnType<typeof makeHub>, base: string, port: number) => Promise<void>, over = {}): Promise<void> {
  const h = makeHub(over);
  const server = await startServer(h.app, 0);
  const port = (server.address() as AddressInfo).port;
  try { await fn(h, `http://127.0.0.1:${port}`, port); } finally { server.close(); h.cleanup(); }
}
const auth = (t: string, extra: Record<string, string> = {}) => ({ headers: { authorization: `Bearer ${t}`, ...extra } });

test('unauthenticated requests are rejected', async () => {
  await withServer(async (_h, base) => {
    for (const p of ['/health', '/status', '/confirmations']) assert.equal((await fetch(base + p)).status, 401);
    assert.equal((await fetch(base + '/health', { headers: { authorization: 'Bearer garbage' } })).status, 401);
  });
});

test('valid device works; revoked or unknown device is rejected', async () => {
  await withServer(async (h, base) => {
    const d = createDevice(h.app, 'mac-client', false);
    assert.equal((await fetch(base + '/health', auth(d.token))).status, 200);
    const forged = d.token.slice(0, -3) + 'AAA';
    assert.equal((await fetch(base + '/health', auth(forged))).status, 401);
    assert.ok(revokeDevice(h.app, 'mac-client'));
    assert.equal((await fetch(base + '/health', auth(d.token))).status, 401);
  });
});

test('Tailscale identity not on the allow-list is rejected (second factor)', async () => {
  await withServer(async (h, base) => {
    const d = createDevice(h.app, 'phone', true);
    assert.equal((await fetch(base + '/health', auth(d.token, { 'tailscale-user-login': 'stranger@example.com' }))).status, 403);
    assert.equal((await fetch(base + '/health', auth(d.token, { 'tailscale-user-login': 'me@example.com' }))).status, 200);
  }, { http: { host: '127.0.0.1', port: 0, tailscaleAllowedLogins: ['me@example.com'], allowedHosts: [] } });
});

test('wrong Host header (DNS rebinding) is rejected', async () => {
  await withServer(async (h, _b, port) => {
    const d = createDevice(h.app, 'phone', true);
    const res = await new Promise<number>((resolve, reject) => {
      const s = net.connect(port, '127.0.0.1', () => s.write(`GET /health HTTP/1.1\r\nHost: evil.example.com\r\nAuthorization: Bearer ${d.token}\r\nConnection: close\r\n\r\n`));
      let buf = '';
      s.on('data', (c) => (buf += c));
      s.on('end', () => resolve(Number(/HTTP\/1.1 (\d+)/.exec(buf)![1])));
      s.on('error', reject);
    });
    assert.equal(res, 421);
  });
});

test('only approver devices can see or decide confirmations; decision is audited with the device', async () => {
  await withServer(async (h, base) => {
    const ai = createDevice(h.app, 'ai-connection', false);
    const phone = createDevice(h.app, 'iphone', true);
    const p = (await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub' }, USER)) as { confirmationId: string };
    const url = `${base}/confirmations/${p.confirmationId}/decide`;
    const post = (t: string) => fetch(url, { method: 'POST', body: JSON.stringify({ decision: 'approve' }), ...auth(t, { 'content-type': 'application/json' }) });
    assert.equal((await fetch(base + '/confirmations', auth(ai.token))).status, 403);
    assert.equal((await post(ai.token)).status, 403, 'AI connection cannot approve');
    assert.equal(h.sink.ran.length, 0);
    const list = (await (await fetch(base + '/confirmations', auth(phone.token))).json()) as unknown[];
    assert.equal(list.length, 1);
    const r = await post(phone.token);
    assert.equal(r.status, 200);
    assert.deepEqual(h.sink.ran, ['demo_confirm']);
    const row = h.app.audit.recent(5).find((x) => x.confirmation_id === p.confirmationId && x.result === 'success');
    assert.equal(row?.actor_device, phone.id);
  });
});

test('the listener is on loopback only: unreachable via any LAN address', async () => {
  await withServer(async (_h, _b, port) => {
    const lan = Object.values(os.networkInterfaces()).flat().filter((i) => i && !i.internal && i.family === 'IPv4').map((i) => i!.address);
    for (const addr of lan) {
      const ok = await new Promise<boolean>((resolve) => {
        const s = net.connect({ port, host: addr, timeout: 1500 }, () => { s.destroy(); resolve(true); });
        s.on('error', () => resolve(false));
        s.on('timeout', () => { s.destroy(); resolve(false); });
      });
      assert.equal(ok, false, `reachable on ${addr}`);
    }
  });
});

test('server socket is bound to 127.0.0.1 specifically', async () => {
  const h = makeHub();
  const server = await startServer(h.app, 0);
  try { assert.equal((server.address() as AddressInfo).address, '127.0.0.1'); } finally { server.close(); h.cleanup(); }
});
