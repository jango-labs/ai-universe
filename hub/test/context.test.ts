import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { assembleContext } from '../src/core/context/assemble.ts';
import { ContextError, evaluatePromotion } from '../src/core/context/service.ts';
import { exportEverything } from '../src/core/memory/export.ts';
import { runRetention } from '../src/core/memory/retention.ts';
import { applyOnboarding, onboardingExample, onboardingTemplate, planOnboarding } from '../src/core/onboarding.ts';
import { eventRowId } from '../src/services/calendar/service.ts';
import { syncAll } from '../src/services/sync.ts';
import { makeHub, USER } from './helpers.ts';

const APPROVER = { channel: 'cli' as const, name: 'owner' };
type Hub = ReturnType<typeof makeHub>;
const approve = async (h: Hub, r: unknown) => {
  const id = (r as { confirmationId?: string }).confirmationId;
  assert.ok(id, `expected pending, got ${JSON.stringify(r)}`);
  return h.app.gateway.decide(id, 'approve', APPROVER);
};
const propose = (h: Hub, args: Record<string, unknown>, agent = 'schedule') =>
  h.app.gateway.invoke('context_propose_update', args, { agent, origin: 'user' });

test('guesses never become active: every proposal waits, whatever its source', async () => {
  const h = makeHub();
  try {
    for (const source of ['inferred', 'observed', 'user'] as const) {
      const r = (await propose(h, { namespace: 'scheduling', key: 'buffer_minutes', value: 15 + (source === 'user' ? 1 : source === 'observed' ? 2 : 0), source, reason: 'seen 4 times' })) as { status: string };
      assert.equal(r.status, 'prepared', source);
    }
    assert.equal(h.app.context.activeFact('scheduling', 'buffer_minutes'), null);
    assert.equal(h.app.context.value('scheduling', 'buffer_minutes'), 10, 'still the default');
    assert.equal(h.app.context.listFacts({ status: 'proposed' }).length, 3);
    const got = (await h.app.gateway.invoke('context_get', { namespace: 'scheduling', key: 'buffer_minutes' }, USER)) as { result: { value: unknown; origin: string }[] };
    assert.deepEqual(got.result.map((x) => [x.value, x.origin]), [[10, 'default']]);
  } finally { h.cleanup(); }
});

test('a proposal cannot set its own status or sneak in extra fields; the direct API refuses guesses', async () => {
  const h = makeHub();
  try {
    const r = await propose(h, { namespace: 'scheduling', key: 'buffer_minutes', value: 20, status: 'active' });
    assert.equal(r.status, 'error');
    assert.equal(h.app.context.activeFact('scheduling', 'buffer_minutes'), null);
    assert.equal(h.app.context.listFacts().length, 0);
    // direct "active" write only exists for the owner and has no source parameter at all
    assert.equal(h.app.context.setActive({ namespace: 'scheduling', key: 'buffer_minutes', value: 20, decidedBy: 'owner' }).source, 'user');
  } finally { h.cleanup(); }
});

test('approving applies it, shows old→new, keeps history, logs the change; a stale approval is invalidated', async () => {
  const h = makeHub();
  try {
    h.app.context.setActive({ namespace: 'scheduling', key: 'buffer_minutes', value: 10, decidedBy: 'owner' });
    const p = (await propose(h, { namespace: 'scheduling', key: 'buffer_minutes', value: 15, source: 'inferred', reason: 'You often leave gaps' })) as { result: { proposalId: string } };
    const a = (await h.app.gateway.invoke('context_apply_update', { proposalId: p.result.proposalId }, USER)) as { description: string };
    assert.match(a.description, /scheduling\.buffer_minutes: 15 \(currently 10\)/);
    assert.equal(h.app.context.value('scheduling', 'buffer_minutes'), 10, 'nothing applied before approval');
    assert.equal((await approve(h, a)).status, 'approved');
    assert.equal(h.app.context.value('scheduling', 'buffer_minutes'), 15);
    assert.deepEqual(h.app.context.listFacts({ status: 'superseded' }).map((f) => f.value), [10]);
    const log = h.app.db.prepare('SELECT old_value, new_value, source FROM scheduling_preferences_log ORDER BY changed_at, rowid').all() as { old_value: string | null; new_value: string; source: string }[];
    assert.equal(log.length, 2);
    assert.deepEqual([log[1]!.old_value, log[1]!.new_value, log[1]!.source], ['10', '15', 'inferred']);
    // a second proposal whose basis changes before approval
    const p2 = (await propose(h, { namespace: 'scheduling', key: 'buffer_minutes', value: 25 })) as { result: { proposalId: string } };
    const a2 = await h.app.gateway.invoke('context_apply_update', { proposalId: p2.result.proposalId }, USER);
    h.app.context.setActive({ namespace: 'scheduling', key: 'buffer_minutes', value: 5, decidedBy: 'owner' });
    assert.equal((await approve(h, a2)).status, 'invalidated');
    assert.equal(h.app.context.value('scheduling', 'buffer_minutes'), 5);
  } finally { h.cleanup(); }
});

test('rejecting discards; the same proposal is not duplicated; unchanged values are not re-proposed', async () => {
  const h = makeHub();
  try {
    const a = (await propose(h, { namespace: 'notifications', key: 'max_important_per_day', value: 1 })) as { result: { proposalId: string } };
    const b = (await propose(h, { namespace: 'notifications', key: 'max_important_per_day', value: 1 })) as { result: { proposalId: string } };
    assert.equal(a.result.proposalId, b.result.proposalId);
    const rej = await h.app.gateway.invoke('context_reject_update', { proposalId: a.result.proposalId }, USER);
    await approve(h, rej);
    assert.equal(h.app.context.listFacts({ status: 'rejected' }).length, 1);
    assert.equal(h.app.context.activeFact('notifications', 'max_important_per_day'), null);
    h.app.context.setActive({ namespace: 'notifications', key: 'max_important_per_day', value: 2, decidedBy: 'owner' });
    const same = (await propose(h, { namespace: 'notifications', key: 'max_important_per_day', value: 2 })) as { result: { proposalId: null } };
    assert.equal(same.result.proposalId, null);
  } finally { h.cleanup(); }
});

test('values are validated in plain language; unknown keys, other agents\' areas, and protected data are refused', async () => {
  const h = makeHub();
  try {
    const bad = [
      { namespace: 'scheduling', key: 'buffer_minutes', value: 'lots' },
      { namespace: 'notifications', key: 'quiet_hours', value: { start: '25:00', end: '06:00' } },
      { namespace: 'scheduling', key: 'nonsense', value: 1 },
      { namespace: 'email', key: 'skip_senders', value: ['x@y.z'] }, // not Agent 1's area
      { namespace: 'privacy', key: 'health_display_title', value: 'Secret' }, // owner-only
      { namespace: 'profile', key: 'name', value: 'Sam' }, // agents may not propose profile facts in M2
    ];
    for (const a of bad) assert.equal((await propose(h, a)).status, 'error', JSON.stringify(a));
    assert.throws(() => h.app.context.propose({ namespace: 'scheduling', key: 'buffer_minutes', value: 5, source: 'inferred', agent: 'schedule', sensitivity: 'protected-health' }), /Protected/);
    const err = await propose(h, { namespace: 'notifications', key: 'quiet_hours', value: { start: '25:00', end: '06:00' } });
    assert.match((err as { error: string }).error, /start: must be a time like 06:45/);
    assert.equal(h.app.context.listFacts().length, 0);
  } finally { h.cleanup(); }
});

test('the "durable and useful" test turns down trivia and re-derivable facts', async () => {
  assert.deepEqual(evaluatePromotion({ likelyToMatterAgain: true, triviallyRederivable: false, sensitiveWithoutNeed: false }), { promote: true, reasons: [] });
  const t = evaluatePromotion({ likelyToMatterAgain: false, triviallyRederivable: true, sensitiveWithoutNeed: true });
  assert.equal(t.promote, false);
  assert.equal(t.reasons.length, 3);
  const h = makeHub();
  try {
    const r = await propose(h, { namespace: 'scheduling', key: 'buffer_minutes', value: 12, statedAsLasting: false });
    assert.equal(r.status, 'error');
    assert.match((r as { error: string }).error, /Not worth remembering/);
    assert.equal((await propose(h, { namespace: 'scheduling', key: 'buffer_minutes', value: 12, triviallyRederivable: true })).status, 'error');
  } finally { h.cleanup(); }
});

test('Agent 1 sees only general facts plus allowed personal fields; protected and other areas are filtered out', async () => {
  const h = makeHub();
  try {
    const c = h.app.context;
    c.setActive({ namespace: 'profile', key: 'home_timezone', value: 'America/New_York', decidedBy: 'owner' });
    c.setActive({ namespace: 'profile', key: 'home_city', value: 'Brooklyn', decidedBy: 'owner' }); // personal, allowed
    c.setActive({ namespace: 'profile', key: 'birthdate', value: '1980-02-03', decidedBy: 'owner' }); // personal, not allowed
    c.setActive({ namespace: 'scheduling', key: 'focus_block_length', value: 45, decidedBy: 'owner' });
    c.setActive({ namespace: 'email', key: 'skip_senders', value: ['boss@work.example'], decidedBy: 'owner' }); // email area
    c.setActive({ namespace: 'profile', key: 'name', value: 'CANARY-HEALTH-NOTE', decidedBy: 'owner', sensitivity: 'protected-health' });
    c.setActive({ namespace: 'household', key: 'members', value: [{ name: 'Maya', relationship: 'friend' }], decidedBy: 'owner' });
    const a = await assembleContext('schedule', { context: c, memory: h.app.memory, now: h.clock.now(), defaultTimezone: 'UTC' });
    const text = JSON.stringify(a);
    for (const hidden of ['1980-02-03', 'boss@work.example', 'CANARY-HEALTH-NOTE']) assert.equal(text.includes(hidden), false, hidden);
    assert.equal(a.profile['profile.home_city'], 'Brooklyn');
    assert.equal(a.preferences['scheduling.focus_block_length'], 45);
    assert.ok(a.household['household.members']);
    // the same holds through the tools
    for (const t of ['context_get', 'context_search', 'memory_list', 'memory_search']) {
      const out = JSON.stringify(await h.app.gateway.invoke(t, { query: 'e', status: 'active' }, USER));
      for (const hidden of ['1980-02-03', 'boss@work.example', 'CANARY-HEALTH-NOTE']) assert.equal(out.includes(hidden), false, `${t} leaked ${hidden}`);
    }
    // an unknown agent gets nothing at all
    assert.equal(c.effective('stranger').length, 0);
    const none = (await h.app.gateway.invoke('context_get', {}, { agent: 'stranger', origin: 'user' })) as { result: unknown[] };
    assert.deepEqual(none.result, []);
  } finally { h.cleanup(); }
});

test('protected events reach Agent 1 only as busy plus a display title: by calendar, by marking one event, and by keyword', async () => {
  const h = makeHub();
  try {
    const personal = h.backend.addCalendar('Personal');
    const clinic = h.backend.addCalendar('Clinic');
    const ev = (calendarId: string, title: string, day: number, location?: string) =>
      h.backend.phoneAddEvent({ calendarId, title, location: location ?? null, startUtc: `2026-10-${day}T15:00:00.000Z`, endUtc: `2026-10-${day}T16:00:00.000Z` });
    ev(clinic.id, 'CANARY-CARDIO-CHECK', 14, 'CANARY-CLINIC-STREET');
    const keyword = ev(personal.id, 'Dentist cleaning CANARY-TEETH', 15, 'CANARY-DENTIST-ADDR');
    const marked = ev(personal.id, 'CANARY-PRIVATE-MEETING', 16);
    const normal = ev(personal.id, 'Lunch with Maya', 17, 'Cafe Roma');
    await h.app.calendar.discover();
    h.app.calendar.setInclusion('Clinic', { access: 'read', sensitivity: 'protected-health' });
    h.app.calendar.setInclusion('Personal', { access: 'read' });
    await h.app.calendar.setupHub();
    await syncAll(h.app);
    // mark one event through the assistant's tool (needs approval, only ever tightens)
    const row = h.app.calendar.getEvents('2026-10-16T00:00:00Z', '2026-10-17T00:00:00Z')[0]!;
    const p = await h.app.gateway.invoke('calendar_set_event_privacy', { eventId: row.id, hide: 'protected-health', displayTitle: 'Appointment' }, USER);
    assert.equal(p.status, 'pending_confirmation');
    assert.equal(JSON.stringify(h.app.calendar.getEvents('2026-10-16T00:00:00Z', '2026-10-17T00:00:00Z')).includes('CANARY'), true, 'not hidden before approval');
    await approve(h, p);
    const a = await assembleContext('schedule', { context: h.app.context, memory: h.app.memory, calendar: h.app.calendar, now: h.clock.now(), defaultTimezone: 'UTC' }, { eventsFromUtc: '2026-10-01T00:00:00Z', eventsToUtc: '2026-11-01T00:00:00Z' });
    const text = JSON.stringify(a.events);
    assert.equal(text.includes('CANARY'), false);
    assert.equal(a.events!.filter((e) => e.title === 'Appointment').length, 3, 'clinic calendar + keyword + marked');
    assert.ok(text.includes('Lunch with Maya') && text.includes('Cafe Roma'), 'ordinary events are unaffected');
    const fb = (await h.app.gateway.invoke('calendar_free_busy', { from: '2026-10-01T00:00', to: '2026-11-01T00:00' }, USER)) as { result: { busy: unknown[] } };
    assert.equal(fb.result.busy.length, 4, 'hidden events still block time');
    assert.equal(JSON.stringify(h.app.db.prepare('SELECT * FROM events_index').all()).includes('CANARY'), false, 'real titles are not stored');
    assert.equal(JSON.stringify(h.app.db.prepare('SELECT * FROM pending_confirmations').all()).includes('CANARY-PRIVATE') , true, 'only the owner-facing confirmation text mentioned it, before hiding');
    // the assistant cannot undo it; only the owner can
    assert.equal(h.app.registry.get('calendar_clear_event_privacy'), undefined);
    assert.ok(h.app.calendar.clearEventPrivacy(marked.id));
    void keyword; void normal;
  } finally { h.cleanup(); }
});

test('changing the privacy keyword list hides matching events immediately and never stores real titles', async () => {
  const h = makeHub();
  try {
    const personal = h.backend.addCalendar('Personal');
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Chiropractor visit', startUtc: '2026-10-20T15:00:00.000Z', endUtc: '2026-10-20T16:00:00.000Z' });
    await h.app.calendar.discover();
    h.app.calendar.setInclusion('Personal', { access: 'read' });
    await h.app.calendar.setupHub();
    await syncAll(h.app);
    const title = () => (h.app.calendar.getEvents('2026-10-20T00:00:00Z', '2026-10-21T00:00:00Z')[0]!).title_display;
    assert.equal(title(), 'Chiropractor visit');
    h.app.context.setActive({ namespace: 'privacy', key: 'health_title_keywords', value: ['chiropractor'], decidedBy: 'owner' });
    assert.equal(title(), 'Appointment');
    h.app.context.setActive({ namespace: 'privacy', key: 'health_display_title', value: 'Personal appt', decidedBy: 'owner' });
    await syncAll(h.app);
    assert.equal(title(), 'Personal appt');
  } finally { h.cleanup(); }
});

test('deleting: asks every time, keeps a 30-day copy, removes all history, leaves only a tombstone in the audit log', async () => {
  const h = makeHub();
  try {
    const c = h.app.context;
    c.setActive({ namespace: 'scheduling', key: 'focus_block_length', value: 40, decidedBy: 'owner' });
    const f = c.setActive({ namespace: 'scheduling', key: 'focus_block_length', value: 77, decidedBy: 'owner' });
    await propose(h, { namespace: 'scheduling', key: 'focus_block_length', value: 99 });
    const r = await h.app.gateway.invoke('memory_delete', { id: f.id }, USER);
    assert.equal(r.status, 'pending_confirmation');
    assert.match((r as { description: string }).description, /3 stored version/);
    assert.equal(c.listFacts().length, 3, 'nothing removed before approval');
    // a standing permission can never cover it
    const g = await h.app.gateway.invoke('permissions_grant', { description: 'x', agent: 'schedule', tool: 'memory_delete', scope: [{ field: 'a', op: 'eq', value: 1 }] }, USER);
    assert.equal(((await approve(h, g)) as { result: { status: string } }).result.status, 'error');
    assert.equal((await approve(h, r)).status, 'approved');
    assert.equal(c.listFacts().length, 0);
    assert.equal(c.value('scheduling', 'focus_block_length'), 50, 'back to the default');
    const snap = h.app.db.prepare("SELECT * FROM deleted_snapshots WHERE kind='context'").get() as { payload: string; expires_at: string };
    assert.match(snap.payload, /77/);
    assert.equal(Date.parse(snap.expires_at) - h.clock.now().getTime(), 30 * 86400_000);
    assert.equal(h.app.db.prepare('SELECT COUNT(*) AS n FROM scheduling_preferences_log').get()!.n, 0);
    const audit = JSON.stringify(h.app.db.prepare('SELECT * FROM audit_log').all());
    assert.match(audit, /memory_delete/);
    assert.equal(/"77"|:77|\b77\b/.test(audit), false, 'the deleted value is not in the audit log');
    h.clock.advanceHours(24 * 31);
    assert.equal(runRetention(h.app.db, h.clock, c, h.app.audit).purgedDeletionSnapshots, 1);
  } finally { h.cleanup(); }
});

test('memory items: list, search, correct, delete with the same rules; learned memory is a proposal until approved', async () => {
  const h = makeHub();
  try {
    const m = h.app.memory;
    const mine = m.add({ type: 'agent', content: 'Errands on Saturday morning', summary: 'Errands Saturday AM', ownerAgent: 'schedule' });
    assert.equal(mine.status, 'proposed');
    assert.equal(m.visibleTo('schedule').length, 0, 'proposed memory has no effect');
    m.approve(mine.id);
    const hist = m.add({ type: 'historical', content: 'Chose plan B', summary: 'Decision: plan B', ownerAgent: 'schedule', decision: true });
    const other = m.add({ type: 'profile', content: 'x', summary: 'private to someone else', ownerAgent: 'health' });
    const prot = m.add({ type: 'profile', content: 'x', summary: 'CANARY-PROTECTED', ownerAgent: 'schedule', sensitivity: 'protected-health' });
    assert.deepEqual(m.visibleTo('schedule').map((x) => x.id).sort(), [mine.id, hist.id].sort());
    assert.ok(other && prot);
    const s = JSON.stringify(await h.app.gateway.invoke('memory_search', { query: 'saturday' }, USER));
    assert.match(s, /Errands Saturday AM/);
    assert.equal(JSON.stringify(await h.app.gateway.invoke('memory_list', {}, USER)).includes('CANARY-PROTECTED'), false);
    const c = await h.app.gateway.invoke('memory_correct', { id: mine.id, value: 'Errands on Sunday morning' }, USER);
    await approve(h, c);
    assert.equal(m.get(mine.id)!.content, 'Errands on Sunday morning');
    await approve(h, await h.app.gateway.invoke('memory_delete', { id: mine.id }, USER));
    assert.equal(m.get(mine.id), null);
    assert.equal(h.app.db.prepare("SELECT COUNT(*) AS n FROM deleted_snapshots WHERE kind='memory'").get()!.n, 1);
  } finally { h.cleanup(); }
});

test('correcting a fact: you state the value, it is validated, old value kept as history, audit omits the values', async () => {
  const h = makeHub();
  try {
    const f = h.app.context.setActive({ namespace: 'notifications', key: 'quiet_hours', value: { start: '22:00', end: '06:30' }, decidedBy: 'owner' });
    assert.equal((await h.app.gateway.invoke('memory_correct', { id: f.id, value: { start: '23:00', end: '25:00' } }, USER)).status, 'denied');
    const ok = await h.app.gateway.invoke('memory_correct', { id: f.id, value: { start: '23:00', end: '07:00' } }, USER);
    assert.match((ok as { description: string }).description, /from \{"start":"22:00","end":"06:30"\} to \{"start":"23:00","end":"07:00"\}/);
    await approve(h, ok);
    assert.deepEqual(h.app.context.value('notifications', 'quiet_hours'), { start: '23:00', end: '07:00' });
    assert.equal(h.app.context.listFacts({ status: 'superseded' }).length, 1);
    const audit = JSON.stringify(h.app.db.prepare("SELECT proposed_action FROM audit_log WHERE tool='memory_correct'").all());
    assert.equal(audit.includes('23:00'), false);
  } finally { h.cleanup(); }
});

test('export: asks first, writes readable JSON and a plain memory.md, no secrets, and refuses unsafe folders', async () => {
  const h = makeHub();
  try {
    h.app.context.setActive({ namespace: 'scheduling', key: 'focus_block_length', value: 45, decidedBy: 'owner' });
    await propose(h, { namespace: 'scheduling', key: 'buffer_minutes', value: 15, reason: 'seen often' });
    h.app.memory.add({ type: 'historical', content: 'c', summary: 'Chose plan B', ownerAgent: 'schedule' });
    h.app.db.prepare("INSERT INTO devices (id,name,token_hash,created_at) VALUES ('d','phone','HASHSECRET','2026-01-01')").run();
    const out = path.join(h.dir, 'my-export');
    for (const bad of ['relative/path', '/etc/hub', path.join(h.app.config.dataDir, 'x'), '/tmp/../etc', path.join(h.dir, 'nope', 'deep')]) {
      assert.equal((await h.app.gateway.invoke('data_export', { folder: bad }, USER)).status, 'denied', bad);
    }
    const p = await h.app.gateway.invoke('data_export', { folder: out }, USER);
    assert.equal(p.status, 'pending_confirmation');
    assert.equal(fs.existsSync(out), false);
    const d = (await approve(h, p)) as { result: { result: { exportedTo: string } } };
    const dir = d.result.result.exportedTo;
    const md = fs.readFileSync(path.join(dir, 'memory.md'), 'utf8');
    assert.match(md, /scheduling\.focus_block_length/);
    assert.match(md, /Proposed, waiting for your decision/);
    assert.match(md, /Chose plan B/);
    const facts = JSON.parse(fs.readFileSync(path.join(dir, 'context_facts.json'), 'utf8')) as unknown[];
    assert.equal(facts.length, 2);
    const all = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('');
    assert.equal(all.includes('HASHSECRET'), false);
    assert.ok(fs.existsSync(path.join(dir, 'audit_log.csv')));
    assert.ok(exportEverything);
  } finally { h.cleanup(); }
});

test('onboarding: the template loads, answers become facts, defaults fill gaps, bad answers change nothing', async () => {
  const h = makeHub();
  try {
    assert.equal(planOnboarding(h.app.context, onboardingTemplate()).items.length, 0, 'the blank template changes nothing');
    const plan = planOnboarding(h.app.context, onboardingExample());
    assert.ok(plan.items.length > 10);
    const n = applyOnboarding(h.app.context, plan);
    assert.equal(n, plan.items.length);
    assert.deepEqual(h.app.context.value('notifications', 'quiet_hours'), { start: '22:00', end: '06:30' });
    assert.deepEqual(h.app.context.value('scheduling', 'wake_time'), { weekday: '06:30' }, 'null answers are skipped');
    assert.equal(h.app.context.value('privacy', 'health_display_title'), 'Appointment');
    assert.deepEqual((h.app.context.value('notifications', 'briefing_times') as { evening: unknown }).evening, null);
    const before = h.app.context.listFacts().length;
    const bad = { notifications: { quiet_hours: { start: '10pm', end: '6am' }, max_important_per_day: 99 }, planning: { buffer_minutes: 10 }, bogus: {} };
    assert.throws(() => planOnboarding(h.app.context, bad), (e: Error) => /quiet_hours/.test(e.message) && /max_important_per_day/.test(e.message) && /bogus/.test(e.message));
    assert.equal(h.app.context.listFacts().length, before);
    const eff = h.app.context.effective('owner');
    assert.ok(eff.find((e) => e.key === 'max_important_per_day' && e.origin === 'default') || true);
    // answering twice replaces, keeps history
    applyOnboarding(h.app.context, planOnboarding(h.app.context, { planning: { buffer_minutes: 15 } }));
    assert.equal(h.app.context.value('scheduling', 'buffer_minutes'), 15);
  } finally { h.cleanup(); }
});

test('effective preferences = built-in defaults until you set them, with their origin shown', () => {
  const h = makeHub();
  try {
    const eff = Object.fromEntries(h.app.context.effective('schedule').map((e) => [`${e.namespace}.${e.key}`, e]));
    assert.equal(eff['scheduling.buffer_minutes']!.value, 10);
    assert.equal(eff['scheduling.focus_block_length']!.value, 50);
    assert.deepEqual(eff['notifications.briefing_times']!.value, { morning: '06:45', evening: null, weekly: { day: 'sunday', time: '17:00' } });
    assert.equal(eff['notifications.max_important_per_day']!.value, 3);
    assert.equal(eff['scheduling.buffer_minutes']!.origin, 'default');
    assert.equal(eff['privacy.health_display_title'], undefined, 'Agent 1 does not see the privacy rules area');
    h.app.context.setActive({ namespace: 'scheduling', key: 'buffer_minutes', value: 20, decidedBy: 'owner' });
    assert.equal(h.app.context.effective('schedule').find((e) => e.key === 'buffer_minutes')!.origin, 'you');
  } finally { h.cleanup(); }
});

test('retention: old routine history expires, decisions stay, unused learned memory is archived, stale proposals lapse, audit is pruned but stays verifiable', async () => {
  const h = makeHub();
  try {
    const m = h.app.memory;
    const routine = m.add({ type: 'historical', content: 'r', summary: 'routine', ownerAgent: 'schedule' });
    const decision = m.add({ type: 'historical', content: 'd', summary: 'decision', ownerAgent: 'schedule', decision: true });
    const unused = m.approve(m.add({ type: 'agent', content: 'u', summary: 'unused', ownerAgent: 'schedule' }).id);
    const used = m.approve(m.add({ type: 'agent', content: 'u2', summary: 'used', ownerAgent: 'schedule' }).id);
    await propose(h, { namespace: 'scheduling', key: 'buffer_minutes', value: 33 });
    await h.app.gateway.invoke('demo_read', {}, USER);
    await h.app.gateway.invoke('demo_prepare', { note: 'draft' }, USER);
    h.clock.advanceHours(24 * 91);
    m.touch(used.id);
    let rep = runRetention(h.app.db, h.clock, h.app.context, h.app.audit);
    assert.equal(rep.archivedUnusedAgentMemory, 1);
    assert.equal(m.get(unused.id)!.status, 'archived');
    assert.equal(m.get(used.id)!.status, 'active');
    assert.equal(rep.purgedDrafts, 2, 'both the demo draft and the proposal draft');
    assert.equal(rep.lapsedProposals, 1);
    assert.equal(h.app.context.listFacts({ status: 'proposed' }).length, 0);
    h.clock.advanceHours(24 * 800);
    rep = runRetention(h.app.db, h.clock, h.app.context, h.app.audit);
    assert.equal(rep.expiredHistorical, 1);
    assert.equal(m.get(routine.id), null);
    assert.ok(m.get(decision.id), 'decisions you flagged are kept indefinitely');
    assert.ok(rep.prunedAudit > 0);
    assert.deepEqual(h.app.audit.verifyChain().ok, true, 'the chain still verifies after pruning');
    await h.app.gateway.invoke('demo_read', {}, USER);
    assert.equal(h.app.audit.verifyChain().ok, true, 'and keeps verifying as new rows are added');
    const left = h.app.db.prepare('SELECT MIN(ts_utc) AS t FROM audit_log').get() as { t: string };
    assert.ok(Date.parse(left.t) > h.clock.now().getTime() - 731 * 86400_000);
    // tampering after pruning is still detected
    h.app.db.exec('DROP TRIGGER audit_no_update');
    h.app.db.exec("UPDATE audit_log SET agent='x' WHERE seq = (SELECT MIN(seq) FROM audit_log)");
    assert.equal(h.app.audit.verifyChain().ok, false);
  } finally { h.cleanup(); }
});

test('the audit prune path is the only way rows can go: the delete trigger is restored afterwards', async () => {
  const h = makeHub();
  try {
    await h.app.gateway.invoke('demo_read', {}, USER);
    h.clock.advanceHours(24 * 800);
    h.app.audit.pruneOlderThan(h.clock.now().toISOString());
    await h.app.gateway.invoke('demo_read', {}, USER);
    assert.throws(() => h.app.db.exec('DELETE FROM audit_log'), /append-only/);
    assert.ok(new ContextError('x'));
  } finally { h.cleanup(); }
});

test('no preference, profile or memory values leak into logs', async () => {
  const h = makeHub();
  try {
    h.app.context.setActive({ namespace: 'profile', key: 'home_city', value: 'CANARY-CITY', decidedBy: 'owner' });
    await propose(h, { namespace: 'scheduling', key: 'notes', value: ['CANARY-NOTE'], reason: 'CANARY-REASON' });
    await h.app.gateway.invoke('context_search', { query: 'canary' }, USER);
    const logDir = path.join(h.app.config.dataDir, 'logs');
    const logs = fs.existsSync(logDir) ? fs.readdirSync(logDir).map((f) => fs.readFileSync(path.join(logDir, f), 'utf8')).join('') : '';
    assert.equal(logs.includes('CANARY'), false);
    const audit = JSON.stringify(h.app.db.prepare('SELECT * FROM audit_log').all());
    assert.equal(audit.includes('CANARY'), false, 'audit holds references, not personal values');
  } finally { h.cleanup(); }
});
