import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { boot } from '../src/app.ts';
import { eventRowId } from '../src/services/calendar/service.ts';
import { syncAll } from '../src/services/sync.ts';
import { makeHub, USER } from './helpers.ts';

const APPROVER = { channel: 'cli' as const, name: 'owner' };
const WORK = 'CANARY-WORK-MERGER-CONFIDENTIAL';
const WIN = { from: '2026-10-01T00:00', to: '2026-11-01T00:00' };

async function calHub() {
  const h = makeHub();
  const personal = h.backend.addCalendar('Personal');
  const work = h.backend.addCalendar('Work', 'Exchange');
  const choir = h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Choir rehearsal', startUtc: '2026-10-09T22:30:00.000Z', endUtc: '2026-10-10T00:30:00.000Z' });
  h.backend.phoneAddEvent({ calendarId: work.id, title: WORK, startUtc: '2026-10-09T22:00:00.000Z', endUtc: '2026-10-10T01:00:00.000Z' });
  await h.app.calendar.discover();
  h.app.calendar.setInclusion('Personal', { access: 'write' });
  await h.app.calendar.setupHub();
  await h.app.tasks.discoverLists();
  await syncAll(h.app);
  return { h, personal, work, choir };
}
async function approve(h: Awaited<ReturnType<typeof calHub>>['h'], r: unknown) {
  const id = (r as { confirmationId: string }).confirmationId;
  assert.ok(id, `expected a pending confirmation, got ${JSON.stringify(r)}`);
  return h.app.gateway.decide(id, 'approve', APPROVER);
}
const pendingClass = (h: Awaited<ReturnType<typeof calHub>>['h'], id: string) =>
  (h.app.db.prepare('SELECT perm_class FROM pending_confirmations WHERE id = ?').get(id) as { perm_class: string }).perm_class;

test('new calendars start excluded; the Hub calendar and lists are created and marked', async () => {
  const h = makeHub();
  try {
    h.backend.addCalendar('Personal');
    await h.app.calendar.discover();
    assert.equal(h.app.calendar.allCalendars()[0]!.access, 'none');
    assert.equal(h.app.calendar.visibleCalendars().length, 0);
    const r = await h.app.calendar.setupHub();
    assert.equal(r.calendar.is_hub_calendar, 1);
    assert.equal(r.calendar.access, 'write');
    assert.deepEqual(h.app.tasks.includedLists().map((l) => l.name).sort(), ['Hub – Inbox', 'Hub – Scheduled']);
    await h.app.calendar.setupHub(); // repeat: no duplicates
    assert.equal(h.backend.calendars.filter((c) => c.title === 'Hub').length, 1);
    assert.equal(h.backend.lists.length, 2);
  } finally { h.cleanup(); }
});

test('excluded calendars are invisible to every tool, the index, and the database', async () => {
  const { h, work } = await calHub();
  try {
    const out: string[] = [];
    for (const [name, args] of [['calendar_list_calendars', {}], ['calendar_get_events', WIN], ['calendar_free_busy', WIN], ['tasks_list', {}]] as const) {
      out.push(JSON.stringify(await h.app.gateway.invoke(name, args, USER)));
    }
    assert.equal(out.join('').includes(WORK), false);
    assert.equal(out.join('').includes('Work'), false, 'even the name of an excluded calendar is hidden');
    assert.ok(h.backend.listEventsRequests.length > 0);
    for (const req of h.backend.listEventsRequests) assert.equal(req.includes(work.id), false, 'Apple was never asked for the excluded calendar');
    const all = JSON.stringify(['events_index', 'tasks', 'audit_log', 'pending_confirmations', 'drafts'].map((t) => h.app.db.prepare(`SELECT * FROM ${t}`).all()));
    assert.equal(all.includes(WORK), false);
    // Even if someone guesses an id, it cannot be edited or deleted.
    const guessed = eventRowId(h.backend.events.find((e) => e.title === WORK)!.id, '2026-10-09T22:00:00.000Z');
    for (const tool of ['calendar_update_event', 'calendar_delete_event']) {
      const r = await h.app.gateway.invoke(tool, { eventId: guessed, title: 'x' }, USER);
      assert.equal(r.status, 'denied');
    }
    // Excluding a calendar later makes the Hub forget what it held.
    h.app.calendar.setInclusion('Personal', { access: 'none' });
    assert.equal(h.app.calendar.getEvents('2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z').length, 0);
    assert.equal((h.app.db.prepare("SELECT COUNT(*) AS n FROM events_index e JOIN calendars c ON c.id=e.calendar_id WHERE c.name='Personal'").get() as { n: number }).n, 0);
  } finally { h.cleanup(); }
});

test('creating an event: asks first, warns about overlaps, lands on the Hub calendar, undoable record', async () => {
  const { h } = await calHub();
  try {
    const args = { title: 'Dinner with Maya', start: '2026-10-09T19:00', end: '2026-10-09T21:00' };
    const p = await h.app.gateway.invoke('calendar_create_event', args, USER);
    assert.equal(p.status, 'pending_confirmation');
    assert.match((p as { description: string }).description, /overlaps "Choir rehearsal"/);
    assert.equal(h.backend.events.filter((e) => e.title === 'Dinner with Maya').length, 0, 'nothing written before approval');
    const d = await approve(h, p);
    assert.equal(d.status, 'approved');
    const created = h.backend.events.filter((e) => e.title === 'Dinner with Maya');
    assert.equal(created.length, 1);
    assert.equal(created[0]!.calendarId, h.app.calendar.hubCalendar().apple_calendar_id);
    assert.equal(created[0]!.startUtc, '2026-10-09T23:00:00.000Z');
    assert.match(created[0]!.url ?? '', /^hub:\/\/op\//);
    const last = h.app.audit.recent(1)[0]!;
    assert.equal(last.result, 'success');
    assert.match(String(last.target), /\[/);
  } finally { h.cleanup(); }
});

test('creation rejects attendees, other calendars, and bad times', async () => {
  const { h } = await calHub();
  try {
    for (const extra of [{ attendees: ['a@b.c'] }, { calendar: 'Personal' }, { calendarId: 'x' }, { bogus: 1 }]) {
      const r = await h.app.gateway.invoke('calendar_create_event', { title: 't', start: '2026-10-09T19:00', end: '2026-10-09T20:00', ...extra }, USER);
      assert.equal(r.status, 'denied');
    }
    assert.equal((await h.app.gateway.invoke('calendar_create_event', { title: 't', start: '2026-10-09T20:00', end: '2026-10-09T19:00' }, USER)).status, 'denied');
    assert.equal((await h.app.gateway.invoke('calendar_create_event', { title: '', start: '2026-10-09T19:00', end: '2026-10-09T20:00' }, USER)).status, 'denied');
    assert.equal(h.sink.ran.length + h.backend.events.filter((e) => e.url).length, 0);
  } finally { h.cleanup(); }
});

test('attendees can only be listed as text; no one is invited', async () => {
  const { h } = await calHub();
  try {
    const p = await h.app.gateway.invoke('calendar_create_event_with_attendees_listed', { title: 'Lunch', start: '2026-10-10T12:00', end: '2026-10-10T13:00', attendeesText: ['Priya'] }, USER);
    assert.match((p as { description: string }).description, /No one is invited or notified/);
    await approve(h, p);
    const e = h.backend.events.find((x) => x.title === 'Lunch')!;
    assert.equal(e.hasAttendees, false);
  } finally { h.cleanup(); }
});

test('a standing permission covers plain Hub events only', async () => {
  const { h } = await calHub();
  try {
    const g = await h.app.gateway.invoke('permissions_grant', { description: 'hub events', agent: 'schedule', tool: 'calendar_create_event', scope: [{ field: 'calendar', op: 'eq', value: 'Hub' }, { field: 'hasAttendees', op: 'absent' }] }, USER);
    assert.equal((await approve(h, g)).status, 'approved');
    const ok = await h.app.gateway.invoke('calendar_create_event', { title: 'Taxes', start: '2026-10-10T14:00', end: '2026-10-10T15:00' }, USER);
    assert.equal(ok.status, 'ok');
    const bad = await h.app.gateway.invoke('permissions_grant', { description: 'x', agent: 'schedule', tool: 'calendar_create_event_with_attendees_listed', scope: [{ field: 'calendar', op: 'eq', value: 'Hub' }] }, USER);
    const d = await approve(h, bad);
    assert.equal((d as { result: { status: string } }).result.status, 'error', 'attendee-listing tool can never be promoted');
    const del = await h.app.gateway.invoke('permissions_grant', { description: 'x', agent: 'schedule', tool: 'calendar_delete_event', scope: [{ field: 'x', op: 'eq', value: 1 }] }, USER);
    assert.equal(((await approve(h, del)) as { result: { status: string } }).result.status, 'error');
  } finally { h.cleanup(); }
});

test('editing: Hub-made event asks once; anything not made by the Hub always asks and cannot be promoted', async () => {
  const { h, choir } = await calHub();
  try {
    const mk = await approve(h, await h.app.gateway.invoke('calendar_create_event', { title: 'Block', start: '2026-10-12T10:00', end: '2026-10-12T11:00' }, USER));
    assert.equal(mk.status, 'approved');
    await syncAll(h.app);
    const hubEv = h.backend.events.find((e) => e.title === 'Block')!;
    const hubId = eventRowId(hubEv.id, hubEv.startUtc);
    const a = await h.app.gateway.invoke('calendar_update_event', { eventId: hubId, start: '2026-10-12T13:00' }, USER);
    assert.equal(pendingClass(h, (a as { confirmationId: string }).confirmationId), 'CONFIRM');
    const choirId = eventRowId(choir.id, choir.startUtc);
    const b = await h.app.gateway.invoke('calendar_update_event', { eventId: choirId, title: 'Choir (moved)' }, USER);
    assert.equal(pendingClass(h, (b as { confirmationId: string }).confirmationId), 'CONFIRM_ALWAYS');
    assert.equal(h.backend.events.find((e) => e.id === choir.id)!.title, 'Choir rehearsal', 'nothing changed before approval');
    await approve(h, b);
    assert.equal(h.backend.events.find((e) => e.id === choir.id)!.title, 'Choir (moved)');
    // moving only the start keeps the same length
    await approve(h, a);
    const moved = h.backend.events.find((e) => e.title === 'Block')!;
    assert.equal(Date.parse(moved.endUtc) - Date.parse(moved.startUtc), 3600_000);
  } finally { h.cleanup(); }
});

test('read-only calendars cannot be edited at all', async () => {
  const { h } = await calHub();
  try {
    const fam = h.backend.addCalendar('Family');
    const ev = h.backend.phoneAddEvent({ calendarId: fam.id, title: 'Soccer', startUtc: '2026-10-11T14:00:00.000Z', endUtc: '2026-10-11T15:00:00.000Z' });
    await h.app.calendar.discover();
    h.app.calendar.setInclusion('Family', { access: 'read' });
    await syncAll(h.app);
    const r = await h.app.gateway.invoke('calendar_update_event', { eventId: eventRowId(ev.id, ev.startUtc), title: 'x' }, USER);
    assert.equal(r.status, 'denied');
    assert.match((r as { reason: string }).reason, /read-only/);
  } finally { h.cleanup(); }
});

test('repeating events: this-vs-all-future must be stated; series changes and deletes always ask', async () => {
  const { h, personal } = await calHub();
  try {
    const ev = h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Weekly class', startUtc: '2026-10-13T22:00:00.000Z', endUtc: '2026-10-13T23:00:00.000Z', isRecurring: true, recurrenceSummary: 'weekly' });
    await syncAll(h.app);
    const id = eventRowId(ev.id, ev.startUtc);
    const none = await h.app.gateway.invoke('calendar_update_event', { eventId: id, title: 'x' }, USER);
    assert.equal(none.status, 'denied');
    assert.match((none as { reason: string }).reason, /repeating series/);
    assert.equal((await h.app.gateway.invoke('calendar_update_event', { eventId: id, title: 'x', span: 'future' }, USER)).status, 'denied');
    const one = await h.app.gateway.invoke('calendar_update_event', { eventId: id, title: 'x', span: 'this' }, USER);
    assert.equal(pendingClass(h, (one as { confirmationId: string }).confirmationId), 'CONFIRM_ALWAYS');
    assert.match((one as { description: string }).description, /Only this one occurrence/);
    assert.equal((await h.app.gateway.invoke('calendar_update_series', { eventId: id, title: 'x' }, USER)).status, 'denied');
    const all = await h.app.gateway.invoke('calendar_update_series', { eventId: id, title: 'x', span: 'future' }, USER);
    assert.match((all as { description: string }).description, /ALL FUTURE/);
    assert.equal((await h.app.gateway.invoke('calendar_delete_event', { eventId: id }, USER)).status, 'denied');
    assert.equal((await h.app.gateway.invoke('calendar_delete_event', { eventId: id, span: 'this' }, USER)).status, 'pending_confirmation');
  } finally { h.cleanup(); }
});

test('events with other attendees: always ask, with a plain warning', async () => {
  const { h, personal } = await calHub();
  try {
    const ev = h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Priya 1:1', startUtc: '2026-10-14T19:00:00.000Z', endUtc: '2026-10-14T20:00:00.000Z', hasAttendees: true, attendeesCount: 1 });
    await syncAll(h.app);
    const r = await h.app.gateway.invoke('calendar_update_event', { eventId: eventRowId(ev.id, ev.startUtc), start: '2026-10-15T19:00' }, USER);
    assert.equal(pendingClass(h, (r as { confirmationId: string }).confirmationId), 'CONFIRM_ALWAYS');
    assert.match((r as { description: string }).description, /other attendees/);
  } finally { h.cleanup(); }
});

test('delete: asks, removes it, keeps a 30-day record, audit shows it', async () => {
  const { h, choir } = await calHub();
  try {
    const id = eventRowId(choir.id, choir.startUtc);
    const p = await h.app.gateway.invoke('calendar_delete_event', { eventId: id }, USER);
    assert.equal(pendingClass(h, (p as { confirmationId: string }).confirmationId), 'CONFIRM_ALWAYS');
    assert.ok(h.backend.events.some((e) => e.id === choir.id));
    await approve(h, p);
    assert.equal(h.backend.events.some((e) => e.id === choir.id), false);
    const snap = h.app.db.prepare("SELECT * FROM deleted_snapshots WHERE kind='event'").get() as { expires_at: string; payload: string };
    assert.match(snap.payload, /Choir rehearsal/);
    assert.equal(Date.parse(snap.expires_at) - h.clock.now().getTime(), 30 * 86400_000);
    h.clock.advanceHours(24 * 31);
    assert.equal(h.app.calendar.pruneSnapshots(), 1);
  } finally { h.cleanup(); }
});

test('a proposal is invalidated if the event changed on the phone meanwhile', async () => {
  const { h, choir } = await calHub();
  try {
    const id = eventRowId(choir.id, choir.startUtc);
    const p = await h.app.gateway.invoke('calendar_update_event', { eventId: id, title: 'Renamed by me' }, USER);
    h.backend.events.find((e) => e.id === choir.id)!.startUtc = '2026-10-09T21:00:00.000Z'; // moved on the phone
    const d = await approve(h, p);
    assert.equal(d.status, 'invalidated');
    assert.equal(h.backend.events.find((e) => e.id === choir.id)!.title, 'Choir rehearsal');
  } finally { h.cleanup(); }
});

test('a create proposal is invalidated if a new clash appears before approval', async () => {
  const { h, personal } = await calHub();
  try {
    const p = await h.app.gateway.invoke('calendar_create_event', { title: 'Run', start: '2026-10-16T07:00', end: '2026-10-16T08:00' }, USER);
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Surprise meeting', startUtc: '2026-10-16T11:30:00.000Z', endUtc: '2026-10-16T12:30:00.000Z' });
    assert.equal((await approve(h, p)).status, 'invalidated');
  } finally { h.cleanup(); }
});

test('calendar unreachable: no proposals that depend on it; reads say what is stale', async () => {
  const { h } = await calHub();
  try {
    h.backend.unreachable = true;
    const p = await h.app.gateway.invoke('calendar_create_event', { title: 'X', start: '2026-10-16T07:00', end: '2026-10-16T08:00' }, USER);
    assert.equal(p.status, 'denied');
    assert.match((p as { reason: string }).reason, /Could not check/);
    const g = (await h.app.gateway.invoke('calendar_get_events', WIN, USER)) as { result: { stale: boolean; problem: string; events: unknown[] } };
    assert.equal(g.result.stale, true);
    assert.match(g.result.problem, /unreachable/);
    assert.ok(g.result.events.length > 0, 'last-known events are still shown, clearly marked stale');
    assert.equal(((await h.app.gateway.invoke('hub_status', {}, USER)) as { result: { connections: { eventsLastSyncOk: string }[] } }).result.connections[0]!.eventsLastSyncOk !== null, true);
  } finally { h.cleanup(); }
});

test('busy-only and protected calendars never store real titles; tools show only the display title', async () => {
  const h = makeHub();
  try {
    const clinic = h.backend.addCalendar('Clinic');
    const priv = h.backend.addCalendar('Private');
    h.backend.phoneAddEvent({ calendarId: clinic.id, title: 'CANARY-DR-PATEL-CARDIOLOGY', location: 'CANARY-CLINIC-ADDR', startUtc: '2026-10-14T18:00:00.000Z', endUtc: '2026-10-14T19:00:00.000Z' });
    h.backend.phoneAddEvent({ calendarId: priv.id, title: 'CANARY-SECRET-PLAN', startUtc: '2026-10-15T18:00:00.000Z', endUtc: '2026-10-15T19:00:00.000Z' });
    await h.app.calendar.discover();
    h.app.calendar.setInclusion('Clinic', { access: 'read', sensitivity: 'protected-health', displayTitle: 'Appointment' });
    h.app.calendar.setInclusion('Private', { access: 'read', busyOnly: true });
    await h.app.calendar.setupHub();
    await syncAll(h.app);
    const g = JSON.stringify(await h.app.gateway.invoke('calendar_get_events', WIN, USER));
    assert.match(g, /Appointment/);
    assert.match(g, /Busy/);
    assert.equal(/CANARY/.test(g), false);
    assert.equal(/CANARY/.test(JSON.stringify(h.app.db.prepare('SELECT * FROM events_index').all())), false);
    const fb = (await h.app.gateway.invoke('calendar_free_busy', WIN, USER)) as { result: { busy: unknown[] } };
    assert.equal(fb.result.busy.length, 2, 'still counted as busy');
  } finally { h.cleanup(); }
});

test('free/busy merges overlapping events', async () => {
  const { h, personal } = await calHub();
  try {
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'A', startUtc: '2026-10-20T14:00:00.000Z', endUtc: '2026-10-20T15:00:00.000Z' });
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'B', startUtc: '2026-10-20T14:30:00.000Z', endUtc: '2026-10-20T16:00:00.000Z' });
    const r = (await h.app.gateway.invoke('calendar_free_busy', { from: '2026-10-20T00:00', to: '2026-10-21T00:00' }, USER)) as { result: { busy: { start: string; end: string }[] } };
    assert.deepEqual(r.result.busy, [{ start: '2026-10-20T14:00:00.000Z', end: '2026-10-20T16:00:00.000Z' }]);
  } finally { h.cleanup(); }
});

test('events deleted on the phone disappear from the index on the next sync', async () => {
  const { h, choir } = await calHub();
  try {
    h.backend.events = h.backend.events.filter((e) => e.id !== choir.id);
    await syncAll(h.app);
    assert.equal(h.app.calendar.eventById(eventRowId(choir.id, choir.startUtc)), null);
  } finally { h.cleanup(); }
});

test('restart and repeated sync never duplicate events, tasks, or lists', async () => {
  const { h } = await calHub();
  try {
    await approve(h, await h.app.gateway.invoke('tasks_create', { title: 'Call plumber', due: '2026-10-10T17:00' }, USER));
    await syncAll(h.app);
    await syncAll(h.app);
    const counts = () => ({
      events: (h.app.db.prepare('SELECT COUNT(*) AS n FROM events_index').get() as { n: number }).n,
      tasks: (h.app.db.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n,
      cals: (h.app.db.prepare('SELECT COUNT(*) AS n FROM calendars').get() as { n: number }).n,
    });
    const before = counts();
    const dir = h.app.config.dataDir;
    const cfg = h.app.config;
    h.app.close();
    const app2 = boot(cfg, { secrets: h.secrets, clock: h.clock, backend: h.backend, adapters: [h.push, h.mac], mailAdapters: [h.gmail, h.yahoo] });
    try {
      await syncAll(app2);
      await app2.calendar.setupHub();
      const c2 = {
        events: (app2.db.prepare('SELECT COUNT(*) AS n FROM events_index').get() as { n: number }).n,
        tasks: (app2.db.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n,
        cals: (app2.db.prepare('SELECT COUNT(*) AS n FROM calendars').get() as { n: number }).n,
      };
      assert.deepEqual(c2, before);
      assert.equal(h.backend.reminders.filter((r) => r.title === 'Call plumber').length, 1);
      assert.equal(h.backend.calendars.filter((c) => c.title === 'Hub').length, 1);
    } finally { app2.close(); }
    assert.ok(fs.existsSync(path.join(dir, 'hub.db')));
    // Reopen so cleanup() has a handle to close.
    (h as { app: unknown }).app = boot(cfg, { secrets: h.secrets, clock: h.clock, backend: h.backend, adapters: [h.push, h.mac], mailAdapters: [h.gmail, h.yahoo] });
  } finally { h.cleanup(); }
});

test('retrying a create with the same idempotency key makes one event and one task', async () => {
  const { h } = await calHub();
  try {
    for (let i = 0; i < 2; i++) {
      await approve(h, await h.app.gateway.invoke('calendar_create_event', { title: 'Once', start: '2026-10-17T10:00', end: '2026-10-17T11:00', idempotencyKey: 'k-evt' }, USER));
      await approve(h, await h.app.gateway.invoke('tasks_create', { title: 'Once task', idempotencyKey: 'k-task' }, USER));
    }
    assert.equal(h.backend.events.filter((e) => e.title === 'Once').length, 1);
    assert.equal(h.backend.reminders.filter((r) => r.title === 'Once task').length, 1);
    assert.equal((h.app.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE title='Once task'").get() as { n: number }).n, 1);
  } finally { h.cleanup(); }
});

test('tasks: created in the Hub Inbox list; completing on the phone syncs back; phone-made and phone-deleted reminders are tracked', async () => {
  const { h } = await calHub();
  try {
    const inbox = h.backend.lists.find((l) => l.title === 'Hub – Inbox')!;
    const d = await approve(h, await h.app.gateway.invoke('tasks_create', { title: 'Renew registration', due: '2026-10-20T09:00', deadlineType: 'hard' }, USER));
    assert.equal(d.status, 'approved');
    const rem = h.backend.reminders.find((r) => r.title === 'Renew registration')!;
    assert.equal(rem.listId, inbox.id);
    assert.equal(rem.dueUtc, '2026-10-20T13:00:00.000Z');
    const task = h.app.db.prepare("SELECT * FROM tasks WHERE title='Renew registration'").get() as { id: string; deadline_type: string; status: string };
    assert.equal(task.deadline_type, 'hard');
    h.backend.phoneCompleteReminder(rem.id);
    const rep = await syncAll(h.app);
    assert.equal((rep.tasks as { completedOnPhone: number }).completedOnPhone, 1);
    assert.equal((h.app.db.prepare('SELECT status FROM tasks WHERE id = ?').get(task.id) as { status: string }).status, 'done');
    // made on the phone, in a Hub list
    h.backend.phoneAddReminder(inbox.id, 'Buy stamps');
    await syncAll(h.app);
    assert.equal((h.app.db.prepare("SELECT source FROM tasks WHERE title='Buy stamps'").get() as { source: string }).source, 'import');
    // deleted on the phone -> marked dropped, never silently erased
    const stamps = h.backend.reminders.find((r) => r.title === 'Buy stamps')!;
    h.backend.reminders = h.backend.reminders.filter((r) => r.id !== stamps.id);
    const rep2 = await syncAll(h.app);
    assert.equal((rep2.tasks as { vanished: number }).vanished, 1);
    assert.equal((h.app.db.prepare("SELECT status FROM tasks WHERE title='Buy stamps'").get() as { status: string }).status, 'dropped');
  } finally { h.cleanup(); }
});

test('task permissions: create/complete can be promoted; delete and unknown-list tasks cannot', async () => {
  const { h } = await calHub();
  try {
    assert.equal((await h.app.gateway.invoke('tasks_create', { title: 'Needs ok' }, USER)).status, 'pending_confirmation', 'week-1 default: no standing permissions');
    const g = await h.app.gateway.invoke('permissions_grant', { description: 'tasks I ask for', agent: 'schedule', tool: 'tasks_create', scope: [{ field: 'list', op: 'eq', value: 'inbox' }] }, USER);
    await approve(h, g);
    assert.equal((await h.app.gateway.invoke('tasks_create', { title: 'Auto' }, USER)).status, 'ok');
    assert.equal((await h.app.gateway.invoke('tasks_create', { title: 'From email' }, { agent: 'schedule', origin: 'email' })).status, 'pending_confirmation');
    assert.equal((await h.app.gateway.invoke('tasks_create', { title: 'Scheduled', list: 'scheduled' }, USER)).status, 'pending_confirmation', 'outside the grant scope');
    const t = h.app.db.prepare("SELECT id FROM tasks WHERE title='Auto'").get() as { id: string };
    const del = await h.app.gateway.invoke('tasks_delete', { taskId: t.id }, USER);
    assert.equal(pendingClass(h, (del as { confirmationId: string }).confirmationId), 'CONFIRM_ALWAYS');
    const bad = await h.app.gateway.invoke('permissions_grant', { description: 'x', agent: 'schedule', tool: 'tasks_delete', scope: [{ field: 'a', op: 'eq', value: 1 }] }, USER);
    assert.equal(((await approve(h, bad)) as { result: { status: string } }).result.status, 'error');
    await approve(h, del);
    assert.equal(h.backend.reminders.some((r) => r.title === 'Auto'), false);
    assert.equal((h.app.db.prepare('SELECT status FROM tasks WHERE id = ?').get(t.id) as { status: string }).status, 'dropped');
  } finally { h.cleanup(); }
});

test('task update and complete go through confirmation and stay in step with Reminders', async () => {
  const { h } = await calHub();
  try {
    await approve(h, await h.app.gateway.invoke('tasks_create', { title: 'Taxes', due: '2026-10-25T09:00' }, USER));
    const t = h.app.db.prepare("SELECT id FROM tasks WHERE title='Taxes'").get() as { id: string };
    const up = await h.app.gateway.invoke('tasks_update', { taskId: t.id, title: 'File taxes', due: '2026-10-26T09:00' }, USER);
    assert.equal(up.status, 'pending_confirmation');
    assert.equal(h.backend.reminders.find((r) => r.title === 'Taxes') !== undefined, true);
    await approve(h, up);
    const r = h.backend.reminders.find((x) => x.title === 'File taxes')!;
    assert.equal(r.dueUtc, '2026-10-26T13:00:00.000Z');
    await approve(h, await h.app.gateway.invoke('tasks_complete', { taskId: t.id }, USER));
    assert.equal(r.completed, true);
    // phone changed it after proposal -> invalidated
    const up2 = await h.app.gateway.invoke('tasks_update', { taskId: t.id, title: 'again' }, USER);
    r.title = 'renamed on phone';
    assert.equal((await approve(h, up2)).status, 'invalidated');
  } finally { h.cleanup(); }
});

test('no calendar or task content leaks into logs', async () => {
  const { h } = await calHub();
  try {
    await approve(h, await h.app.gateway.invoke('calendar_create_event', { title: 'CANARY-LOG-TITLE', start: '2026-10-18T10:00', end: '2026-10-18T11:00' }, USER));
    const logDir = path.join(h.app.config.dataDir, 'logs');
    const text = fs.existsSync(logDir) ? fs.readdirSync(logDir).map((f) => fs.readFileSync(path.join(logDir, f), 'utf8')).join('') : '';
    assert.equal(text.includes('CANARY'), false);
    assert.equal(text.includes(WORK), false);
  } finally { h.cleanup(); }
});

test('if the Hub calendar moves (e.g. iCloud gets turned on later), only the new one is the Hub calendar and the old one is left alone', async () => {
  const h = makeHub();
  try {
    await h.app.calendar.setupHub();
    const first = h.app.calendar.hubCalendar();
    const local = h.backend.addCalendar('Hub', 'Default');
    h.backend.ensureEventCalendar = async () => local;
    const inboxLocal = h.backend.addList('Hub – Inbox', 'Default');
    const realList = h.backend.ensureReminderList.bind(h.backend);
    h.backend.ensureReminderList = async (n: string) => (n === 'Hub – Inbox' ? inboxLocal : realList(n));
    await h.app.calendar.setupHub();
    const hubs = h.app.calendar.allCalendars().filter((c) => c.is_hub_calendar);
    assert.equal(hubs.length, 1);
    assert.equal(hubs[0]!.apple_calendar_id, local.id);
    assert.notEqual(first.apple_calendar_id, local.id);
    assert.equal(h.app.calendar.hubCalendar().account, 'Default');
    assert.equal((h.app.db.prepare("SELECT COUNT(*) AS n FROM reminder_lists WHERE role='inbox' AND is_hub_list=1").get() as { n: number }).n, 1);
  } finally { h.cleanup(); }
});

test('a Reminders list that disappears from the Mac stops being read, so syncing does not fail on it', async () => {
  const h = makeHub();
  try {
    await h.app.calendar.setupHub();
    await h.app.tasks.discoverLists();
    const extra = h.backend.addList('Groceries');
    await h.app.tasks.discoverLists();
    await h.app.tasks.includeList('Groceries', true);
    h.backend.lists.splice(h.backend.lists.findIndex((l) => l.id === extra.id), 1);
    await h.app.tasks.discoverLists();
    const row = h.app.db.prepare('SELECT included FROM reminder_lists WHERE apple_list_id = ?').get(extra.id) as { included: number };
    assert.equal(row.included, 0);
    assert.equal((h.app.db.prepare('SELECT COUNT(*) AS n FROM reminder_lists WHERE is_hub_list = 1').get() as { n: number }).n, 2, 'the Hub lists stay');
    const r = await syncAll(h.app);
    assert.equal(JSON.stringify(r).includes('error'), false, JSON.stringify(r));
  } finally { h.cleanup(); }
});
