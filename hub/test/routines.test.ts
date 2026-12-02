import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncAll } from '../src/services/sync.ts';
import { makeHub, USER } from './helpers.ts';

type Hub = ReturnType<typeof makeHub>;
const TZ = 'America/New_York';
const APPROVER = { channel: 'cli' as const, name: 'owner' };
const at = (h: Hub, iso: string) => { (h.clock as unknown as { t: number }).t = Date.parse(iso); };
const utc = (l: string) => new Date(Date.parse(l + ':00-04:00')).toISOString();
const ev = (h: Hub, calId: string, title: string, s: string, e: string, extra: Record<string, unknown> = {}) => h.backend.phoneAddEvent({ calendarId: calId, title, startUtc: utc(s), endUtc: utc(e), ...extra });
const approve = (h: Hub, r: unknown) => h.app.gateway.decide((r as { confirmationId: string }).confirmationId, 'approve', APPROVER);
const grant = async (h: Hub, tool: string, scope: unknown) => approve(h, await h.app.gateway.invoke('permissions_grant', { description: tool, agent: 'schedule', tool, scope }, USER));

async function world() {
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
async function makeRoutine(h: Hub, over: Record<string, unknown> = {}) {
  const r = await h.app.gateway.invoke('routines_create', {
    name: 'Morning run', cadence: 'FREQ=WEEKLY;BYDAY=MO,WE,SA', durationMinutes: 45, goalPerWeek: 3,
    preferredWindows: [{ days: ['monday', 'wednesday', 'thursday', 'friday', 'saturday'], start: '06:30', end: '09:00' }], ...over,
  }, USER);
  assert.equal(r.status, 'pending_confirmation', JSON.stringify(r));
  await approve(h, r);
  return (h.app.db.prepare('SELECT id FROM routines WHERE name = ?').get(String(over.name ?? 'Morning run')) as { id: string }).id;
}
const addTask = async (h: Hub, args: Record<string, unknown>) => { await approve(h, await h.app.gateway.invoke('tasks_create', args, USER)); return h.app.db.prepare('SELECT id FROM tasks WHERE title = ?').get(args.title) as { id: string }; };

// ---------- routines (W9) ----------

test('routines: created only with your approval, validated in plain language, never promotable to a standing permission', async () => {
  const { h } = await world();
  try {
    for (const bad of [{ cadence: 'EVERY DAY' }, { cadence: 'FREQ=MONTHLY' }, { cadence: 'FREQ=WEEKLY;BYDAY=XX' }, { durationMinutes: 2 }, { preferredWindows: [{ days: ['someday'], start: '06:30', end: '09:00' }] }, { preferredWindows: [{ days: ['monday'], start: '09:00', end: '06:30' }] }]) {
      const r = await h.app.gateway.invoke('routines_create', { name: 'X', cadence: 'FREQ=WEEKLY;BYDAY=MO', durationMinutes: 30, ...bad }, USER);
      assert.equal(r.status, 'denied', JSON.stringify(bad));
    }
    const p = (await h.app.gateway.invoke('routines_create', { name: 'Morning run', cadence: 'FREQ=WEEKLY;BYDAY=MO,WE,SA', durationMinutes: 45, goalPerWeek: 3 }, USER)) as { description: string };
    assert.match(p.description, /Create the routine "Morning run".*Nothing is booked yet/);
    assert.equal(h.app.db.prepare('SELECT COUNT(*) AS n FROM routines').get()!.n, 0);
    const g = await h.app.gateway.invoke('permissions_grant', { description: 'x', agent: 'schedule', tool: 'routines_create', scope: [{ field: 'a', op: 'eq', value: 1 }] }, USER);
    assert.equal(((await approve(h, g)) as { result: { status: string } }).result.status, 'error');
  } finally { h.cleanup(); }
});

test('planning a routine: times only inside its preferred windows, on different days, around your calendar; nothing booked until you approve', async () => {
  const { h, personal } = await world();
  try {
    const id = await makeRoutine(h);
    ev(h, personal.id, 'Early meeting', '2026-10-05T06:30', '2026-10-05T08:00'); // Monday morning is busy
    const plan = (await h.app.gateway.invoke('routines_plan', { routineId: id, weekOf: '2026-10-05' }, USER)) as { result: { needed: number; options: { start: string; end: string; when: string }[]; note: string } };
    assert.equal(plan.result.needed, 3);
    assert.ok(plan.result.options.length >= 3);
    for (const o of plan.result.options) {
      const hh = Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(new Date(o.start)));
      const day = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'long' }).format(new Date(o.start)).toLowerCase();
      assert.ok(hh >= 6 && hh < 9, `inside the 6:30-9:00 window: ${o.when}`);
      assert.ok(['monday', 'wednesday', 'thursday', 'friday', 'saturday'].includes(day), day);
      assert.notEqual(o.start, utc('2026-10-05T06:30'), 'not on top of the early meeting');
    }
    assert.equal(new Set(plan.result.options.map((o) => o.start.slice(0, 10))).size, plan.result.options.length, 'different days');
    assert.match(plan.result.note, /Nothing is booked until you approve/);
    assert.equal(h.backend.events.filter((e) => e.url).length, 0);
    // book two of them through the normal approval
    const picks = plan.result.options.slice(0, 2).map((o) => ({ routineId: id, start: o.start, end: o.end }));
    const p = await h.app.gateway.invoke('plan_apply', { blocks: picks }, USER);
    assert.equal(p.status, 'pending_confirmation');
    await approve(h, p);
    assert.equal(h.app.db.prepare('SELECT COUNT(*) AS n FROM routine_instances').get()!.n, 2);
    const again = (await h.app.gateway.invoke('routines_plan', { routineId: id, weekOf: '2026-10-05' }, USER)) as { result: { needed: number } };
    assert.equal(again.result.needed, 1, 'planned occurrences count toward the weekly goal');
    assert.ok(h.backend.events.some((e) => e.title === 'Morning run'));
    assert.equal((await h.app.gateway.invoke('routines_plan', { routineId: 'nope' }, USER)).status, 'denied');
  } finally { h.cleanup(); }
});

test('adherence is reported neutrally; outcomes can be recorded by you (and made automatic only by a standing permission)', async () => {
  const { h } = await world();
  try {
    const id = await makeRoutine(h);
    const p = await h.app.gateway.invoke('routines_log_outcome', { routineId: id, outcome: 'done' }, USER);
    assert.equal(p.status, 'pending_confirmation', 'week 1: asks first');
    const d = (await approve(h, p)) as { result: { result: { summary: string } } };
    assert.equal(d.result.result.summary, 'Morning run: 1 of 3 this week.');
    assert.equal(h.app.db.prepare("SELECT source FROM routine_instances").get()!.source, 'owner', 'an ad-hoc occurrence was recorded');
    await grant(h, 'routines_log_outcome', [{ field: 'action', op: 'eq', value: 'log_outcome' }]);
    const auto = (await h.app.gateway.invoke('routines_log_outcome', { routineId: id, outcome: 'done', reason: 'felt great' }, USER)) as { status: string; result: { summary: string } };
    assert.equal(auto.status, 'ok');
    assert.equal(auto.result.summary, 'Morning run: 2 of 3 this week.');
    assert.equal(/missed|failed|behind|should|lazy/i.test(auto.result.summary), false, 'no scolding');
    assert.equal((await h.app.gateway.invoke('routines_log_outcome', { routineId: id, outcome: 'done' }, { agent: 'schedule', origin: 'email' })).status, 'pending_confirmation');
    const list = (await h.app.gateway.invoke('routines_list', {}, USER)) as { result: { summary: string; thisWeek: { done: number } }[] };
    assert.equal(list.result[0]!.thisWeek.done, 2);
  } finally { h.cleanup(); }
});

test('two consecutive misses trigger "does this still fit your week?"; skipped and away occurrences are not misses; a "done" resets it', async () => {
  const { h } = await world();
  try {
    const id = await makeRoutine(h, { name: 'Evening walk' });
    const mk = (start: string, outcome: string | null = null) => h.app.db.prepare('INSERT INTO routine_instances (id, routine_id, planned_start, planned_end, outcome, reason, ts, source) VALUES (?,?,?,?,?,?,?,?)')
      .run(crypto.randomUUID(), id, utc(start), utc(start.replace(/T(\d\d):/, (_m, hh: string) => `T${String(Number(hh) + 1).padStart(2, '0')}:`)), outcome, null, 'x', 'plan');
    h.app.db.prepare('UPDATE routines SET created_at = created_at').run();
    mk('2026-09-29T07:00'); mk('2026-10-01T07:00'); // two planned occurrences that nobody recorded
    at(h, '2026-10-02T12:00:00.000Z');
    const r1 = h.app.routines.closeOutOverdue();
    assert.equal(r1.missed, 2);
    const ad = h.app.routines.adherence(h.app.routines.get(id)!);
    assert.equal(ad.consecutiveMisses, 2);
    // the scheduler asks the question once, at routine level (it appears in the brief, it does not ping)
    at(h, '2026-10-02T13:00:00.000Z');
    await h.app.scheduler.tick();
    const q = h.app.notify.list(20).filter((n) => n.event_type === 'routine_at_risk');
    assert.equal(q.length, 1);
    assert.match(q[0]!.title, /Does "Evening walk" still fit your week\?/);
    assert.equal(q[0]!.delivered_level, 'routine');
    h.clock.advanceHours(2); await h.app.scheduler.tick();
    assert.equal(h.app.notify.list(30).filter((n) => n.event_type === 'routine_at_risk').length, 1, 'asked once, not every hour');
    const b = await h.app.briefings.generate('daily', { deliver: false, force: true });
    assert.match(b.text, /"Evening walk" has been missed 2 times in a row\. Does it still fit your week\? \(keep it, change the times, or pause it\)/);
    const list = (await h.app.gateway.invoke('routines_list', {}, USER)) as { result: { question?: string }[] };
    assert.match(list.result[0]!.question!, /Does it still fit/);
    // one "done" and it is no longer a streak
    await approve(h, await h.app.gateway.invoke('routines_log_outcome', { routineId: id, outcome: 'done' }, USER));
    assert.equal(h.app.routines.adherence(h.app.routines.get(id)!).consecutiveMisses, 0);
    // skipped does not count; away is skipped, not missed
    h.app.context.setActive({ namespace: 'state', key: 'away:trip', value: { from: '2026-10-03', to: '2026-10-10' }, decidedBy: 'owner' });
    mk('2026-10-04T07:00'); mk('2026-10-05T07:00', 'skipped');
    at(h, '2026-10-06T12:00:00.000Z');
    const r2 = h.app.routines.closeOutOverdue();
    assert.deepEqual([r2.missed, r2.skippedAway], [0, 1]);
  } finally { h.cleanup(); }
});

test('a routine block moved or removed on the phone keeps its record straight; a pause stops planning and nagging', async () => {
  const { h } = await world();
  try {
    const id = await makeRoutine(h);
    const plan = (await h.app.gateway.invoke('routines_plan', { routineId: id, weekOf: '2026-10-05' }, USER)) as { result: { options: { start: string; end: string }[] } };
    await approve(h, await h.app.gateway.invoke('plan_apply', { blocks: plan.result.options.slice(0, 2).map((o) => ({ routineId: id, start: o.start, end: o.end })) }, USER));
    await syncAll(h.app);
    const evs = h.backend.events.filter((e) => e.title === 'Morning run');
    evs[0]!.startUtc = '2026-10-07T11:00:00.000Z'; evs[0]!.endUtc = '2026-10-07T11:45:00.000Z'; // moved on the phone
    h.backend.events = h.backend.events.filter((e) => e.id !== evs[1]!.id); // deleted on the phone
    await syncAll(h.app);
    const inst = h.app.db.prepare('SELECT planned_start, outcome, reason FROM routine_instances ORDER BY planned_start').all() as { planned_start: string; outcome: string | null; reason: string | null }[];
    assert.ok(inst.some((i) => i.planned_start === '2026-10-07T11:00:00.000Z' && i.outcome === null), 'follows the move');
    assert.ok(inst.some((i) => i.outcome === 'moved' && /removed/.test(i.reason ?? '')), 'removal is "moved", not "missed"');
    await approve(h, await h.app.gateway.invoke('routines_update', { routineId: id, pausedUntil: '2026-12-31' }, USER));
    assert.equal(h.app.routines.isPaused(h.app.routines.get(id)!), true);
    const p = (await h.app.gateway.invoke('routines_plan', { routineId: id }, USER)) as { result: { options: unknown[]; note: string } };
    assert.deepEqual(p.result.options, []);
    assert.match(p.result.note, /paused/);
  } finally { h.cleanup(); }
});

test('the weekly plan and brief show where each routine stands, with an open slot, from midweek on', async () => {
  const { h } = await world();
  try {
    const id = await makeRoutine(h);
    await approve(h, await h.app.gateway.invoke('routines_log_outcome', { routineId: id, outcome: 'done' }, USER));
    at(h, '2026-10-02T12:00:00.000Z'); // Friday
    const b = await h.app.briefings.generate('weekly', { deliver: false, force: true });
    assert.match(b.text, /Routines:\n• Morning run: 1 of 3 this week; .*open\./);
    at(h, '2026-10-05T12:00:00.000Z'); // Monday: too early in the week to nudge
    assert.deepEqual(await h.app.plans.routineNotes(), []);
  } finally { h.cleanup(); }
});

// ---------- away periods (W11) ----------

test('example 5 for real: a two-week away period lists every clash with a concrete proposal, moves nothing, and tells the Orchestrator', async () => {
  const { h, personal } = await world();
  try {
    const id = await makeRoutine(h, { name: 'Run' });
    h.app.routines.addInstance(id, utc('2026-10-13T06:30'), utc('2026-10-13T07:15'), null);
    ev(h, personal.id, 'Plumber visit', '2026-10-14T10:00', '2026-10-14T11:00');
    ev(h, personal.id, 'Book club', '2026-10-15T19:00', '2026-10-15T21:00', { hasAttendees: true, attendeesCount: 3 });
    ev(h, personal.id, 'After trip', '2026-10-27T10:00', '2026-10-27T11:00');
    await addTask(h, { title: 'Fix the gutter', due: '2026-10-16T12:00', context: 'home' });
    await addTask(h, { title: 'Email Sam', due: '2026-10-16T12:00', context: 'online' });
    await syncAll(h.app);
    const bad = await h.app.gateway.invoke('away_state_set', { action: 'set', from: '2026-10-25', to: '2026-10-12' }, USER);
    assert.equal(bad.status, 'denied');
    const p = (await h.app.gateway.invoke('away_state_set', { action: 'set', from: '2026-10-12', to: '2026-10-25', label: 'India' }, USER)) as { description: string };
    assert.match(p.description, /Mark you as away from 2026-10-12 to 2026-10-25 \(India\).*Nothing is moved, cancelled or sent/);
    assert.equal(h.app.context.listFacts({ zone: 'state' }).length, 0, 'asks first: stated by you, confirmed');
    const d = (await approve(h, p)) as { result: { result: { periodId: string; conflicts: { summary: string; options: string[] }[]; note: string; passedToOrchestrator: boolean } } };
    const r = d.result.result;
    assert.equal(r.conflicts.length, 4);
    const titles = r.conflicts.map((c) => c.summary).join('\n');
    for (const t of ['Plumber visit', 'Book club', 'Fix the gutter', 'Run']) assert.match(titles, new RegExp(t));
    assert.doesNotMatch(titles, /After trip|Email Sam/);
    assert.match(r.conflicts.find((c) => /Plumber/.test(c.summary))!.options[0]!, /Move "Plumber visit" to .*Oct 26|Oct 27|Oct 28/, 'a concrete slot after you are back');
    assert.match(r.conflicts.find((c) => /Book club/.test(c.summary))!.options[0]!, /other attendees: you would need to tell them/);
    assert.match(r.conflicts.find((c) => /gutter/.test(c.summary))!.options[0]!, /Move the due date to 2026-10-26 \(your first day back\)/);
    assert.match(r.note, /Nothing has been changed/);
    assert.equal(r.passedToOrchestrator, true);
    assert.equal(h.app.db.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE subject = 'away_period' AND type = 'FYI'").get()!.n, 1);
    assert.equal(h.backend.events.find((e) => e.title === 'Plumber visit')!.startUtc, utc('2026-10-14T10:00'), 'nothing moved');
    assert.equal(h.backend.events.filter((e) => e.url).length, 0);
    // one message about it, not four
    assert.equal(h.app.notify.list(20).filter((n) => n.event_type === 'away_conflict').length, 1);
    // planning respects it; routine occurrences in it are skipped, not missed
    const slots = (await h.app.gateway.invoke('calendar_find_slots', { from: '2026-10-12T00:00', to: '2026-10-26T00:00', durationMinutes: 30 }, USER)) as { result: { options: unknown[] } };
    assert.equal(slots.result.options.length, 0);
    // overlapping periods are refused; clearing works and keeps history
    assert.equal((await h.app.gateway.invoke('away_state_set', { action: 'set', from: '2026-10-20', to: '2026-10-30' }, USER)).status, 'denied');
    const c = await h.app.gateway.invoke('away_state_set', { action: 'clear', id: r.periodId }, USER);
    await approve(h, c);
    assert.equal(h.app.context.listFacts({ zone: 'state', status: 'active' }).length, 0);
    assert.equal(h.app.context.listFacts({ zone: 'state', status: 'superseded' }).length, 1);
    const free = (await h.app.gateway.invoke('calendar_find_slots', { from: '2026-10-13T00:00', to: '2026-10-14T00:00', durationMinutes: 30 }, USER)) as { result: { options: unknown[] } };
    assert.ok(free.result.options.length > 0, 'planning resumes');
  } finally { h.cleanup(); }
});

test('the assistant is told it is away: the prompt context shows the state', async () => {
  const { h } = await world();
  try {
    await approve(h, await h.app.gateway.invoke('away_state_set', { action: 'set', from: '2026-10-12', to: '2026-10-25', label: 'India' }, USER));
    const ctx = (await h.app.gateway.invoke('agent_context', {}, USER)) as { result: { state: Record<string, { from: string }> } };
    assert.ok(Object.values(ctx.result.state).some((v) => v.from === '2026-10-12'));
  } finally { h.cleanup(); }
});

// ---------- preference learning (W13) ----------

function seedEvents(h: Hub, calId: string, n: number, hours: string[]) {
  const base = Date.parse('2026-09-07T00:00:00Z');
  for (let i = 0; i < n; i++) {
    const day = Math.floor(i / 4) * 7 + (i % 4);
    const hm = hours[i % hours.length]!;
    const [hh, mm] = hm.split(':').map(Number) as [number, number];
    const start = new Date(base + day * 86400_000 + (hh + 4) * 3600_000 + mm * 60_000).toISOString();
    h.app.db.prepare(`INSERT INTO events_index (id, calendar_id, apple_event_id, title_display, start_utc, end_utc, timezone, all_day, has_attendees, attendees_count, is_recurring, created_by, last_seen_at, created_at, updated_at, source)
      VALUES (?,?,?,?,?,?,?,0,0,0,0,'user','x','x','x','import')`).run(`seed${i}`, calId, `seed-apple-${i}`, 'Seed', start, new Date(Date.parse(start) + 3600_000).toISOString(), TZ);
  }
}

test('learning: habits become PROPOSALS with evidence; nothing changes until you approve; decided ideas never come back; at most weekly', async () => {
  const { h } = await world();
  try {
    const calId = (h.app.db.prepare("SELECT id FROM calendars WHERE name = 'Personal'").get() as { id: string }).id;
    seedEvents(h, calId, 20, ['09:30', '11:00', '13:00', '15:00']);
    const r = h.app.patterns.run();
    assert.deepEqual(r.proposed.map((p) => p.key).sort(), ['protected:early-mornings', 'protected:evenings']);
    assert.match(r.proposed[0]!.reason, /None of your last 20 events/);
    assert.equal(h.app.context.activeFact('scheduling', 'protected_windows'), null, 'nothing applied');
    const props = h.app.context.listFacts({ status: 'proposed' });
    assert.equal(props.length, 2);
    assert.ok(props.every((p) => p.source === 'observed' && p.owner_agent === 'schedule'));
    // too soon to raise more
    assert.equal(h.app.patterns.run().skipped, 'already ran this week');
    assert.deepEqual(h.app.patterns.run({ force: true }).proposed, [], 'already proposed: no nagging');
    // approve one, reject the other
    const early = props.find((p) => JSON.stringify(p.value).includes('Early mornings'))!;
    const eve = props.find((p) => JSON.stringify(p.value).includes('Evenings'))!;
    await approve(h, await h.app.gateway.invoke('context_apply_update', { proposalId: early.id }, USER));
    await approve(h, await h.app.gateway.invoke('context_reject_update', { proposalId: eve.id }, USER));
    assert.deepEqual((h.app.context.value('scheduling', 'protected_windows') as { name: string }[]).map((w) => w.name), ['Early mornings']);
    const status = Object.fromEntries(h.app.patterns.list().map((p) => [p.key, p.status]));
    assert.deepEqual(status, { 'protected:early-mornings': 'approved', 'protected:evenings': 'rejected' });
    assert.deepEqual(h.app.patterns.run({ force: true }).proposed, [], 'the rejected idea never returns');
    // and it really takes effect once approved: nothing can be planned before 9
    const slots = (await h.app.gateway.invoke('calendar_find_slots', { from: '2026-10-06T00:00', to: '2026-10-07T00:00', durationMinutes: 30, count: 8 }, USER)) as { result: { options: { start: string }[] } };
    assert.ok(slots.result.options.every((o) => new Date(o.start).getTime() >= Date.parse('2026-10-06T13:00:00Z')));
  } finally { h.cleanup(); }
});

test('learning needs real evidence, and can be switched off', async () => {
  const { h } = await world();
  try {
    const calId = (h.app.db.prepare("SELECT id FROM calendars WHERE name = 'Personal'").get() as { id: string }).id;
    seedEvents(h, calId, 8, ['09:30', '11:00']);
    assert.deepEqual(h.app.patterns.run({ force: true }).proposed, [], 'too few events');
    h.app.db.prepare('DELETE FROM events_index').run();
    seedEvents(h, calId, 20, ['07:30', '11:00', '19:00', '15:00']);
    assert.deepEqual(h.app.patterns.run({ force: true }).proposed, [], 'early and late events exist, so no such preference');
    h.app.db.prepare('DELETE FROM events_index').run();
    seedEvents(h, calId, 20, ['09:30', '11:00']);
    h.app.context.setActive({ namespace: 'scheduling', key: 'learning_enabled', value: false, decidedBy: 'owner' });
    assert.equal(h.app.patterns.run({ force: true }).skipped, 'learning is switched off');
  } finally { h.cleanup(); }
});

test('learning from the blocks you approve: mornings for focus work, errands on one day', async () => {
  const { h } = await world();
  try {
    await grant(h, 'timeblock_create', [{ field: 'calendar', op: 'eq', value: 'Hub' }]);
    for (let i = 0; i < 6; i++) {
      const t = await addTask(h, { title: `Deep ${i}`, effortMinutes: 60 });
      const day = 6 + i; // Oct 6.. 11
      assert.equal((await h.app.gateway.invoke('timeblock_create', { purpose: 'task', taskId: t.id, start: `2026-10-${String(day).padStart(2, '0')}T09:00`, end: `2026-10-${String(day).padStart(2, '0')}T10:00` }, USER)).status, 'ok');
    }
    for (const [i, d] of ['10', '17', '24', '31'].entries()) {
      const t = await addTask(h, { title: `Errand ${i}`, context: 'errand', effortMinutes: 45 });
      await h.app.gateway.invoke('timeblock_create', { purpose: 'task', taskId: t.id, start: `2026-10-${d}T10:00`, end: `2026-10-${d}T10:45` }, USER);
    }
    const r = h.app.patterns.run({ force: true });
    const keys = r.proposed.map((p) => p.key);
    assert.ok(keys.includes('energy:demanding-morning'));
    assert.ok(keys.includes('note:errands-saturday-morning'));
    assert.deepEqual(h.app.context.value('scheduling', 'energy_windows') ?? null, null);
  } finally { h.cleanup(); }
});

// ---------- standing commitments ----------

test('significant commitments always ask and can never be automatic', async () => {
  const { h } = await world();
  try {
    const p = (await h.app.gateway.invoke('commitments_change', { action: 'create', name: 'Choir', cadence: 'FREQ=WEEKLY;BYDAY=TH', durationMinutes: 120 }, USER)) as { description: string };
    assert.match(p.description, /significant recurring commitment, so it is always confirmed/);
    assert.equal(h.app.db.prepare('SELECT COUNT(*) AS n FROM recurring_commitments').get()!.n, 0);
    await approve(h, p);
    const g = await h.app.gateway.invoke('permissions_grant', { description: 'x', agent: 'schedule', tool: 'commitments_change', scope: [{ field: 'a', op: 'eq', value: 1 }] }, USER);
    assert.equal(((await approve(h, g)) as { result: { status: string } }).result.status, 'error');
    const id = (h.app.db.prepare('SELECT id FROM recurring_commitments').get() as { id: string }).id;
    assert.equal((await h.app.gateway.invoke('commitments_change', { action: 'end', id }, USER)).status, 'pending_confirmation');
    assert.equal((await h.app.gateway.invoke('commitments_change', { action: 'pause', id }, USER)).status, 'denied');
    assert.equal(((await h.app.gateway.invoke('commitments_list', {}, USER)) as { result: unknown[] }).result.length, 1);
  } finally { h.cleanup(); }
});

// ---------- editing and deleting routines ----------

test('routines: every field can be edited (with the approval text showing before → after), and undo restores them all', async () => {
  const { h } = await world();
  try {
    const id = await makeRoutine(h);
    const r = await h.app.gateway.invoke('routines_update', {
      routineId: id, name: 'Evening walk', description: 'Easy pace', cadence: 'FREQ=WEEKLY;BYDAY=TU,TH', durationMinutes: 30, goalPerWeek: 2, importance: 3, flexibility: 'fixed',
      preferredWindows: [{ days: ['tuesday', 'thursday'], start: '18:00', end: '20:00' }],
    }, USER);
    assert.equal(r.status, 'pending_confirmation', JSON.stringify(r));
    const desc = (r as { description: string }).description;
    assert.match(desc, /name: Morning run → Evening walk/);
    assert.match(desc, /minutes each time: 45 → 30/);
    assert.match(desc, /times per week: 3 → 2/);
    assert.match(desc, /flexibility: flexible → fixed/);
    assert.match(desc, /preferred times mon\/wed\/thu\/fri\/sat 06:30-09:00 → tue\/thu 18:00-20:00/);
    assert.equal(h.app.routines.get(id)!.name, 'Morning run', 'nothing changes before approval');
    await approve(h, r);
    const after = h.app.routines.get(id)!;
    assert.deepEqual([after.name, after.description, after.cadence, after.duration_min, after.flexibility, after.importance, h.app.routines.goalPerWeek(after)], ['Evening walk', 'Easy pace', 'FREQ=WEEKLY;BYDAY=TU,TH', 30, 'fixed', 3, 2]);
    const { performUndo, planUndo } = await import('../src/core/undo.ts');
    await performUndo(h.app, planUndo(h.app)!.auditId);
    const back = h.app.routines.get(id)!;
    assert.deepEqual([back.name, back.description, back.cadence, back.duration_min, back.flexibility, back.importance, h.app.routines.goalPerWeek(back)], ['Morning run', null, 'FREQ=WEEKLY;BYDAY=MO,WE,SA', 45, 'flexible', 2, 3]);
    assert.equal(h.app.routines.windows(back)[0]!.start, '06:30');
    for (const [bad, re] of [[{ cadence: 'EVERY DAY' }, /FREQ=/], [{ durationMinutes: 2 }, /5-480/], [{ flexibility: 'sometimes' }, /flexib/i], [{ preferredWindows: [{ days: ['someday'], start: '06:00', end: '07:00' }] }, /day/i], [{ goalPerWeek: 30 }, /1-14/], [{ name: '' }, /name/], [{}, /Nothing to change/]] as [Record<string, unknown>, RegExp][]) {
      const x = await h.app.gateway.invoke('routines_update', { routineId: id, ...bad }, USER);
      assert.equal(x.status, 'denied', JSON.stringify(bad));
      assert.match((x as { reason: string }).reason, re);
    }
  } finally { h.cleanup(); }
});

test('routines: deleting always asks, removes the routine and its history, and only removes future Hub events when told to', async () => {
  const { h } = await world();
  try {
    const id = await makeRoutine(h);
    const plan = await h.app.routines.planWeek(id, '2026-10-05');
    const slot = plan.options[0]!;
    const ev = await h.app.calendar.createEvent({ title: 'Morning run', startUtc: slot.start, endUtc: slot.end, timezone: TZ, allDay: false, key: 'rt-1' });
    h.app.routines.addInstance(id, slot.start, slot.end, ev.id);
    const r = await h.app.gateway.invoke('routines_delete', { routineId: id }, USER);
    assert.equal(r.status, 'pending_confirmation');
    assert.equal(h.app.gateway.listConfirmations('pending')[0]!.perm_class, 'CONFIRM_ALWAYS');
    assert.match((r as { description: string }).description, /stay; remove them yourself/);
    await approve(h, r);
    assert.equal(h.app.routines.get(id), null);
    assert.equal((h.app.db.prepare('SELECT COUNT(*) AS n FROM routine_instances WHERE routine_id = ?').get(id) as { n: number }).n, 0);
    assert.equal(h.backend.events.filter((e) => e.title === 'Morning run').length, 1, 'the booked time stays');

    const id2 = await makeRoutine(h, { name: 'Swim' });
    const p2 = await h.app.routines.planWeek(id2, '2026-10-05');
    const e2 = await h.app.calendar.createEvent({ title: 'Swim', startUtc: p2.options[0]!.start, endUtc: p2.options[0]!.end, timezone: TZ, allDay: false, key: 'rt-2' });
    h.app.routines.addInstance(id2, p2.options[0]!.start, p2.options[0]!.end, e2.id);
    h.backend.phoneAddEvent({ calendarId: h.backend.calendars[0]!.id, title: 'Swim (someone else)', startUtc: p2.options[0]!.start, endUtc: p2.options[0]!.end });
    const r2 = await h.app.gateway.invoke('routines_delete', { routineId: id2, removeFutureEvents: true }, USER);
    assert.match((r2 as { description: string }).description, /upcoming booked time/);
    const d = await approve(h, r2);
    assert.equal((d as unknown as { result: { result: { calendarEventsRemoved: number } } }).result.result.calendarEventsRemoved, 1);
    assert.deepEqual(h.backend.events.filter((e) => e.title.startsWith('Swim')).map((e) => e.title), ['Swim (someone else)'], 'only the Hub-made one is removed');
    const none = await h.app.gateway.invoke('routines_delete', { routineId: 'nope' }, USER);
    assert.equal(none.status, 'denied');
  } finally { h.cleanup(); }
});

// ---------- "when is my class?" ----------

const OTF = async (h: Hub) => {
  await makeRoutine(h, { name: 'Orange Theory - Weekdays', cadence: 'FREQ=WEEKLY;BYDAY=MO,TU,TH', durationMinutes: 60, goalPerWeek: 3, flexibility: 'fixed', preferredWindows: [{ days: ['monday', 'tuesday', 'thursday'], start: '18:30', end: '19:30' }] });
  await makeRoutine(h, { name: 'Orange Theory - Weekend', cadence: 'FREQ=WEEKLY;BYDAY=SA', durationMinutes: 60, goalPerWeek: 1, flexibility: 'fixed', preferredWindows: [{ days: ['saturday'], start: '08:00', end: '09:00' }] });
};

test('a class routine answers "when is it?" from its own schedule: plain repeat, coming dates and times, fixed or not, blocked or not', async () => {
  const { h } = await world();
  try {
    at(h, '2026-10-05T12:00:00Z'); // Monday 8 AM in New York
    await OTF(h);
    at(h, '2026-10-05T12:00:00Z');
    const rl = (await h.app.gateway.invoke('routines_list', {}, USER)) as { result: { name: string; fixed: boolean; repeats: string; upcoming: { date: string; weekday: string; time: string; blockedOnCalendar: boolean }[]; nextPlanned: string | null }[] };
    const wk = rl.result.find((r) => r.name === 'Orange Theory - Weekdays')!;
    const we = rl.result.find((r) => r.name === 'Orange Theory - Weekend')!;
    assert.equal(wk.fixed, true);
    assert.equal(wk.repeats, 'Every Monday, Tuesday and Thursday, 6:30 PM–7:30 PM (60 min)');
    assert.equal(we.repeats, 'Every Saturday, 8:00 AM–9:00 AM (60 min)');
    assert.deepEqual(wk.upcoming.slice(0, 4).map((u) => [u.date, u.weekday, u.time, u.blockedOnCalendar]), [['2026-10-05', 'Monday', '6:30 PM–7:30 PM', false], ['2026-10-06', 'Tuesday', '6:30 PM–7:30 PM', false], ['2026-10-08', 'Thursday', '6:30 PM–7:30 PM', false], ['2026-10-12', 'Monday', '6:30 PM–7:30 PM', false]]);
    assert.deepEqual(we.upcoming.slice(0, 2).map((u) => u.date), ['2026-10-10', '2026-10-17']);
    assert.equal(wk.nextPlanned, null, 'nothing is blocked on the calendar, and that is not the same as nothing happening');
    assert.match((h.app.registry.get('routines_list')!.description), /for a fixed routine those ARE the times it happens/);
    // a time blocked on the Hub calendar is shown as blocked
    const id = (h.app.db.prepare("SELECT id FROM routines WHERE name = 'Orange Theory - Weekdays'").get() as { id: string }).id;
    const e = await h.app.calendar.createEvent({ title: 'Orange Theory', startUtc: '2026-10-06T22:30:00.000Z', endUtc: '2026-10-06T23:30:00.000Z', timezone: TZ, allDay: false, key: 'otf1' });
    h.app.routines.addInstance(id, '2026-10-06T22:30:00.000Z', '2026-10-06T23:30:00.000Z', e.id);
    const after = (await h.app.gateway.invoke('routines_list', {}, USER)) as { result: { name: string; upcoming: { date: string; blockedOnCalendar: boolean }[] }[] };
    assert.deepEqual(after.result.find((r) => r.name === 'Orange Theory - Weekdays')!.upcoming.slice(0, 3).map((u) => [u.date, u.blockedOnCalendar]), [['2026-10-05', false], ['2026-10-06', true], ['2026-10-08', false]]);
    // pausing and being away leave days out
    h.app.routines.update(id, { pausedUntil: '2026-10-07' });
    const paused = h.app.routines.upcoming(h.app.routines.get(id)!, 14, 10);
    assert.deepEqual(paused.map((u) => u.date).slice(0, 2), ['2026-10-08', '2026-10-12']);
    h.app.routines.update(id, { pausedUntil: null });
    await approve(h, await h.app.gateway.invoke('away_state_set', { action: 'set', from: '2026-10-08', to: '2026-10-13' }, USER));
    assert.deepEqual(h.app.routines.upcoming(h.app.routines.get(id)!, 14, 10).map((u) => u.date).slice(0, 3), ['2026-10-05', '2026-10-06', '2026-10-15']);
    // a paused-off routine has nothing coming up
    h.app.routines.update(id, { active: false });
    assert.deepEqual(h.app.routines.upcoming(h.app.routines.get(id)!), []);
  } finally { h.cleanup(); }
});

test('asking "when is my Orange Theory class?" gives the model the schedule to answer from', async () => {
  const { h } = await world();
  try {
    at(h, '2026-10-05T12:00:00Z');
    await OTF(h);
    at(h, '2026-10-05T12:00:00Z');
    const { ScriptedModel } = await import('../src/core/model/scripted.ts');
    const { makeOrchestrator } = await import('../src/app.ts');
    const { text, toolUse } = await import('../src/core/model/index.ts');
    const model = new ScriptedModel([[toolUse('routines_list', {})], [text('Your classes are Monday, Tuesday and Thursday at 6:30 PM and Saturday at 8:00 AM.')]]);
    const r = await makeOrchestrator(h.app, model).orchestrator.handle('When is my Orange Theory class?');
    assert.equal(r.result!.trace[0]!.status, 'ok');
    const result = JSON.stringify(model.requests[1]!.messages);
    assert.match(result, /Every Monday, Tuesday and Thursday, 6:30 PM–7:30 PM/);
    assert.match(result, /2026-10-05/);
    assert.match(result, /\\"fixed\\":true/);
    assert.deepEqual(r.result!.violations, []);
  } finally { h.cleanup(); }
});
