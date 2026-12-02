import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultConfig, loadConfig, validateConfig } from '../src/core/config.ts';
import { createLogger, pruneLogs, redactValue } from '../src/core/log.ts';
import { FakeClock } from '../src/core/clock.ts';
import { makeHub, USER } from './helpers.ts';

test('config: secret-looking keys are rejected; unknown keys rejected; non-loopback host refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-cfg-'));
  try {
    const f = path.join(dir, 'c.json');
    fs.writeFileSync(f, JSON.stringify({ http: { apiToken: 'x' } }));
    assert.throws(() => loadConfig(f), /looks like a secret/);
    fs.writeFileSync(f, JSON.stringify({ nonsense: 1 }));
    assert.throws(() => loadConfig(f), /Unknown config setting/);
    for (const host of ['0.0.0.0', '192.168.1.5', '::', 'example.com']) {
      const c = defaultConfig();
      c.http.host = host;
      assert.throws(() => validateConfig(c), /never listens on the LAN/);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('logs and audit never contain planted secrets, email bodies, or protected content', async () => {
  const h = makeHub();
  try {
    const CANARIES = ['CANARY-PASSWORD-123', 'CANARY-EMAIL-BODY-text', 'CANARY-HEALTH-DETAIL', 'hd_abcdef123456.SECRETSECRETSECRET1234567', '4111111111111111'];
    h.app.log.info('login', { password: CANARIES[0], body: CANARIES[1], item: { sensitivity: 'protected-health', title: CANARIES[2] } });
    h.app.log.info(`token was Bearer ${CANARIES[3]} and card ${CANARIES[4]}`);
    h.app.log.warn('oops', { message: `failed for ${CANARIES[3]}` });
    await h.app.gateway.invoke('demo_read', { note: `see ${CANARIES[4]}`, body: CANARIES[1], password: CANARIES[0] }, USER);
    await h.app.gateway.invoke('demo_confirm', { calendar: 'Hub', note: CANARIES[2], body: CANARIES[1] } as never, USER);
    const logDir = path.join(h.app.config.dataDir, 'logs');
    for (const f of fs.readdirSync(logDir)) {
      const text = fs.readFileSync(path.join(logDir, f), 'utf8');
      for (const c of CANARIES) assert.equal(text.includes(c), false, `log leaked ${c}`);
    }
    const auditText = JSON.stringify(h.app.db.prepare('SELECT * FROM audit_log').all());
    for (const c of [CANARIES[0], CANARIES[1], CANARIES[3], CANARIES[4]]) assert.equal(auditText.includes(c!), false, `audit leaked ${c}`);
  } finally { h.cleanup(); }
});

test('redactValue handles nesting and long strings', () => {
  const r = redactValue({ a: { snippet: 'secret text', ok: 'fine' }, long: 'x'.repeat(1000) }) as { a: Record<string, string>; long: string };
  assert.equal(r.a.snippet, '[redacted]');
  assert.equal(r.a.ok, 'fine');
  assert.ok(r.long.length < 400);
});

test('transient logs older than the retention window are removed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-log-'));
  try {
    const clock = new FakeClock('2026-10-02T12:00:00Z');
    fs.writeFileSync(path.join(dir, 'hub-2026-09-01.log'), 'old');
    fs.writeFileSync(path.join(dir, 'hub-2026-10-01.log'), 'new');
    assert.equal(pruneLogs(dir, 7, clock), 1);
    assert.deepEqual(fs.readdirSync(dir), ['hub-2026-10-01.log']);
    createLogger({ dir, clock });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the log scrubber hides long digit runs but never changes one of the Hub\'s own record ids (a mangled id breaks undo)', async () => {
  const { redactString, redactValue } = await import('../src/core/log.ts');
  const id = 'ff2416bc-e5ac-4b20-8395-732247194949'; // the last group is all digits
  assert.equal(redactString(`granted ${id}`), `granted ${id}`);
  assert.deepEqual(redactValue({ revokeGrant: id, target: [id] }), { revokeGrant: id, target: [id] });
  assert.equal(redactString('call 5551234567890 or account 123456789'), 'call [digits] or account [digits]');
  assert.equal(redactString(`${id} and 987654321012`), `${id} and [digits]`);
  assert.equal(redactString('Bearer abc.def-123'), 'Bearer [redacted]');
});
