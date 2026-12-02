import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMonth, occursOn, LAYERS, type AgendaItem } from '../src/services/agenda/month.ts';
import { parseCadence } from '../src/services/schedule/routines.ts';
import { syncAll } from '../src/services/sync.ts';
import { makeHub } from './helpers.ts';

type Hub = ReturnType<typeof makeHub>;
const TZ = 'America/New_York';
const APPROVER = { channel: 'cli' as const, name: 'owner' };
const utc = (local: string): string => new Date(Date.parse(`${local}:00-04:00`)).toISOString(); // October is EDT (-04:00)
const ALL = LAYERS.filter((l) => l !== 'workouts');

async function world() {
  const h = makeHub();
  const personal = h.backend.addCalendar('Personal');
  const work = h.backend.addCalendar('Work');
  await h.app.calendar.discover();
  h.app.calendar.setInclusion('Personal', { access: 'write' });
  await h.app.calendar.setupHub();
  await h.app.tasks.discoverLists();
  h.app.context.setActive({ namespace: 'profile', key: 'home_timezone', value: TZ, decidedBy: 'owner' });
  await syncAll(h.app);
  return { h, personal, work };
}
const items = (v: { days: Record<string, AgendaItem[]> }, date: string, kind?: string): AgendaItem[] => v.days[date]!.filter((i) => !kind || i.kind === kind);
const all = (v: { days: Record<string, AgendaItem[]> }, kind: string): AgendaItem[] => [...new Map(Object.values(v.days).flat().filter((i) => i.kind === kind).map((i) => [i.id, i])).values()];
const doIt = async (h: Hub, tool: string, args: unknown, agent = 'schedule') => { const r = await h.app.gateway.invoke(tool, args, { agent, origin: 'user' }); assert.equal(r.status, 'pending_confirmation', `${tool}: ${JSON.stringify(r)}`); const d = await h.app.gateway.decide((r as { confirmationId: string }).confirmationId, 'approve', APPROVER); assert.equal(d.status, 'approved'); return d; };

test('repeating patterns: daily, weekly on days, every other week, never before the start', () => {
  const day = (c: string, d: string, anchor: string) => occursOn(parseCadence(c), d, anchor);
  assert.equal(day('FREQ=DAILY', '2026-10-05', '2026-10-01'), true);
  assert.equal(day('FREQ=DAILY;INTERVAL=2', '2026-10-04', '2026-10-01'), false);
  assert.equal(day('FREQ=DAILY;INTERVAL=2', '2026-10-03', '2026-10-01'), true);
  assert.equal(day('FREQ=WEEKLY;BYDAY=MO,WE,SA', '2026-10-05', '2026-10-01'), true, 'a Monday');
  assert.equal(day('FREQ=WEEKLY;BYDAY=MO,WE,SA', '2026-10-06', '2026-10-01'), false, 'a Tuesday');
  assert.equal(day('FREQ=WEEKLY;BYDAY=MO', '2026-09-28', '2026-10-01'), false, 'before it started');
  assert.equal(day('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU', '2026-10-06', '2026-10-01'), true);
  assert.equal(day('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU', '2026-10-13', '2026-10-01'), false, 'the off week');
  assert.equal(day('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU', '2026-10-20', '2026-10-01'), true);
  assert.equal(day('FREQ=WEEKLY', '2026-10-08', '2026-10-01'), true, 'no days given: the weekday it started on');
  assert.equal(day('FREQ=WEEKLY', '2026-10-09', '2026-10-01'), false);
});

test('the month merges events (repeating ones too), tasks, routines, commitments, trips and away, each on the right day', async () => {
  const { h, personal, work } = await world();
  try {
    // a weekly repeating event (Apple already expands it into occurrences), a one-off, a multi-day all-day, a work event and a doctor visit
    for (const d of ['06', '13', '20', '27']) h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Choir', startUtc: utc(`2026-10-${d}T18:30`), endUtc: utc(`2026-10-${d}T20:30`), isRecurring: true });
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Dinner with Maya', startUtc: utc('2026-10-08T19:00'), endUtc: utc('2026-10-08T20:00'), location: 'Casa Lisboa' });
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Late show', startUtc: utc('2026-10-09T23:30'), endUtc: utc('2026-10-10T01:00') });
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Cabin weekend', startUtc: '2026-10-16T04:00:00.000Z', endUtc: '2026-10-19T04:00:00.000Z', allDay: true } as never);
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Dr. Patel checkup', startUtc: utc('2026-10-14T09:00'), endUtc: utc('2026-10-14T10:00') });
    h.backend.phoneAddEvent({ calendarId: work.id, title: 'Quarterly review', startUtc: utc('2026-10-07T10:00'), endUtc: utc('2026-10-07T11:00') });
    await h.app.tasks.create({ title: 'Renew registration', dueUtc: '2026-10-20T04:00:00.000Z', dueAllDay: true, timezone: TZ, deadlineType: 'hard', key: 't1' });
    await h.app.tasks.create({ title: 'Call plumber', dueUtc: utc('2026-10-01T17:00'), timezone: TZ, key: 't2' });
    const done = await h.app.tasks.create({ title: 'Book flights', dueUtc: utc('2026-10-12T12:00'), timezone: TZ, key: 't3' });
    await h.app.tasks.complete(done.id);
    await doIt(h, 'commitments_change', { action: 'create', name: 'Piano lesson', cadence: 'FREQ=WEEKLY;BYDAY=TH', durationMinutes: 45 });
    await doIt(h, 'away_state_set', { action: 'set', from: '2026-10-22', to: '2026-10-24', label: 'Family' });

    const v = await buildMonth(h.app, '2026-10', ALL as never);
    assert.deepEqual([v.from, v.to, v.today, v.timezone, v.stale], ['2026-10-01', '2026-10-31', '2026-10-02', TZ, false]);
    assert.equal(Object.keys(v.days).length, 31);
    // repeating events: every occurrence, flagged as repeating
    assert.deepEqual(all(v, 'event').filter((e) => e.title === 'Choir').map((e) => [e.date, e.time, e.recurring]), [['2026-10-06', '18:30', true], ['2026-10-13', '18:30', true], ['2026-10-20', '18:30', true], ['2026-10-27', '18:30', true]]);
    const dinner = items(v, '2026-10-08', 'event')[0]!;
    assert.deepEqual([dinner.title, dinner.time, dinner.endTime, dinner.detail, dinner.recurring, dinner.source], ['Dinner with Maya', '19:00', '20:00', 'Casa Lisboa', false, 'Personal']);
    // a late show belongs to the day it starts, in the owner's own time zone (23:30 local is already the next day in UTC)
    assert.equal(items(v, '2026-10-09', 'event')[0]!.title, 'Late show');
    assert.equal(items(v, '2026-10-10', 'event').length, 0);
    // a multi-day all-day event covers its days, end inclusive
    const cabin = all(v, 'event').find((e) => e.title === 'Cabin weekend')!;
    assert.deepEqual([cabin.date, cabin.endDate, cabin.allDay], ['2026-10-16', '2026-10-18', true]);
    for (const d of ['16', '17', '18']) assert.ok(items(v, `2026-10-${d}`).some((i) => i.title === 'Cabin weekend'), d);
    assert.equal(items(v, '2026-10-19').some((i) => i.title === 'Cabin weekend'), false);
    // the doctor visit shows with the privacy title; the excluded work calendar never shows
    assert.ok(items(v, '2026-10-14', 'event').some((e) => e.title === 'Appointment'), JSON.stringify(items(v, '2026-10-14')));
    assert.equal(JSON.stringify(v).includes('Patel'), false);
    assert.equal(JSON.stringify(v).includes('Quarterly review'), false);
    // tasks
    assert.deepEqual(items(v, '2026-10-20', 'task').map((t) => [t.title, t.status, t.detail]), [['Renew registration', 'open', 'Hard deadline']]);
    assert.equal(items(v, '2026-10-01', 'task')[0]!.status, 'overdue');
    assert.equal(items(v, '2026-10-12', 'task')[0]!.status, 'done');
    // standing commitments on every Thursday, marked as a pattern
    assert.deepEqual(all(v, 'commitment').map((c) => c.date), ['2026-10-01', '2026-10-08', '2026-10-15', '2026-10-22', '2026-10-29']);
    assert.ok(all(v, 'commitment').every((c) => c.recurring && c.projected));
    // away
    const away = all(v, 'away')[0]!;
    assert.deepEqual([away.title, away.date, away.endDate], ['Away: Family', '2026-10-22', '2026-10-24']);
    // sorted: spans first, then all-day, then by time
    const day = items(v, '2026-10-17');
    assert.equal(day[0]!.title, 'Cabin weekend');
    // layers can be switched off
    const only = await buildMonth(h.app, '2026-10', ['tasks']);
    assert.deepEqual(Object.keys(only.counts), ['task']);
    assert.equal(only.days['2026-10-06']!.length, 0);
    const none = await buildMonth(h.app, '2026-10', []);
    assert.deepEqual(none.counts, {});
    await assert.rejects(() => buildMonth(h.app, '2026-13', ALL as never), /month must look like/);
    await assert.rejects(() => buildMonth(h.app, 'October', ALL as never), /month must look like/);
  } finally { h.cleanup(); }
});

test('routines: what is booked shows once, what the pattern projects shows only for coming days, and pauses and away periods are respected', async () => {
  const { h } = await world();
  try {
    await doIt(h, 'routines_create', { name: 'Morning run', cadence: 'FREQ=WEEKLY;BYDAY=MO,WE,SA', durationMinutes: 45, goalPerWeek: 3, preferredWindows: [{ days: ['monday', 'wednesday', 'saturday'], start: '06:30', end: '09:00' }] });
    const rid = (h.app.db.prepare('SELECT id FROM routines').get() as { id: string }).id;
    // a booked time (a Hub calendar event linked to the routine)
    const ev = await h.app.calendar.createEvent({ title: 'Morning run', startUtc: utc('2026-10-07T07:00'), endUtc: utc('2026-10-07T07:45'), timezone: TZ, allDay: false, key: 'rt1' });
    h.app.routines.addInstance(rid, utc('2026-10-07T07:00'), utc('2026-10-07T07:45'), ev.id);
    // one done in the past
    const pastId = h.app.routines.addInstance(rid, utc('2026-10-01T07:00'), utc('2026-10-01T07:45'), null);
    h.app.db.prepare("UPDATE routine_instances SET outcome = 'done' WHERE id = ?").run(pastId);
    await syncAll(h.app);
    const v = await buildMonth(h.app, '2026-10', ALL as never);
    const run = all(v, 'routine');
    assert.deepEqual(items(v, '2026-10-07').filter((i) => i.title === 'Morning run').map((i) => [i.kind, i.status, i.projected ?? false]), [['routine', 'planned', false]], 'booked: once, as a routine, not also as a plain event');
    assert.equal(items(v, '2026-10-07', 'event').some((e) => e.title === 'Morning run'), false);
    assert.equal(items(v, '2026-10-01', 'routine')[0]!.status, 'done');
    assert.equal(items(v, '2026-10-02', 'routine').length, 0, 'a Friday: not part of the pattern');
    const projected = run.filter((r) => r.projected).map((r) => r.date);
    assert.deepEqual(projected.slice(0, 4), ['2026-10-03', '2026-10-05', '2026-10-10', '2026-10-12'], 'only from today on, on the pattern days, and not on the booked 7th');
    assert.ok(!projected.includes('2026-10-07'));
    const p = run.find((r) => r.projected)!;
    assert.deepEqual([p.time, p.endTime, p.recurring, p.allDay], ['06:30', '09:00', true, false]);
    assert.match(p.detail!, /Not booked yet · 45 min/);
    // pausing hides projections up to the date
    h.app.routines.update(rid, { pausedUntil: '2026-10-15' });
    const paused = await buildMonth(h.app, '2026-10', ['routines']);
    assert.equal(all(paused, 'routine').filter((r) => r.projected).some((r) => r.date <= '2026-10-15'), false);
    assert.ok(all(paused, 'routine').some((r) => r.projected && r.date > '2026-10-15'));
    // an away period hides them too
    h.app.routines.update(rid, { pausedUntil: null });
    await doIt(h, 'away_state_set', { action: 'set', from: '2026-10-19', to: '2026-10-25' });
    const away = await buildMonth(h.app, '2026-10', ['routines']);
    assert.equal(all(away, 'routine').filter((r) => r.projected).some((r) => r.date >= '2026-10-19' && r.date <= '2026-10-25'), false);
    // later in the month, the days that have already gone show only what really happened, never a projection
    h.clock.advanceHours(24 * 12);
    const later = await buildMonth(h.app, '2026-10', ['routines']);
    assert.equal(later.today, '2026-10-14');
    assert.deepEqual(all(later, 'routine').filter((r) => r.projected && r.date < '2026-10-14'), [], 'past days are not speculated about');
    assert.ok(all(later, 'routine').some((r) => r.projected && r.date >= '2026-10-14'));
    assert.ok(all(later, 'routine').some((r) => r.date === '2026-10-07' && r.status === 'planned'), 'what was booked in the past is still shown');
    // switched off routines vanish
    h.app.routines.update(rid, { active: false });
    assert.equal(all(await buildMonth(h.app, '2026-10', ['routines']), 'routine').filter((r) => r.projected).length, 0);
  } finally { h.cleanup(); }
});

test('trips appear once: the trip as a bar, each part with its local time, and the calendar copies the Hub made are not shown twice', async () => {
  const { h } = await world();
  try {
    await doIt(h, 'travel_trip_create', { name: 'Lisbon', status: 'booked', startDate: '2026-10-20', endDate: '2026-10-27', destination: 'Lisbon, Portugal', international: true }, 'travel');
    const tripId = h.app.travel.listTrips()[0]!.id;
    await doIt(h, 'travel_segment_add', { tripId, kind: 'flight', title: 'TP 208', start: '2026-10-20T21:30', end: '2026-10-21T09:40', from: 'JFK', to: 'LIS', status: 'booked' }, 'travel');
    await doIt(h, 'travel_segment_add', { tripId, kind: 'lodging', title: 'Hotel Avenida', start: '2026-10-21T15:00', end: '2026-10-26T11:00', to: 'Lisbon', status: 'booked' }, 'travel');
    const before = await buildMonth(h.app, '2026-10', ALL as never);
    assert.equal(all(before, 'trip').length, 1);
    const bar = all(before, 'trip')[0]!;
    assert.deepEqual([bar.title, bar.date, bar.endDate, bar.link], ['Lisbon', '2026-10-20', '2026-10-27', `#/trips/${tripId}`]);
    const flight = items(before, '2026-10-20', 'travel')[0]!;
    assert.deepEqual([flight.title, flight.time, flight.detail], ['Flight: TP 208', '21:30', 'JFK → LIS · Lisbon · lands 2026-10-21 9:40 AM local']);
    assert.deepEqual(items(before, '2026-10-21', 'travel').map((x) => [x.title, x.time]), [['Check in: Hotel Avenida', '15:00']]);
    assert.deepEqual(items(before, '2026-10-26', 'travel').map((x) => [x.title, x.time]), [['Check out: Hotel Avenida', '11:00']]);
    assert.equal(all(before, 'away').length, 0, 'the trip\'s own away period is the trip bar, not a second item');
    // put it on the calendar: the Hub-made events must not double up
    await doIt(h, 'travel_calendar_sync', { tripId }, 'travel');
    await syncAll(h.app);
    const after = await buildMonth(h.app, '2026-10', ALL as never);
    assert.equal(h.backend.events.filter((e) => e.title.startsWith('Trip:') || e.title.startsWith('Flight:') || e.title.startsWith('Check in:')).length, 3);
    assert.equal(all(after, 'event').filter((e) => /^(Trip:|Flight:|Check in:)/.test(e.title)).length, 0, 'not repeated as plain events');
    assert.equal(all(after, 'trip').length, 1);
    assert.equal(all(after, 'travel').length, all(before, 'travel').length);
    // with the trips layer off the Hub's own copies are shown as ordinary events instead
    const plain = await buildMonth(h.app, '2026-10', ['events']);
    assert.ok(all(plain, 'event').some((e) => e.title === 'Trip: Lisbon'));
    // a cancelled trip leaves the calendar
    await doIt(h, 'travel_trip_cancel', { tripId }, 'travel');
    assert.equal(all(await buildMonth(h.app, '2026-10', ALL as never), 'trip').length, 0);
  } finally { h.cleanup(); }
});

test('workouts from Health are off unless asked for, and a month that crosses a clock change keeps every day in place', async () => {
  const { h, personal } = await world();
  try {
    h.app.health.importer.importJson(JSON.stringify({ format: 'hub-health', workouts: [{ activity: 'Running', start: '2026-10-06T06:30:00-04:00', end: '2026-10-06T07:10:00-04:00', distance_m: 5000 }] }), 'w.json');
    assert.equal(all(await buildMonth(h.app, '2026-10', ALL as never), 'workout').length, 0, 'not shown by default');
    const w = all(await buildMonth(h.app, '2026-10', ['workouts']), 'workout');
    assert.deepEqual(w.map((x) => [x.date, x.time, x.title, x.detail, x.source]), [['2026-10-06', '06:30', 'Running', '40 min', 'Health']]);
    // November: the clocks go back on Sunday the 1st. An evening event on the 1st and one on the 2nd stay on their own days.
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Sunday supper', startUtc: '2026-11-01T22:00:00.000Z', endUtc: '2026-11-01T23:00:00.000Z' }); // 17:00 EST
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Monday late', startUtc: '2026-11-03T04:30:00.000Z', endUtc: '2026-11-03T05:30:00.000Z' }); // 23:30 EST on the 2nd
    const nov = await buildMonth(h.app, '2026-11', ['events']);
    assert.equal(Object.keys(nov.days).length, 30);
    assert.deepEqual(items(nov, '2026-11-01', 'event').map((e) => [e.title, e.time]), [['Sunday supper', '17:00']]);
    assert.deepEqual(items(nov, '2026-11-02', 'event').map((e) => [e.title, e.time]), [['Monday late', '23:30']]);
    const feb = await buildMonth(h.app, '2028-02', []);
    assert.equal(Object.keys(feb.days).length, 29, 'a leap year');
  } finally { h.cleanup(); }
});

test('if the calendar cannot be reached the month still shows what was last known, and says so', async () => {
  const { h, personal } = await world();
  try {
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Known event', startUtc: utc('2026-10-09T10:00'), endUtc: utc('2026-10-09T11:00') });
    await buildMonth(h.app, '2026-10', ['events']);
    h.backend.unreachable = true;
    const v = await buildMonth(h.app, '2026-10', ['events']);
    assert.equal(v.stale, true);
    assert.match(v.note ?? '', /could not be reached/);
    assert.ok(items(v, '2026-10-09', 'event').some((e) => e.title === 'Known event'));
  } finally { h.cleanup(); }
});

test('a fixed-time routine (a booked class) shows as scheduled, not as an unbooked pattern', async () => {
  const { h } = await world();
  try {
    await doIt(h, 'routines_create', { name: 'Orange Theory', cadence: 'FREQ=WEEKLY;BYDAY=MO,TU,TH', durationMinutes: 60, goalPerWeek: 3, flexibility: 'fixed', preferredWindows: [{ days: ['monday', 'tuesday', 'thursday'], start: '18:30', end: '19:30' }] });
    await doIt(h, 'routines_create', { name: 'Stretching', cadence: 'FREQ=WEEKLY;BYDAY=WE', durationMinutes: 20, goalPerWeek: 1 });
    const v = await buildMonth(h.app, '2026-10', ['routines']);
    const otf = items(v, '2026-10-05', 'routine')[0]!;
    assert.deepEqual([otf.title, otf.time, otf.endTime, otf.status, otf.projected, otf.recurring], ['Orange Theory', '18:30', '19:30', 'scheduled', false, true]);
    assert.match(otf.detail!, /Fixed time · 60 min/);
    const stretch = items(v, '2026-10-07', 'routine')[0]!;
    assert.deepEqual([stretch.status, stretch.projected], ['projected', true], 'a flexible routine is still shown as not booked yet');
  } finally { h.cleanup(); }
});
