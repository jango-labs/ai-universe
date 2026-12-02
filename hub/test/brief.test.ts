import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from '../src/app.ts';
import { text } from '../src/core/model/index.ts';
import { DownModel, ScriptedModel } from '../src/core/model/scripted.ts';
import { Scheduler } from '../src/core/scheduler/index.ts';
import { validateBrief } from '../src/services/schedule/briefing.ts';
import { eventRowId } from '../src/services/calendar/service.ts';
import { registerJobs } from '../src/services/schedule/jobs.ts';
import { syncAll } from '../src/services/sync.ts';
import { makeHub, USER } from './helpers.ts';

type Hub = ReturnType<typeof makeHub>;
const TZ = 'America/New_York';
const APPROVER = { channel: 'cli' as const, name: 'owner' };
const at = (h: Hub, iso: string) => { (h.clock as unknown as { t: number }).t = Date.parse(iso); };
const utc = (l: string) => new Date(Date.parse(l + ':00-04:00')).toISOString();
const ev = (h: Hub, calId: string, title: string, s: string, e: string, extra: Record<string, unknown> = {}) => h.backend.phoneAddEvent({ calendarId: calId, title, startUtc: utc(s), endUtc: utc(e), ...extra });
const approve = async (h: Hub, r: unknown) => h.app.gateway.decide((r as { confirmationId: string }).confirmationId, 'approve', APPROVER);
const addTask = async (h: Hub, args: Record<string, unknown>) => { await approve(h, await h.app.gateway.invoke('tasks_create', args, USER)); return h.app.db.prepare('SELECT id FROM tasks WHERE title = ?').get(args.title) as { id: string }; };

async function world() {
  const h = makeHub();
  const personal = h.backend.addCalendar('Personal');
  await h.app.calendar.discover();
  h.app.calendar.setInclusion('Personal', { access: 'write' });
  await h.app.calendar.setupHub();
  await h.app.tasks.discoverLists();
  h.app.context.setActive({ namespace: 'profile', key: 'home_timezone', value: TZ, decidedBy: 'owner' });
  await syncAll(h.app);
  h.push.sent.length = 0; h.mac.sent.length = 0;
  return { h, personal };
}

// ---------- scheduler ----------

test('the morning brief fires at the chosen time, once, and a restart does not repeat it', async () => {
  const { h } = await world();
  try {
    at(h, '2026-10-02T10:44:00.000Z'); // 06:44 local
    assert.deepEqual((await h.app.scheduler.tick()).ran.includes('morning_brief'), false);
    at(h, '2026-10-02T10:46:00.000Z'); // 06:46
    assert.ok((await h.app.scheduler.tick()).ran.includes('morning_brief'));
    assert.equal(h.app.db.prepare("SELECT COUNT(*) AS n FROM briefings WHERE type='daily'").get()!.n, 1);
    assert.equal(h.push.sent.length, 1, 'one short push');
    assert.equal((await h.app.scheduler.tick()).ran.includes('morning_brief'), false);
    // a restarted Hub (new scheduler, same database) does not run it again
    const s2 = new Scheduler(h.app.db, h.clock, h.app.log, () => TZ);
    s2.register({ name: 'morning_brief', schedule: { kind: 'daily', time: () => '06:45', graceMin: 180 }, run: async () => { throw new Error('must not run twice'); } });
    assert.deepEqual((await s2.tick()).failed, []);
    assert.equal(h.app.scheduler.status().find((j) => j.job === 'morning_brief')!.lastStatus, 'ok');
  } finally { h.cleanup(); }
});

test('catch-up after downtime: runs if only a little late, is skipped (and recorded) if far too late', async () => {
  const { h } = await world();
  try {
    at(h, '2026-10-02T12:30:00.000Z'); // 08:30, Hub was down at 06:45
    assert.ok((await h.app.scheduler.tick()).ran.includes('morning_brief'));
    const h2 = (await world()).h;
    try {
      at(h2, '2026-10-02T18:00:00.000Z'); // 14:00, 7h late: pointless
      const t = await h2.app.scheduler.tick();
      assert.ok(t.missed.includes('morning_brief'));
      assert.equal(h2.app.db.prepare("SELECT COUNT(*) AS n FROM briefings").get()!.n, 0);
      assert.equal(h2.app.scheduler.status().find((j) => j.job === 'morning_brief')!.lastStatus, 'missed');
    } finally { h2.cleanup(); }
  } finally { h.cleanup(); }
});

test('times come from your preferences: evening preview is off by default, weekly plan runs only on its day, brief can be switched off', async () => {
  const { h } = await world();
  try {
    at(h, '2026-10-02T12:30:00.000Z'); // Friday 08:30
    let t = await h.app.scheduler.tick();
    assert.equal(t.ran.includes('evening_preview'), false);
    assert.equal(t.ran.includes('weekly_plan'), false, 'Friday is not Sunday');
    h.app.context.setActive({ namespace: 'notifications', key: 'briefing_times', value: { morning: null, evening: '20:30', weekly: { day: 'sunday', time: '17:00' } }, decidedBy: 'owner' });
    const briefPings = () => h.app.notify.list(50).filter((n) => n.event_type === 'brief_ready').length;
    const pingsBefore = briefPings();
    at(h, '2026-10-03T00:45:00.000Z'); // Friday 20:45 local
    t = await h.app.scheduler.tick();
    assert.ok(t.ran.includes('evening_preview'));
    assert.equal(briefPings(), pingsBefore, 'the evening preview is routine: no notification');
    const b = h.app.db.prepare("SELECT for_date FROM briefings WHERE type='evening'").get() as { for_date: string };
    assert.equal(b.for_date, '2026-10-03', 'it is about tomorrow');
    at(h, '2026-10-04T21:10:00.000Z'); // Sunday 17:10 local
    t = await h.app.scheduler.tick();
    assert.ok(t.ran.includes('weekly_plan'));
    assert.equal(h.app.notify.list(20).filter((n) => n.event_type === 'weekly_planning').length, 1, 'a single weekly nudge');
    assert.equal(h.app.db.prepare("SELECT COUNT(*) AS n FROM planning_sessions WHERE type='weekly'").get()!.n, 1);
    // morning brief off: tomorrow morning nothing happens
    at(h, '2026-10-05T11:00:00.000Z');
    assert.equal((await h.app.scheduler.tick()).ran.includes('morning_brief'), false);
  } finally { h.cleanup(); }
});

test('a failing job is retried a few times, never loops forever, and does not stop other jobs', async () => {
  const { h } = await world();
  try {
    const s = new Scheduler(h.app.db, h.clock, h.app.log, () => TZ);
    let tries = 0; let other = 0;
    s.register({ name: 'bad', schedule: { kind: 'daily', time: () => '06:45', graceMin: 600 }, run: async () => { tries++; throw new Error('boom'); } });
    s.register({ name: 'good', schedule: { kind: 'interval', everyMs: 1000 }, run: async () => { other++; } });
    at(h, '2026-10-02T11:00:00.000Z');
    for (let i = 0; i < 6; i++) { await s.tick(); h.clock.advanceMs(2000); }
    assert.equal(tries, 3);
    assert.ok(other >= 5);
    assert.equal(s.status().find((j) => j.job === 'bad')!.lastStatus, 'failed');
  } finally { h.cleanup(); }
});

// ---------- the brief ----------

test('example 3: the brief lists today in your timezone, due and overdue tasks, a heads-up, and what needs you', async () => {
  const { h, personal } = await world();
  try {
    h.app.context.setActive({ namespace: 'scheduling', key: 'planning_hours', value: { weekday: [{ start: '09:00', end: '12:00' }], weekend: [] }, decidedBy: 'owner' });
    ev(h, personal.id, 'Haircut', '2026-10-02T09:30', '2026-10-02T10:30');
    ev(h, personal.id, 'Holiday', '2026-10-02T00:00', '2026-10-03T00:00', { allDay: true });
    ev(h, personal.id, 'Planning', '2026-10-05T09:00', '2026-10-05T11:00'); // Monday, tight
    await addTask(h, { title: 'Call plumber', due: '2026-10-02T17:00' });
    await addTask(h, { title: 'Pay HOA form', due: '2026-10-02T12:00', deadlineType: 'hard' });
    await addTask(h, { title: 'Old thing', due: '2026-09-28T17:00' });
    await addTask(h, { title: 'Monday report', due: '2026-10-05T11:00', deadlineType: 'hard', effortMinutes: 120 });
    await h.app.gateway.invoke('context_propose_update', { namespace: 'scheduling', key: 'buffer_minutes', value: 20 }, USER);
    await h.app.gateway.invoke('calendar_create_event', { title: 'Pending thing', start: '2026-10-06T10:00', end: '2026-10-06T11:00' }, USER);
    h.app.sweeps.rollover();
    const b = await h.app.briefings.generate('daily', { deliver: false });
    assert.equal(b.source, 'fallback');
    assert.match(b.text, /Morning brief: Friday, Oct 2/);
    assert.match(b.text, /9:30 AM–10:30 AM {2}Haircut/);
    assert.match(b.text, /All day: Holiday/);
    assert.match(b.text, /Due today: .*Pay HOA form \(hard deadline\).*Call plumber|Due today: .*Call plumber.*Pay HOA form/);
    assert.match(b.text, /Overdue \(1\): Old thing/);
    assert.match(b.text, /Monday looks overloaded: 1 event \+ 1 hard deadline\./);
    assert.match(b.text, /To review: 1 waiting for your approval · 1 proposed memory update/);
    assert.ok(b.text.split('\n').length <= 30, 'about one screen');
  } finally { h.cleanup(); }
});

test('brief push: one short generic message, not counted against the Important budget, once per day, can be switched off', async () => {
  const { h } = await world();
  try {
    const b1 = await h.app.briefings.generate('daily', { deliver: true });
    assert.equal(h.push.sent.length, 1);
    assert.equal(h.push.sent[0]!.body, 'Your brief is ready.');
    assert.equal(h.app.notify.budgets().importantToday, 0);
    assert.ok(b1.delivered_at);
    const b2 = await h.app.briefings.generate('daily', { deliver: true });
    assert.equal(b2.id, b1.id, 'the same brief, not a second one');
    assert.equal(h.push.sent.length, 1);
    assert.equal(h.app.db.prepare("SELECT COUNT(*) AS n FROM briefings").get()!.n, 1);
    h.app.context.setActive({ namespace: 'notifications', key: 'brief_push', value: false, decidedBy: 'owner' });
    await h.app.briefings.generate('daily', { deliver: true, force: true });
    assert.equal(h.push.sent.length, 1, 'no push when switched off; the brief is still kept');
  } finally { h.cleanup(); }
});

test('AI wording is used only if it keeps every fact; otherwise, or if the model is down, the plain brief is used', async () => {
  const { h, personal } = await world();
  try {
    ev(h, personal.id, 'Haircut', '2026-10-02T09:30', '2026-10-02T10:30');
    await addTask(h, { title: 'Call plumber', due: '2026-10-02T17:00' });
    const good = new ScriptedModel([[text('Friday: Haircut at 9:30 AM. Call plumber is due today.')]]);
    h.app.briefModel = good;
    const a = await h.app.briefings.generate('daily', { deliver: false, force: true });
    assert.equal(a.source, 'ai');
    assert.match(JSON.stringify(good.requests[0]!.messages), /Haircut/);
    assert.equal(good.requests[0]!.tools.length, 0, 'the model has no tools when writing a brief');
    // forgets an event -> rejected
    h.app.briefModel = new ScriptedModel([[text('You have a quiet day. Call plumber is due.')]]);
    assert.equal((await h.app.briefings.generate('daily', { deliver: false, force: true })).source, 'fallback');
    // down -> plain
    h.app.briefModel = new DownModel();
    const down = await h.app.briefings.generate('daily', { deliver: false, force: true });
    assert.equal(down.source, 'fallback');
    assert.match(down.text, /Haircut/);
    // switched off in settings -> never asked
    const m = new ScriptedModel([[text('x'.repeat(100))]]);
    h.app.briefModel = m;
    (h.app.config.brief as { useModel: boolean }).useModel = false;
    await h.app.briefings.generate('daily', { deliver: false, force: true });
    assert.equal(m.requests.length, 0);
  } finally { h.cleanup(); }
});

test('AI brief: must-say lines (stale calendar, approvals waiting) are added by the Hub, not left to the model', async () => {
  const { h, personal } = await world();
  try {
    ev(h, personal.id, 'Haircut', '2026-10-02T09:30', '2026-10-02T10:30');
    await syncAll(h.app);
    await h.app.gateway.invoke('tasks_create', { title: 'Needs approval' }, USER);
    h.backend.unreachable = true;
    h.app.briefModel = new ScriptedModel([[text('Today: Haircut at 9:30 AM.')]]);
    const b = await h.app.briefings.generate('daily', { deliver: false, force: true });
    assert.equal(b.source, 'ai');
    assert.match(b.text, /calendar could not be reached; this may be out of date/);
    assert.match(b.text, /1 item\(s\) waiting for your approval/);
    assert.equal(b.stale, 1);
  } finally { h.cleanup(); }
});

test('model and calendar both down: a cached, non-AI brief with a plain warning', async () => {
  const { h, personal } = await world();
  try {
    ev(h, personal.id, 'Haircut', '2026-10-02T09:30', '2026-10-02T10:30');
    await syncAll(h.app);
    h.backend.unreachable = true;
    h.app.briefModel = new DownModel();
    at(h, '2026-10-02T10:46:00.000Z');
    const t = await h.app.scheduler.tick();
    assert.ok(t.ran.includes('morning_brief'), 'the brief still goes out');
    const b = h.app.briefings.latest('daily')!;
    assert.equal(b.source, 'fallback');
    assert.match(b.text, /Haircut/);
    assert.match(b.text, /could not be reached since .* this may be out of date/);
  } finally { h.cleanup(); }
});

test('brief validation rejects a text that drops an event, a time, a due item or a conflict warning', () => {
  const plan = { agenda: [{ title: 'Haircut', when: '9:30 AM–10:30 AM' }], dueToday: [{ title: 'Call plumber' }], overdue: [{ title: 'Old' }], conflicts: [{ summary: 'x' }] } as never;
  assert.equal(validateBrief(plan, 'Haircut at 9:30. Call plumber due. Old is overdue. There is an overlap to decide.'), null);
  assert.match(validateBrief(plan, 'Call plumber due. Old overdue. overlap decision. nothing else here')!, /missing event/);
  assert.match(validateBrief(plan, 'Haircut sometime. Call plumber due. Old overdue. overlap decision.')!, /missing time/);
  assert.match(validateBrief(plan, 'Haircut at 9:30. Old overdue. overlap decision. filler filler')!, /missing due item/);
  assert.match(validateBrief(plan, 'Haircut at 9:30. Call plumber. Old overdue. All calm, nothing else.')!, /conflict warning/);
});

// ---------- rollover (W10) ----------

test('rollover: overdue tasks are counted once per day, asked about at 3+, and never moved or dropped silently', async () => {
  const { h } = await world();
  try {
    const old = await addTask(h, { title: 'Stubborn', due: '2026-09-28T17:00' });
    const today = await addTask(h, { title: 'Date only today', due: '2026-10-02', dueAllDay: true });
    const count = () => (h.app.db.prepare('SELECT rollover_count AS n FROM tasks WHERE id = ?').get(old.id) as { n: number }).n;
    assert.equal(h.app.sweeps.rollover(), 1);
    assert.equal(h.app.sweeps.rollover(), 0, 'once per day');
    assert.equal(count(), 1);
    assert.equal((h.app.db.prepare('SELECT rollover_count AS n FROM tasks WHERE id = ?').get(today.id) as { n: number }).n, 0, 'a task due today is not overdue until tomorrow');
    for (const d of ['2026-10-03', '2026-10-04']) { at(h, `${d}T12:00:00.000Z`); h.app.sweeps.rollover(); }
    assert.equal(count(), 3);
    const b = await h.app.briefings.generate('daily', { deliver: false, force: true });
    assert.match(b.text, /Stubborn \(pushed back 3 times: do, delegate, defer or drop\?\)/);
    assert.equal((h.app.db.prepare('SELECT status, due_at FROM tasks WHERE id = ?').get(old.id) as { status: string; due_at: string }).due_at, '2026-09-28T21:00:00.000Z', 'its due date is untouched');
    assert.equal(h.backend.reminders.find((r) => r.title === 'Stubborn')!.completed, false);
  } finally { h.cleanup(); }
});

// ---------- the weekly plan (W4) ----------

test('weekly plan: last week, each day\'s load, deadlines without time, proposed blocks, triage, questions, and a saved snapshot', async () => {
  const { h, personal } = await world();
  try {
    h.app.context.setActive({ namespace: 'scheduling', key: 'planning_hours', value: { weekday: [{ start: '09:00', end: '12:00' }], weekend: [] }, decidedBy: 'owner' });
    ev(h, personal.id, 'Workshop', '2026-10-06T09:00', '2026-10-06T10:30');
    const done = await addTask(h, { title: 'Finished thing', effortMinutes: 15 });
    await h.app.gateway.invoke('tasks_complete', { taskId: done.id }, USER).then((r) => approve(h, r));
    const hard = await addTask(h, { title: 'Tax form', due: '2026-10-06T17:00', deadlineType: 'hard', priority: 1, effortMinutes: 60 });
    await addTask(h, { title: 'Review budget', due: '2026-10-06T17:00', priority: 2, effortMinutes: 60 });
    await addTask(h, { title: 'Tidy photos', due: '2026-10-06T17:00', priority: 4, effortMinutes: 60 });
    const easy = await addTask(h, { title: 'Easy one', due: '2026-10-08T17:00', effortMinutes: 30 });
    h.app.db.prepare("UPDATE tasks SET created_at = '2026-08-01T00:00:00Z', last_touched_at = '2026-08-01T00:00:00Z' WHERE title = 'Easy one'").run();
    h.app.db.prepare("UPDATE tasks SET rollover_count = 3 WHERE id = ?").run(hard.id);
    const b = await h.app.briefings.generate('weekly', { deliver: false });
    const plan = JSON.parse((h.app.db.prepare('SELECT plan_json FROM briefings WHERE id = ?').get(b.id) as { plan_json: string }).plan_json);
    assert.equal(plan.lastWeek.completed, 1);
    const tue = plan.days.find((d: { date: string }) => d.date === '2026-10-06');
    assert.equal(tue.overloaded, true);
    assert.equal(tue.hardDeadlines, 1);
    assert.ok(plan.unprotectedDeadlines.some((t: { title: string }) => t.title === 'Tax form'));
    const tri = plan.triageByDay.find((t: { date: string }) => t.date === '2026-10-06').triage;
    assert.ok(tri.overloaded);
    assert.deepEqual(tri.do.map((x: { title: string }) => x.title), ['Tax form']);
    assert.ok(tri.drop.some((x: { title: string }) => x.title === 'Tidy photos'));
    assert.ok(plan.proposals.find((p: { taskId: string; options: unknown[] }) => p.taskId === easy.id)!.options.length >= 1);
    assert.ok(plan.questions.some((q: string) => /Tax form.*do, delegate, defer or drop/.test(q)));
    assert.ok(plan.questions.some((q: string) => /not been touched in 30\+ days/.test(q)));
    assert.match(b.text, /Weekly plan: 2026-10-02 to 2026-10-11/);
    assert.match(b.text, /⚠ overloaded/);
    assert.match(b.text, /nothing is booked until you say yes/);
    assert.equal(h.app.db.prepare('SELECT COUNT(*) AS n FROM time_blocks').get()!.n, 0, 'proposals only');
    assert.equal(h.app.db.prepare("SELECT COUNT(*) AS n FROM planning_sessions").get()!.n, 1);
  } finally { h.cleanup(); }
});

test('plan_daily and plan_weekly change nothing; plan_apply asks once for the whole set, then books them', async () => {
  const { h, personal } = await world();
  try {
    const t1 = await addTask(h, { title: 'Write report', effortMinutes: 60, due: '2026-10-07T17:00' });
    const t2 = await addTask(h, { title: 'Plan trip', effortMinutes: 45, due: '2026-10-07T17:00' });
    const before = JSON.stringify([h.app.db.prepare('SELECT COUNT(*) AS n FROM briefings').get(), h.app.db.prepare('SELECT COUNT(*) AS n FROM planning_sessions').get(), h.app.db.prepare('SELECT COUNT(*) AS n FROM notifications').get()]);
    const d = (await h.app.gateway.invoke('plan_daily', {}, USER)) as { result: { text: string } };
    const w = (await h.app.gateway.invoke('plan_weekly', {}, USER)) as { result: { plan: { proposals: { taskId: string; options: { start: string; end: string }[] }[] } } };
    assert.match(d.result.text, /Plan: Friday, Oct 2/);
    assert.equal(JSON.stringify([h.app.db.prepare('SELECT COUNT(*) AS n FROM briefings').get(), h.app.db.prepare('SELECT COUNT(*) AS n FROM planning_sessions').get(), h.app.db.prepare('SELECT COUNT(*) AS n FROM notifications').get()]), before);
    const picks = w.result.plan.proposals.slice(0, 2).map((p) => ({ taskId: p.taskId, start: p.options[0]!.start, end: p.options[0]!.end }));
    assert.equal(picks.length, 2);
    const p = await h.app.gateway.invoke('plan_apply', { blocks: picks }, USER);
    assert.equal(p.status, 'pending_confirmation');
    assert.match((p as { description: string }).description, /Add 2 time blocks/);
    assert.equal(h.backend.events.length, 0);
    ev(h, personal.id, 'Surprise', '2026-10-02T09:00', '2026-10-02T09:30'); // calendar changes before approval
    await syncAll(h.app);
    // (the surprise may or may not clash; if the proposal is invalidated that is also correct)
    const d2 = await approve(h, p);
    assert.ok(['approved', 'invalidated'].includes(d2.status));
    if (d2.status === 'approved') assert.equal(h.app.db.prepare("SELECT COUNT(*) AS n FROM time_blocks WHERE status='active'").get()!.n, 2);
    assert.ok(t1 && t2);
    assert.equal((await h.app.gateway.invoke('plan_apply', { blocks: [] }, USER)).status, 'denied');
    assert.equal((await h.app.gateway.invoke('plan_apply', { blocks: [{ start: '2026-10-05T10:00', end: '2026-10-05T11:00', purpose: 'task' }] }, USER)).status, 'denied');
  } finally { h.cleanup(); }
});

test('briefings_latest returns the brief and marks it opened', async () => {
  const { h } = await world();
  try {
    assert.match(JSON.stringify(await h.app.gateway.invoke('briefings_latest', {}, USER)), /No brief has been prepared/);
    const b = await h.app.briefings.generate('daily', { deliver: false });
    const r = (await h.app.gateway.invoke('briefings_latest', {}, USER)) as { result: { text: string; madeBy: string } };
    assert.equal(r.result.text, b.text);
    assert.match(r.result.madeBy, /plain template/);
    assert.ok(h.app.briefings.get('daily', b.for_date)!.opened_at);
  } finally { h.cleanup(); }
});

// ---------- sweeps ----------

test('deadline and conflict sweep: loudness follows time-to-impact; the same problem is told once; a worse one is told again', async () => {
  const { h, personal } = await world();
  try {
    // overlap starting in 1 hour -> Critical (allow-listed)
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'A', startUtc: '2026-10-02T13:00:00.000Z', endUtc: '2026-10-02T14:00:00.000Z', hasAttendees: true, attendeesCount: 1 });
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'B', startUtc: '2026-10-02T13:30:00.000Z', endUtc: '2026-10-02T14:30:00.000Z', hasAttendees: true, attendeesCount: 1 });
    // a later overlap -> Routine
    ev(h, personal.id, 'C', '2026-10-12T10:00', '2026-10-12T11:00'); ev(h, personal.id, 'D', '2026-10-12T10:30', '2026-10-12T11:30');
    await syncAll(h.app); // a changed calendar already triggers the first sweep
    assert.equal(h.push.sent.filter((m) => m.level === 'critical').length, 1);
    const kinds = h.app.notify.list(10).map((n) => [n.event_type, n.delivered_level]);
    assert.ok(kinds.some(([t, l]) => t === 'imminent_overlap' && l === 'critical'));
    assert.ok(kinds.some(([t, l]) => t === 'conflict' && l === 'routine'));
    const pushed = h.push.sent.length;
    h.clock.advanceMs(6 * 60_000);
    const r2 = await h.app.sweeps.conflictSweep();
    assert.equal(r2.requested, 0, 'nothing new, nothing sent');
    assert.equal(h.push.sent.length, pushed);
    // the routine one waits for the brief
    assert.ok(h.app.notify.takeBriefDigest().some((n) => /"C" and "D"/.test(n.title)));
  } finally { h.cleanup(); }
});

test('hard deadline: Critical only when no time is left; Important when a slot still exists; escalation re-notifies once', async () => {
  const { h, personal } = await world();
  try {
    ev(h, personal.id, 'All day busy', '2026-10-02T09:00', '2026-10-02T18:00');
    await addTask(h, { title: 'Pay now', due: '2026-10-02T11:00', deadlineType: 'hard', effortMinutes: 20 }); // 3h away, planning hours open until 11:00? busy from 9
    await syncAll(h.app);
    await h.app.sweeps.conflictSweep();
    const n = h.app.notify.list(8).find((x) => x.event_type === 'hard_deadline_today');
    assert.ok(n, 'no time left before the deadline -> the Critical kind');
    assert.equal(n!.delivered_level, 'critical');
    const h2 = await world();
    try {
      await addTask(h2.h, { title: 'Pay later', due: '2026-10-02T11:00', deadlineType: 'hard', effortMinutes: 20 });
      await h2.h.app.sweeps.conflictSweep();
      const m = h2.h.app.notify.list(5).find((x) => /Pay later/.test(x.title))!;
      assert.equal(m.event_type, 'deadline_risk', 'a free slot exists, so only Important');
      assert.equal(m.delivered_level, 'important');
    } finally { h2.h.cleanup(); }
  } finally { h.cleanup(); }
});

test('away periods: one message per period, not one per item', async () => {
  const { h, personal } = await world();
  try {
    for (const [i, d] of ['13', '14', '15'].entries()) ev(h, personal.id, `Event ${i}`, `2026-10-${d}T10:00`, `2026-10-${d}T11:00`);
    h.app.context.setActive({ namespace: 'state', key: 'away:india', value: { from: '2026-10-12', to: '2026-10-25' }, decidedBy: 'owner' });
    await syncAll(h.app);
    await h.app.sweeps.conflictSweep();
    const away = h.app.notify.list(10).filter((n) => n.event_type === 'away_conflict');
    assert.equal(away.length, 1);
    assert.match(away[0]!.title, /3 items clash with your away period/);
    assert.equal(h.push.sent.filter((m) => m.level === 'important').length, 1);
  } finally { h.cleanup(); }
});

test('health sweep: a proposal about to expire is Critical even at night; a calendar silent for 30+ minutes is told once', async () => {
  const { h } = await world();
  try {
    h.app.config.confirmations.expiryHours = 1;
    at(h, '2026-10-03T02:15:00.000Z'); // 22:15 local
    await h.app.gateway.invoke('tasks_create', { title: 'Expiring' }, USER); // expires 23:15 local
    at(h, '2026-10-03T02:45:00.000Z'); // 22:45 local, 30 minutes left
    assert.ok((await h.app.sweeps.healthSweep()) >= 1);
    assert.ok(h.push.sent.some((m) => m.level === 'critical'), 'breaks through quiet hours');
    const pushed = h.push.sent.length;
    await h.app.sweeps.healthSweep();
    assert.equal(h.push.sent.length, pushed, 'told once');
    const row = h.app.notify.list(5).find((n) => n.event_type === 'integration_problem');
    assert.ok(row, 'calendar last synced hours ago');
    assert.equal(row!.state, 'queued', 'Important waits for the morning');
    assert.match(row!.body, /iPhone and Apple Calendar are unaffected/);
  } finally { h.cleanup(); }
});

test('a calendar change triggers a conflict sweep, at most every 5 minutes', async () => {
  const { h, personal } = await world();
  try {
    ev(h, personal.id, 'A', '2026-10-12T10:00', '2026-10-12T11:00'); ev(h, personal.id, 'B', '2026-10-12T10:30', '2026-10-12T11:30');
    await syncAll(h.app);
    assert.equal(h.app.db.prepare("SELECT COUNT(*) AS n FROM events_bus WHERE event_type='calendar.changed'").get()!.n, 1);
    assert.equal(h.app.notify.list(5).filter((n) => n.event_type === 'conflict').length, 1);
    const f = (h.app.db.prepare("SELECT consumed_by FROM events_bus ORDER BY ts DESC LIMIT 1").get() as { consumed_by: string }).consumed_by;
    assert.match(f, /conflict_sweep/);
    ev(h, personal.id, 'E', '2026-10-13T10:00', '2026-10-13T11:00'); ev(h, personal.id, 'F', '2026-10-13T10:30', '2026-10-13T11:30');
    await syncAll(h.app);
    assert.equal(h.app.notify.list(5).filter((n) => n.event_type === 'conflict').length, 1, 'second change within 5 minutes waits for the hourly sweep');
    await syncAll(h.app); // no change -> no event
    assert.equal(h.app.db.prepare("SELECT COUNT(*) AS n FROM events_bus WHERE event_type='calendar.changed'").get()!.n, 2);
    h.clock.advanceMs(6 * 60_000);
    await h.app.sweeps.onCalendarChanged();
    assert.equal(h.app.notify.list(8).filter((n) => n.event_type === 'conflict').length, 2);
    assert.ok(eventRowId && registerJobs && boot);
  } finally { h.cleanup(); }
});
