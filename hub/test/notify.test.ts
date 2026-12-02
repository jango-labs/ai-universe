import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PushoverAdapter } from '../src/core/notify/adapters.ts';
import { MemorySecretStore } from '../src/core/secrets.ts';
import type { Level } from '../src/core/notify/types.ts';
import { makeHub, USER } from './helpers.ts';

type Hub = ReturnType<typeof makeHub>;
const TZ = 'America/New_York';
const note = (h: Hub, over: Partial<{ level: Level; eventType: string; key: string; hash: string; title: string; body: string }> = {}) =>
  h.app.notify.request({ agent: 'schedule', level: over.level ?? 'important', eventType: over.eventType ?? 'conflict', title: over.title ?? 'Clash on Thursday', body: over.body ?? 'Dinner overlaps choir.', dedupeKey: over.key ?? `k-${Math.random()}`, stateHash: over.hash ?? '' });
const at = (h: Hub, iso: string) => { (h.clock as unknown as { t: number }).t = Date.parse(iso); };
function setup() {
  const h = makeHub();
  h.app.context.setActive({ namespace: 'profile', key: 'home_timezone', value: TZ, decidedBy: 'owner' });
  return h;
}
// Clock default: Fri 2 Oct 2026 08:00 New York (12:00Z). Quiet hours 22:00-06:30 local.
const NIGHT = '2026-10-03T03:00:00.000Z'; // 23:00 local
const MORNING = '2026-10-03T10:31:00.000Z'; // 06:31 local

test('quiet hours: Important is held until they end, then sent', async () => {
  const h = setup();
  try {
    at(h, NIGHT);
    const r = await note(h);
    assert.equal(r.state, 'queued');
    assert.equal(h.push.sent.length, 0);
    assert.equal(h.app.notify.inQuietHours(), true);
    const row = h.app.notify.list(1)[0]!;
    assert.equal(row.scheduled_for, '2026-10-03T10:30:00.000Z', 'released at 06:30 local');
    at(h, '2026-10-03T10:00:00.000Z');
    assert.equal(await h.app.notify.flushDue(), 0, 'still quiet');
    at(h, MORNING);
    assert.equal(await h.app.notify.flushDue(), 1);
    assert.equal(h.push.sent.length, 1);
    assert.equal(h.app.notify.inQuietHours(), false);
  } finally { h.cleanup(); }
});

test('Critical may break quiet hours only for allow-listed kinds, and only if you allow it', async () => {
  const h = setup();
  try {
    at(h, NIGHT);
    const ok = await note(h, { level: 'critical', eventType: 'hard_deadline_today' });
    assert.equal(ok.state, 'sent');
    assert.equal(h.push.sent[0]!.level, 'critical');
    const capped = await note(h, { level: 'critical', eventType: 'conflict' });
    assert.equal(capped.delivered, 'important', 'ordinary conflicts cap at Important');
    assert.equal(capped.state, 'queued', 'and wait for morning');
    h.app.context.setActive({ namespace: 'notifications', key: 'critical_overrides_quiet', value: false, decidedBy: 'owner' });
    const held = await note(h, { level: 'critical', eventType: 'imminent_overlap' });
    assert.equal(held.state, 'queued');
    assert.match(held.reasons.join(' '), /may not break quiet hours/);
  } finally { h.cleanup(); }
});

test('budgets: the 4th Important of a day becomes Routine and is flagged for the brief; the budget resets the next day', async () => {
  const h = setup();
  try {
    for (let i = 0; i < 3; i++) assert.equal((await note(h)).state, 'sent');
    const over = await note(h, { title: 'Fourth thing' });
    assert.equal(over.delivered, 'routine');
    assert.equal(over.state, 'queued_brief');
    assert.match(over.reasons.join(' '), /daily Important budget/);
    assert.equal(h.push.sent.length, 3);
    const digest = h.app.notify.takeBriefDigest();
    assert.deepEqual(digest.map((d) => d.title), ['Fourth thing']);
    assert.equal(h.app.notify.takeBriefDigest().length, 0, 'shown once');
    at(h, '2026-10-03T12:00:00.000Z');
    assert.equal((await note(h)).state, 'sent', 'new day, new budget');
    // a different budget from your preferences
    h.app.context.setActive({ namespace: 'notifications', key: 'max_important_per_day', value: 1, decidedBy: 'owner' });
    assert.equal((await note(h)).delivered, 'routine');
  } finally { h.cleanup(); }
});

test('weekly Critical budget: the 3rd Critical becomes Important', async () => {
  const h = setup();
  try {
    assert.equal((await note(h, { level: 'critical', eventType: 'imminent_overlap' })).delivered, 'critical');
    assert.equal((await note(h, { level: 'critical', eventType: 'imminent_overlap' })).delivered, 'critical');
    const third = await note(h, { level: 'critical', eventType: 'imminent_overlap' });
    assert.equal(third.delivered, 'important');
    assert.match(third.reasons.join(' '), /weekly Critical budget/);
    at(h, '2026-10-10T12:00:00.000Z');
    assert.equal((await note(h, { level: 'critical', eventType: 'imminent_overlap' })).delivered, 'critical', 'a week later');
  } finally { h.cleanup(); }
});

test('"your brief is ready" does not use up the Important budget', async () => {
  const h = setup();
  try {
    for (let i = 0; i < 3; i++) await note(h, { eventType: 'brief_ready' });
    assert.equal(h.app.notify.budgets().importantToday, 0);
    assert.equal((await note(h)).state, 'sent');
  } finally { h.cleanup(); }
});

test('duplicates are suppressed until the situation changes; a worsening situation is told once more', async () => {
  const h = setup();
  try {
    const a = await note(h, { key: 'conflict:x', hash: 'high' });
    const b = await note(h, { key: 'conflict:x', hash: 'high' });
    const c = await note(h, { key: 'conflict:x', hash: 'high' });
    assert.equal(a.state, 'sent');
    assert.equal(b.suppressed && c.suppressed, true);
    assert.equal(h.push.sent.length, 1);
    assert.equal((h.app.db.prepare('SELECT duplicates FROM notifications WHERE id = ?').get(a.id) as { duplicates: number }).duplicates, 2);
    const worse = await note(h, { key: 'conflict:x', hash: 'critical' });
    assert.equal(worse.state, 'sent', 'escalation, not repetition');
    assert.equal(h.push.sent.length, 2);
  } finally { h.cleanup(); }
});

test('stress: 20 low-priority items never push; 20 Important items push only 3; the rest wait for the brief', async () => {
  const h = setup();
  try {
    for (let i = 0; i < 20; i++) await note(h, { level: 'routine', eventType: 'info', title: `fyi ${i}` });
    assert.equal(h.push.sent.length + h.mac.sent.length, 0);
    for (let i = 0; i < 20; i++) await note(h, { level: 'important', title: `thing ${i}` });
    assert.equal(h.push.sent.length, 3);
    assert.equal(h.mac.sent.length, 3);
    assert.equal(h.app.notify.takeBriefDigest().length, 20 + 17);
    // repeated identical alerts
    for (let i = 0; i < 10; i++) await note(h, { key: 'same', hash: 'h', title: 'same' });
    assert.equal(h.push.sent.length, 3, 'budget already used; duplicates add nothing');
  } finally { h.cleanup(); }
});

test('agents cannot go above what a kind of event allows, and unknown kinds stay quiet', async () => {
  const h = setup();
  try {
    assert.equal((await note(h, { level: 'critical', eventType: 'info' })).delivered, 'routine');
    assert.equal((await note(h, { level: 'critical', eventType: 'something_new' })).delivered, 'routine');
    assert.equal((await note(h, { level: 'important', eventType: 'activity' })).delivered, 'background');
    assert.equal(h.push.sent.length, 0);
    // through the tool: only the kinds Agent 1 owns
    const bad = await h.app.gateway.invoke('notify', { level: 'important', eventType: 'brief_ready', title: 't', body: 'b' }, USER);
    assert.equal(bad.status, 'error');
    const good = (await h.app.gateway.invoke('notify', { level: 'critical', eventType: 'rollover', title: 'Overdue', body: 'Two items' }, USER)) as { result: { delivered: string; maxForThisType: string } };
    assert.equal(good.result.delivered, 'routine');
    assert.equal(good.result.maxForThisType, 'routine');
    const audit = JSON.stringify(h.app.db.prepare("SELECT proposed_action FROM audit_log WHERE tool='notify'").all());
    assert.equal(audit.includes('Overdue'), false, 'titles are not copied into the audit log');
  } finally { h.cleanup(); }
});

test('mutes: recorded but never sent, shown in status, reversible; asking to mute needs approval', async () => {
  const h = setup();
  try {
    const p = await h.app.gateway.invoke('notification_mute', { eventType: 'conflict' }, USER);
    assert.equal(p.status, 'pending_confirmation');
    assert.equal(h.app.notify.mutes().length, 0);
    await h.app.gateway.decide((p as { confirmationId: string }).confirmationId, 'approve', { channel: 'cli', name: 'o' });
    const m = await note(h);
    assert.equal(m.state, 'muted');
    assert.equal(h.push.sent.length, 0);
    assert.match(JSON.stringify(await h.app.gateway.invoke('notifications_list', {}, USER)), /conflict/);
    const id = h.app.notify.mutes()[0]!.id;
    const u = await h.app.gateway.invoke('notification_unmute', { muteId: id }, USER);
    await h.app.gateway.decide((u as { confirmationId: string }).confirmationId, 'approve', { channel: 'cli', name: 'o' });
    assert.equal((await note(h)).state, 'sent');
  } finally { h.cleanup(); }
});

test('Pushover text is generic by default; the Mac shows the full text; you can turn generic off', async () => {
  const h = setup();
  try {
    await note(h, { title: 'Dinner with Maya clashes with choir', body: 'Details about Maya.' });
    assert.equal(h.push.sent[0]!.body, 'You have something that needs your attention.');
    assert.equal(h.push.sent[0]!.title, 'Personal AI Hub');
    assert.match(h.mac.sent[0]!.title, /Dinner with Maya/);
    const off = makeHub({ notify: { pushover: { enabled: true, genericText: false }, mac: { enabled: true } } });
    off.app.context.setActive({ namespace: 'profile', key: 'home_timezone', value: TZ, decidedBy: 'owner' });
    await off.app.notify.request({ agent: 'schedule', level: 'important', eventType: 'conflict', title: 'Full text', body: 'body', dedupeKey: 'k', stateHash: '' });
    assert.equal(off.push.sent[0]!.title, 'Full text');
    off.cleanup();
  } finally { h.cleanup(); }
});

test('delivery problems: nothing set up -> brief; temporary failure -> retried; permanent failure -> flagged; one channel down -> other still works', async () => {
  const h = setup();
  try {
    h.push.on = false; h.mac.on = false;
    const none = await note(h, { title: 'No channels' });
    assert.equal(none.state, 'queued_brief');
    assert.match(h.app.notify.list(1)[0]!.demoted_reason!, /no delivery channel/);
    h.push.on = true;
    h.push.fail = { ok: false, retryable: true, error: 'busy' };
    const r = await note(h, { title: 'Retry me' });
    assert.equal(r.state, 'queued');
    h.push.fail = null;
    at(h, '2026-10-02T12:11:00.000Z');
    assert.equal(await h.app.notify.flushDue(), 1);
    assert.equal(h.push.sent.length, 1);
    h.push.fail = { ok: false, error: 'bad keys' };
    const bad = await note(h, { title: 'Doomed' });
    assert.equal(bad.state, 'failed');
    assert.ok(h.app.notify.takeBriefDigest().some((n) => n.title === 'Doomed'), 'a failed delivery is reported in the brief, never lost');
    h.mac.on = true;
    const partial = await note(h, { title: 'Half' });
    assert.equal(partial.state, 'sent');
    assert.equal(h.app.notify.list(1)[0]!.channel, 'memory-mac');
  } finally { h.cleanup(); }
});

test('several items held overnight go out as ONE summary in the morning', async () => {
  const h = setup();
  try {
    at(h, NIGHT);
    for (const t of ['A', 'B', 'C']) await note(h, { title: `Item ${t}` });
    at(h, MORNING);
    await h.app.notify.flushDue();
    assert.equal(h.push.sent.length, 1);
    assert.equal(h.mac.sent[0]!.title, '3 items need your attention');
    assert.match(h.mac.sent[0]!.body, /Item A/);
  } finally { h.cleanup(); }
});

test('Pushover adapter: priorities, emergency repeat limit, plain-language errors, keys never in our logs', async () => {
  const sec = new MemorySecretStore();
  const calls: URLSearchParams[] = [];
  let status = 200;
  const fake = (async (_u: string, init: { body: URLSearchParams }) => { calls.push(init.body); return { ok: status >= 200 && status < 300, status } as Response; }) as unknown as typeof fetch;
  const a = new PushoverAdapter(sec, true, fake);
  assert.equal(a.configured(), false);
  assert.match((await a.send({ title: 't', body: 'b', level: 'important' })).error!, /not set up/);
  sec.set('pushover-token', 'TOKEN-SECRET-123'); sec.set('pushover-user', 'USER-SECRET-456');
  assert.equal(a.configured(), true);
  await a.send({ title: 't', body: 'b', level: 'critical' });
  assert.deepEqual([calls[0]!.get('priority'), calls[0]!.get('retry'), calls[0]!.get('expire')], ['2', '600', '660']);
  await a.send({ title: 't', body: 'b', level: 'important' });
  assert.equal(calls[1]!.get('priority'), '0');
  await a.send({ title: 't', body: 'b', level: 'routine' });
  assert.equal(calls[2]!.get('priority'), '-1');
  status = 429; assert.equal((await a.send({ title: 't', body: 'b', level: 'important' })).retryable, true);
  status = 400; const r400 = await a.send({ title: 't', body: 'b', level: 'important' });
  assert.equal(r400.retryable, undefined);
  assert.match(r400.error!, /hub secrets set pushover-token/);
  const down = new PushoverAdapter(sec, true, (async () => { throw new Error('offline'); }) as unknown as typeof fetch);
  assert.equal((await down.send({ title: 't', body: 'b', level: 'important' })).retryable, true);
  assert.equal(new PushoverAdapter(sec, false, fake).configured(), false);
  for (const e of [r400.error, (await down.send({ title: 't', body: 'b', level: 'important' })).error]) assert.equal(/SECRET/.test(e!), false);
});

test('no notification content or Pushover keys reach the logs', async () => {
  const h = setup();
  try {
    h.secrets.set('pushover-token', 'TOKEN-SECRET-123');
    h.push.fail = { ok: false, error: 'bad keys' };
    await note(h, { title: 'CANARY-NOTE-TITLE', body: 'CANARY-NOTE-BODY' });
    const dir = path.join(h.app.config.dataDir, 'logs');
    const logs = fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('') : '';
    assert.equal(/CANARY|SECRET/.test(logs), false);
  } finally { h.cleanup(); }
});
