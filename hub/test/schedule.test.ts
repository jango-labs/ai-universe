import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventRowId } from '../src/services/calendar/service.ts';
import { loadPlanningRules } from '../src/services/schedule/planning.ts';
import { findSlots } from '../src/services/schedule/slots.ts';
import { triage } from '../src/services/schedule/triage.ts';
import { syncAll } from '../src/services/sync.ts';
import { makeHub, USER } from './helpers.ts';

const APPROVER = { channel: 'cli' as const, name: 'owner' };
type Hub = ReturnType<typeof makeHub>;
// Clock: Friday 2 Oct 2026, 08:00 New York (12:00Z). Thursday 8 Oct = 2026-10-08.
const TZ = 'America/New_York';

async function sched() {
  const h = makeHub();
  const personal = h.backend.addCalendar('Personal');
  await h.app.calendar.discover();
  h.app.calendar.setInclusion('Personal', { access: 'write' });
  await h.app.calendar.setupHub();
  await h.app.tasks.discoverLists();
  h.app.context.setActive({ namespace: 'profile', key: 'home_timezone', value: TZ, decidedBy: 'owner' });
  await syncAll(h.app);
  return { h, personal };
}
const ev = (h: Hub, calId: string, title: string, startLocal: string, endLocal: string, extra: Record<string, unknown> = {}) => {
  const utc = (l: string) => new Date(Date.parse(l + ':00-04:00')).toISOString();
  return h.backend.phoneAddEvent({ calendarId: calId, title, startUtc: utc(startLocal), endUtc: utc(endLocal), ...extra });
};
const approve = async (h: Hub, r: unknown) => {
  const id = (r as { confirmationId?: string }).confirmationId;
  assert.ok(id, `expected pending, got ${JSON.stringify(r)}`);
  return h.app.gateway.decide(id, 'approve', APPROVER);
};
const grant = async (h: Hub, tool: string, scope: unknown) =>
  approve(h, await h.app.gateway.invoke('permissions_grant', { description: tool, agent: 'schedule', tool, scope }, USER));
const addTask = async (h: Hub, args: Record<string, unknown>) => {
  await approve(h, await h.app.gateway.invoke('tasks_create', args, USER));
  return h.app.db.prepare('SELECT * FROM tasks WHERE title = ?').get(args.title) as { id: string; status: string; scheduled_block_event_id: string | null };
};
const local = (iso: string) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

test('free slots respect planning hours, buffers, protected windows, no-plan days and away periods', async () => {
  const { h, personal } = await sched();
  try {
    const c = h.app.context;
    c.setActive({ namespace: 'scheduling', key: 'planning_hours', value: { weekday: [{ start: '09:00', end: '17:00' }], weekend: [] }, decidedBy: 'owner' });
    c.setActive({ namespace: 'scheduling', key: 'protected_windows', value: [{ name: 'Lunch', days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'], start: '12:00', end: '13:00' }], decidedBy: 'owner' });
    c.setActive({ namespace: 'scheduling', key: 'no_plan_days', value: [{ day: 'friday', from: '15:00', to: '17:00' }], decidedBy: 'owner' });
    c.setActive({ namespace: 'scheduling', key: 'buffer_minutes', value: 15, decidedBy: 'owner' });
    ev(h, personal.id, 'Meeting', '2026-10-05T10:00', '2026-10-05T11:00'); // Monday
    const rules = loadPlanningRules(c, TZ);
    const mon = await findSlots(rules, h.app.calendar, { fromUtc: '2026-10-05T04:00:00Z', toUtc: '2026-10-06T04:00:00Z', durationMin: 60, count: 10 });
    for (const s of mon.slots) {
      const [sh, eh] = [Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(new Date(s.start))), Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(new Date(s.end)))];
      assert.ok(sh >= 9 && eh <= 17, `inside planning hours: ${s.when}`);
      assert.ok(!(sh < 13 && eh > 12), `avoids lunch: ${s.when}`);
      // 15-minute buffer around the 10:00-11:00 meeting
      assert.ok(Date.parse(s.end) <= Date.parse('2026-10-05T13:45:00Z') || Date.parse(s.start) >= Date.parse('2026-10-05T15:15:00Z'), `respects buffer: ${s.when}`);
    }
    assert.ok(mon.slots.length > 0);
    // Friday after 15:00 is a no-plan time; Sat/Sun have no planning hours
    const fri = await findSlots(rules, h.app.calendar, { fromUtc: '2026-10-09T04:00:00Z', toUtc: '2026-10-10T04:00:00Z', durationMin: 30, count: 20 });
    assert.ok(fri.slots.every((s) => Date.parse(s.end) <= Date.parse('2026-10-09T19:00:00Z')), 'nothing after 15:00 Friday');
    const sat = await findSlots(rules, h.app.calendar, { fromUtc: '2026-10-10T04:00:00Z', toUtc: '2026-10-12T04:00:00Z', durationMin: 30, count: 5 });
    assert.equal(sat.slots.length, 0);
    // an away period removes the days entirely
    c.setActive({ namespace: 'state', key: 'away:trip1', value: { from: '2026-10-06', to: '2026-10-07' }, decidedBy: 'owner' });
    const away = await findSlots(loadPlanningRules(c, TZ), h.app.calendar, { fromUtc: '2026-10-06T04:00:00Z', toUtc: '2026-10-08T04:00:00Z', durationMin: 30, count: 5 });
    assert.equal(away.slots.length, 0);
  } finally { h.cleanup(); }
});

test('focus-time preference orders options; unreachable calendar is reported as stale', async () => {
  const { h } = await sched();
  try {
    h.app.context.setActive({ namespace: 'scheduling', key: 'energy_windows', value: { demanding: 'morning', light: 'afternoon' }, decidedBy: 'owner' });
    const rules = loadPlanningRules(h.app.context, TZ);
    const q = { fromUtc: '2026-10-06T04:00:00Z', toUtc: '2026-10-07T04:00:00Z', durationMin: 50, count: 1 };
    const m = await findSlots(rules, h.app.calendar, { ...q, energy: 'demanding' });
    const a = await findSlots(rules, h.app.calendar, { ...q, energy: 'light' });
    assert.match(local(m.slots[0]!.start), /9:00 AM/);
    assert.match(local(a.slots[0]!.start), /(12|1):\d\d PM|9:00 AM/);
    h.backend.unreachable = true;
    const r = await findSlots(rules, h.app.calendar, q);
    assert.equal(r.stale, true);
  } finally { h.cleanup(); }
});

test('example 2: an overlap is reported with 2-3 concrete options and a recommendation; recurring commitment stays', async () => {
  const { h, personal } = await sched();
  try {
    ev(h, personal.id, 'Choir rehearsal', '2026-10-08T18:30', '2026-10-08T20:30', { isRecurring: true, recurrenceSummary: 'weekly' });
    await approve(h, await h.app.gateway.invoke('calendar_create_event', { title: 'Dinner with Maya', start: '2026-10-08T19:00', end: '2026-10-08T21:00' }, USER));
    const r = (await h.app.gateway.invoke('conflicts_scan', {}, USER)) as { result: { conflicts: { type: string; severity: string; summary: string; options: { label: string }[]; recommendation: string }[] } };
    const c = r.result.conflicts.find((x) => x.type === 'overlap')!;
    assert.ok(c, 'overlap found');
    assert.match(c.summary, /Dinner with Maya.*Choir rehearsal|Choir rehearsal.*Dinner with Maya/);
    assert.ok(c.options.length >= 2 && c.options.length <= 5);
    assert.ok(c.options.some((o) => /Move "Dinner with Maya"/.test(o.label)));
    assert.ok(c.options.some((o) => /same time on another day/.test(o.label)), 'same time on another day offered');
    assert.ok(c.options.some((o) => /Skip "Choir rehearsal"/.test(o.label)), 'skipping the recurring one is the owner\'s call, never done automatically');
    assert.match(c.recommendation, /recurring commitment/);
    assert.ok(c.options.every((o) => !/Move "Choir/.test(o.label)), 'never proposes moving the recurring commitment');
    // nothing was moved
    assert.equal(h.backend.events.find((e) => e.title === 'Choir rehearsal')!.startUtc, '2026-10-08T22:30:00.000Z');
  } finally { h.cleanup(); }
});

test('overlap severity grows as it gets closer; fixed events on both sides means no move is offered', async () => {
  const { h, personal } = await sched();
  try {
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'A', startUtc: '2026-10-02T13:00:00.000Z', endUtc: '2026-10-02T14:00:00.000Z', hasAttendees: true, attendeesCount: 2 });
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'B', startUtc: '2026-10-02T13:30:00.000Z', endUtc: '2026-10-02T14:30:00.000Z', hasAttendees: true, attendeesCount: 1 });
    ev(h, personal.id, 'C', '2026-10-08T10:00', '2026-10-08T11:00', { hasAttendees: true, attendeesCount: 1 });
    ev(h, personal.id, 'D', '2026-10-08T10:30', '2026-10-08T11:30', { hasAttendees: true, attendeesCount: 1 });
    const r = (await h.app.gateway.invoke('conflicts_scan', {}, USER)) as { result: { conflicts: { severity: string; summary: string; options: { label: string }[]; recommendation: string; safeToAutoAdjust: boolean }[] } };
    const near = r.result.conflicts.find((c) => /"A"/.test(c.summary))!;
    const far = r.result.conflicts.find((c) => /"C"/.test(c.summary))!;
    assert.equal(near.severity, 'critical');
    assert.equal(far.severity, 'medium', '6 days away');
    assert.equal(near.safeToAutoAdjust, false);
    assert.ok(near.options.every((o) => !/^Move/.test(o.label)));
    assert.match(near.recommendation, /your call/);
  } finally { h.cleanup(); }
});

test('conflicts are stored once, keep a stable id across scans, and resolve when the clash disappears', async () => {
  const { h, personal } = await sched();
  try {
    const a = ev(h, personal.id, 'A', '2026-10-12T10:00', '2026-10-12T11:00');
    ev(h, personal.id, 'B', '2026-10-12T10:30', '2026-10-12T11:30');
    const s1 = await h.app.conflicts.scan();
    const s2 = await h.app.conflicts.scan();
    assert.equal(s1.conflicts.length, 1);
    assert.equal(s1.conflicts[0]!.id, s2.conflicts[0]!.id);
    assert.equal((h.app.db.prepare("SELECT COUNT(*) AS n FROM conflicts WHERE status='open'").get() as { n: number }).n, 1);
    h.backend.events = h.backend.events.filter((e) => e.id !== a.id);
    const s3 = await h.app.conflicts.scan();
    assert.equal(s3.conflicts.length, 0);
    assert.equal((h.app.db.prepare("SELECT status FROM conflicts WHERE id = ?").get(s1.conflicts[0]!.id) as { status: string }).status, 'resolved');
  } finally { h.cleanup(); }
});

test('example 8: a hard deadline with no time scheduled is flagged with slots; blocking it clears the risk', async () => {
  const { h, personal } = await sched();
  try {
    ev(h, personal.id, 'Busy morning', '2026-10-02T09:00', '2026-10-02T15:00');
    const t = await addTask(h, { title: 'Submit insurance form', due: '2026-10-03T07:00', deadlineType: 'hard', effortMinutes: 40 });
    const r = (await h.app.gateway.invoke('conflicts_scan', {}, USER)) as { result: { conflicts: { type: string; severity: string; options: { label: string; slot?: { start: string; end: string } }[] }[] } };
    const c = r.result.conflicts.find((x) => x.type === 'deadline_risk')!;
    assert.ok(c);
    assert.equal(c.severity, 'high', 'due within 24 hours');
    assert.ok(c.options[0]!.slot, 'a concrete slot is offered');
    const slot = c.options[0]!.slot!;
    const p = await h.app.gateway.invoke('timeblock_create', { purpose: 'task', taskId: t.id, start: slot.start, end: slot.end }, USER);
    assert.equal(p.status, 'pending_confirmation');
    await approve(h, p);
    assert.equal((h.app.db.prepare('SELECT status FROM tasks WHERE id = ?').get(t.id) as { status: string }).status, 'scheduled');
    const again = (await h.app.gateway.invoke('conflicts_scan', {}, USER)) as { result: { conflicts: { type: string }[] } };
    assert.equal(again.result.conflicts.some((x) => x.type === 'deadline_risk'), false);
  } finally { h.cleanup(); }
});

test('deadline severity: critical within 4 hours', async () => {
  const { h } = await sched();
  try {
    await addTask(h, { title: 'Pay now', due: '2026-10-02T11:00', deadlineType: 'hard', effortMinutes: 20 }); // 11:00 local = 3h away
    const s = await h.app.conflicts.scan();
    assert.equal(s.conflicts.find((c) => c.type === 'deadline_risk')!.severity, 'critical');
  } finally { h.cleanup(); }
});

test('overload: more work than time gives a do/defer/drop triage and nothing is overbooked', async () => {
  const { h, personal } = await sched();
  try {
    h.app.context.setActive({ namespace: 'scheduling', key: 'planning_hours', value: { weekday: [{ start: '09:00', end: '12:00' }], weekend: [] }, decidedBy: 'owner' });
    ev(h, personal.id, 'Workshop', '2026-10-06T09:00', '2026-10-06T10:30'); // Tuesday, leaves 90 minutes
    const mk = (title: string, extra: Record<string, unknown>) => addTask(h, { title, due: '2026-10-06T17:00', effortMinutes: 60, ...extra });
    const tHard = await mk('Tax form', { deadlineType: 'hard', priority: 1 });
    const tSoft = await mk('Review budget', { deadlineType: 'soft', priority: 2 });
    const tLow = await mk('Tidy photos', { priority: 4 });
    const scan = await h.app.conflicts.scan();
    const o = scan.conflicts.find((c) => c.type === 'overload')!;
    assert.ok(o, 'overload found');
    assert.equal(o.triage!.overloaded, true);
    assert.deepEqual(o.triage!.do.map((x) => x.title), ['Tax form']);
    assert.ok(o.triage!.drop.some((x) => x.title === 'Tidy photos'));
    assert.ok(o.triage!.defer.some((x) => x.title === 'Review budget'));
    assert.match(o.recommendation, /choose what to do, defer or drop/i);
    // asking to block time for all three does not overbook: it returns the triage and no options
    const p = (await h.app.gateway.invoke('timeblock_propose', { taskIds: [tHard.id, tSoft.id, tLow.id], from: '2026-10-06T00:00', to: '2026-10-07T00:00' }, USER)) as { result: { overloaded: boolean; options: unknown[]; triage: { drop: unknown[] } } };
    assert.equal(p.result.overloaded, true);
    assert.deepEqual(p.result.options, []);
    assert.equal(h.app.db.prepare('SELECT COUNT(*) AS n FROM time_blocks').get()!.n, 0);
  } finally { h.cleanup(); }
});

test('triage keeps hard deadlines even when they do not fit, and says so', () => {
  const t = (id: string, o: Record<string, unknown>) => ({ id, title: id, effort_minutes: 120, due_at: '2026-10-06T21:00:00Z', deadline_type: 'none', priority: 3, ...o }) as never;
  const r = triage([t('big', { deadline_type: 'hard' }), t('other', {})], 60);
  assert.equal(r.do[0]!.title, 'big');
  assert.match(r.do[0]!.reason, /does not fully fit/);
  assert.equal(triage([t('x', { effort_minutes: 30 })], 600).overloaded, false);
});

test('example 5: away periods turn into clear conflicts for events and home tasks, and block planning', async () => {
  const { h, personal } = await sched();
  try {
    ev(h, personal.id, 'Haircut', '2026-10-14T10:00', '2026-10-14T11:00');
    ev(h, personal.id, 'Book club', '2026-10-15T19:00', '2026-10-15T21:00');
    ev(h, personal.id, 'After trip', '2026-10-30T10:00', '2026-10-30T11:00');
    await addTask(h, { title: 'Fix the gutter', due: '2026-10-16T12:00', context: 'home' });
    await addTask(h, { title: 'Email Sam', due: '2026-10-16T12:00', context: 'online' });
    h.app.context.setActive({ namespace: 'state', key: 'away:lisbon', value: { from: '2026-10-12', to: '2026-10-25', label: 'Lisbon' }, decidedBy: 'owner' });
    const s = await h.app.conflicts.scan(31);
    const away = s.conflicts.filter((c) => c.type === 'away_conflict');
    assert.deepEqual(away.map((c) => c.items[0]!.title).sort(), ['Book club', 'Fix the gutter', 'Haircut']);
    assert.ok(away.every((c) => c.options.length >= 2));
    assert.equal(away.some((c) => /After trip|Email Sam/.test(c.summary)), false);
    const slots = (await h.app.gateway.invoke('calendar_find_slots', { from: '2026-10-12T00:00', to: '2026-10-26T00:00', durationMinutes: 30 }, USER)) as { result: { options: unknown[] } };
    assert.equal(slots.result.options.length, 0, 'no planning during away days');
  } finally { h.cleanup(); }
});

test('routine collisions and protected-window clashes are detected, with the right owner of the fix', async () => {
  const { h, personal } = await sched();
  try {
    h.app.context.setActive({ namespace: 'scheduling', key: 'protected_windows', value: [{ name: 'Family dinner', days: ['tuesday'], start: '18:00', end: '19:30' }], decidedBy: 'owner' });
    ev(h, personal.id, 'Late call', '2026-10-06T18:30', '2026-10-06T19:00');
    const rid = 'r1';
    h.app.db.prepare("INSERT INTO routines (id,name,cadence,duration_min,created_at,updated_at) VALUES (?,?,?,?,?,?)").run(rid, 'Morning run', 'FREQ=WEEKLY', 45, 'x', 'x');
    h.app.db.prepare("INSERT INTO routine_instances (id,routine_id,planned_start,planned_end,ts) VALUES ('i1',?,?,?,'x')").run(rid, '2026-10-07T11:00:00.000Z', '2026-10-07T11:45:00.000Z');
    ev(h, personal.id, 'Early meeting', '2026-10-07T07:15', '2026-10-07T08:00');
    const s = await h.app.conflicts.scan();
    const pw = s.conflicts.find((c) => c.type === 'protected_window')!;
    assert.match(pw.summary, /Late call.*Family dinner/);
    assert.match(pw.recommendation, /your own commitment/);
    assert.equal(pw.safeToAutoAdjust, false);
    const rc = s.conflicts.find((c) => c.type === 'routine_collision')!;
    assert.match(rc.summary, /Morning run.*Early meeting/);
    const rl = (await h.app.gateway.invoke('routines_list', {}, USER)) as { result: { name: string }[] };
    assert.equal(rl.result[0]!.name, 'Morning run');
  } finally { h.cleanup(); }
});

test('time blocks: asks first, lands on the Hub calendar as flexible, links the task, retries do not duplicate', async () => {
  const { h } = await sched();
  try {
    const t = await addTask(h, { title: 'Write report', effortMinutes: 90 });
    const args = { purpose: 'task', taskId: t.id, start: '2026-10-06T10:00', end: '2026-10-06T11:30', idempotencyKey: 'blk-1' };
    const p = await h.app.gateway.invoke('timeblock_create', args, USER);
    assert.equal(p.status, 'pending_confirmation');
    assert.equal(h.backend.events.some((e) => e.title === 'Focus: Write report'), false);
    await approve(h, p);
    await approve(h, await h.app.gateway.invoke('timeblock_create', args, USER));
    assert.equal(h.backend.events.filter((e) => e.title === 'Focus: Write report').length, 1);
    const b = h.app.db.prepare('SELECT * FROM time_blocks').all() as { id: string; event_id: string; auto_adjustable: number }[];
    assert.equal(b.length, 1);
    const row = h.app.calendar.eventById(b[0]!.event_id)!;
    assert.equal(row.flexibility, 'flexible');
    assert.equal(row.created_by, 'hub');
    assert.equal((h.app.db.prepare('SELECT status, scheduled_block_event_id AS e FROM tasks WHERE id = ?').get(t.id) as { status: string; e: string }).status, 'scheduled');
    assert.ok(h.app.tasks.get(t.id));
  } finally { h.cleanup(); }
});

test('time-block validation and warnings', async () => {
  const { h, personal } = await sched();
  try {
    h.app.context.setActive({ namespace: 'scheduling', key: 'protected_windows', value: [{ name: 'Lunch', days: ['tuesday'], start: '12:00', end: '13:00' }], decidedBy: 'owner' });
    ev(h, personal.id, 'Meeting', '2026-10-06T14:00', '2026-10-06T15:00');
    assert.equal((await h.app.gateway.invoke('timeblock_create', { purpose: 'task', start: '2026-10-06T10:00', end: '2026-10-06T11:00' }, USER)).status, 'denied', 'task block needs a task');
    assert.equal((await h.app.gateway.invoke('timeblock_create', { purpose: 'focus', start: '2026-10-06T10:00', end: '2026-10-06T10:02' }, USER)).status, 'denied');
    assert.equal((await h.app.gateway.invoke('timeblock_create', { purpose: 'nonsense', start: '2026-10-06T10:00', end: '2026-10-06T11:00' }, USER)).status, 'denied');
    const w = (await h.app.gateway.invoke('timeblock_create', { purpose: 'focus', start: '2026-10-06T12:00', end: '2026-10-06T14:30' }, USER)) as { description: string };
    assert.match(w.description, /overlaps "Meeting"/);
    assert.match(w.description, /protected time "Lunch"/);
  } finally { h.cleanup(); }
});

test('standing permission for time blocks: runs by itself only inside its scope; adjusting uses its own permission; non-auto blocks always ask', async () => {
  const { h } = await sched();
  try {
    const t = await addTask(h, { title: 'Deep work', effortMinutes: 60 });
    await grant(h, 'timeblock_create', [{ field: 'purpose', op: 'eq', value: 'task' }, { field: 'hasTask', op: 'eq', value: true }]);
    const auto = await h.app.gateway.invoke('timeblock_create', { purpose: 'task', taskId: t.id, start: '2026-10-06T10:00', end: '2026-10-06T11:00' }, USER);
    assert.equal(auto.status, 'ok');
    assert.equal((await h.app.gateway.invoke('timeblock_create', { purpose: 'hold', start: '2026-10-06T14:00', end: '2026-10-06T15:00' }, USER)).status, 'pending_confirmation', 'outside scope');
    assert.equal((await h.app.gateway.invoke('timeblock_create', { purpose: 'task', taskId: t.id, start: '2026-10-06T16:00', end: '2026-10-06T17:00' }, { agent: 'schedule', origin: 'email' })).status, 'pending_confirmation', 'email-triggered');
    const blockId = (auto as { result: { blockId: string } }).result.blockId;
    assert.equal((await h.app.gateway.invoke('timeblock_adjust', { blockId, start: '2026-10-06T13:00' }, USER)).status, 'pending_confirmation', 'no adjust permission yet');
    await grant(h, 'timeblock_adjust', [{ field: 'action', op: 'eq', value: 'adjust_block' }]);
    const moved = await h.app.gateway.invoke('timeblock_adjust', { blockId, start: '2026-10-06T13:00' }, USER);
    assert.equal(moved.status, 'ok');
    const ev2 = h.backend.events.find((e) => e.title === 'Focus: Deep work')!;
    assert.equal(ev2.startUtc, '2026-10-06T17:00:00.000Z');
    assert.equal(Date.parse(ev2.endUtc) - Date.parse(ev2.startUtc), 3600_000, 'length kept');
    // still flexible and linked after the move (Hub metadata survives)
    const row = h.app.calendar.eventById((h.app.db.prepare('SELECT event_id FROM time_blocks WHERE id = ?').get(blockId) as { event_id: string }).event_id)!;
    assert.equal(row.flexibility, 'flexible');
    // a block that is not auto-adjustable always asks, even with the permission
    h.app.db.prepare('UPDATE time_blocks SET auto_adjustable = 0 WHERE id = ?').run(blockId);
    assert.equal((await h.app.gateway.invoke('timeblock_adjust', { blockId, start: '2026-10-06T15:00' }, USER)).status, 'pending_confirmation');
  } finally { h.cleanup(); }
});

test('safe conflict fix: moves only your own flexible block, only with a standing permission, never your fixed events', async () => {
  const { h, personal } = await sched();
  try {
    const t = await addTask(h, { title: 'Prep slides', effortMinutes: 60 });
    await grant(h, 'timeblock_create', [{ field: 'purpose', op: 'eq', value: 'task' }]);
    await h.app.gateway.invoke('timeblock_create', { purpose: 'task', taskId: t.id, start: '2026-10-06T10:00', end: '2026-10-06T11:00' }, USER);
    const fixed = ev(h, personal.id, 'Dentist', '2026-10-06T10:30', '2026-10-06T11:30'); // a new fixed event lands on top of the block
    const scan = await h.app.conflicts.scan();
    const c = scan.conflicts.find((x) => x.type === 'overlap')!;
    assert.equal(c.safeToAutoAdjust, true);
    // without a standing permission: just a proposal
    const p = await h.app.gateway.invoke('conflicts_resolve_safe', { conflictId: c.id }, USER);
    assert.equal(p.status, 'pending_confirmation');
    assert.match((p as { description: string }).description, /moving your own block "Focus: Prep slides"/);
    assert.equal(h.backend.events.find((e) => e.title === 'Focus: Prep slides')!.startUtc, '2026-10-06T14:00:00.000Z');
    await grant(h, 'conflicts_resolve_safe', [{ field: 'action', op: 'eq', value: 'auto_adjust_block' }]);
    await grant(h, 'timeblock_adjust', [{ field: 'action', op: 'eq', value: 'adjust_block' }]);
    const r = await h.app.gateway.invoke('conflicts_resolve_safe', { conflictId: c.id }, USER);
    assert.equal(r.status, 'ok');
    const blk = h.backend.events.find((e) => e.title === 'Focus: Prep slides')!;
    assert.ok(Date.parse(blk.startUtc) >= Date.parse(fixed.endUtc) + 10 * 60000 || Date.parse(blk.endUtc) <= Date.parse(fixed.startUtc) - 10 * 60000, 'moved clear of the dentist with the buffer');
    assert.equal(h.backend.events.find((e) => e.title === 'Dentist')!.startUtc, '2026-10-06T14:30:00.000Z', 'your fixed event never moves');
    assert.equal((h.app.db.prepare('SELECT status FROM conflicts WHERE id = ?').get(c.id) as { status: string }).status, 'resolved');
    // clash between two fixed events: this tool refuses
    const a = ev(h, personal.id, 'X', '2026-10-13T10:00', '2026-10-13T11:00');
    ev(h, personal.id, 'Y', '2026-10-13T10:30', '2026-10-13T11:30');
    const c2 = (await h.app.conflicts.scan()).conflicts.find((x) => /"X"/.test(x.summary))!;
    assert.equal((await h.app.gateway.invoke('conflicts_resolve_safe', { conflictId: c2.id }, USER)).status, 'denied');
    assert.equal(h.backend.events.find((e) => e.id === a.id)!.startUtc, '2026-10-13T14:00:00.000Z');
  } finally { h.cleanup(); }
});

test('blocks follow the phone: moved on the phone keeps the link; deleted on the phone releases the task; done task completes the block', async () => {
  const { h } = await sched();
  try {
    const t1 = await addTask(h, { title: 'One', effortMinutes: 30 });
    const t2 = await addTask(h, { title: 'Two', effortMinutes: 30 });
    const t3 = await addTask(h, { title: 'Three', effortMinutes: 30 });
    await grant(h, 'timeblock_create', [{ field: 'purpose', op: 'eq', value: 'task' }]);
    for (const [t, hr] of [[t1, '09'], [t2, '11'], [t3, '14']] as const) await h.app.gateway.invoke('timeblock_create', { purpose: 'task', taskId: t.id, start: `2026-10-06T${hr}:00`, end: `2026-10-06T${hr}:30` }, USER);
    await syncAll(h.app);
    const e1 = h.backend.events.find((e) => e.title === 'Focus: One')!;
    e1.startUtc = '2026-10-06T19:00:00.000Z'; e1.endUtc = '2026-10-06T19:30:00.000Z'; // moved on the phone
    h.backend.events = h.backend.events.filter((e) => e.title !== 'Focus: Two'); // deleted on the phone
    await h.app.gateway.invoke('tasks_complete', { taskId: t3.id }, USER).then((r) => approve(h, r));
    await syncAll(h.app);
    const blocks = Object.fromEntries((h.app.db.prepare('SELECT linked_task_id AS t, status FROM time_blocks').all() as { t: string; status: string }[]).map((b) => [b.t, b.status]));
    assert.equal(blocks[t1.id], 'active');
    assert.equal(blocks[t2.id], 'released');
    assert.equal(blocks[t3.id], 'completed');
    assert.equal((h.app.db.prepare('SELECT status FROM tasks WHERE id = ?').get(t2.id) as { status: string }).status, 'open', 'its task is open again, never lost');
    const row = h.app.calendar.getEvents('2026-10-06T00:00:00Z', '2026-10-07T00:00:00Z').find((e) => e.title_display === 'Focus: One')!;
    assert.equal(row.flexibility, 'flexible');
  } finally { h.cleanup(); }
});

test('the Hub never reaches a calendar the model should not: scan and slots only use planning calendars', async () => {
  const { h } = await sched();
  try {
    const work = h.backend.addCalendar('Work', 'Exchange');
    ev(h, work.id, 'CANARY-WORK-CLASH', '2026-10-06T10:00', '2026-10-06T11:00');
    const fam = h.backend.addCalendar('Family');
    ev(h, fam.id, 'Family thing', '2026-10-06T10:00', '2026-10-06T11:00');
    await h.app.calendar.discover();
    h.app.calendar.setInclusion('Family', { access: 'read', planning: false });
    await syncAll(h.app);
    const s = await h.app.conflicts.scan();
    assert.equal(JSON.stringify(s).includes('CANARY'), false);
    assert.equal(s.conflicts.length, 0, 'a non-planning calendar does not create clashes');
    assert.ok(eventRowId);
  } finally { h.cleanup(); }
});
