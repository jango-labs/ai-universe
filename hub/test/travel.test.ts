import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AGENT2_PROMPT_TEMPLATE } from '../src/agents/travel/prompt-template.ts';
import { buildAgent2Prompt, travelTools } from '../src/agents/travel/prompt.ts';
import { TRAVEL_SCHEMAS } from '../src/agents/travel/schemas.ts';
import { agentTools } from '../src/agents/schedule/prompt.ts';
import { makeOrchestrator } from '../src/app.ts';
import { assembleContext } from '../src/core/context/assemble.ts';
import { ScriptedModel } from '../src/core/model/scripted.ts';
import { text, toolUse } from '../src/core/model/index.ts';
import { labelIntent } from '../src/core/orchestrator/index.ts';
import { planUndo, performUndo } from '../src/core/undo.ts';
import { analyzeTrip, type Segment, type TravelPrefs, type TripFacts } from '../src/services/travel/analysis.ts';
import { tzForPlace } from '../src/services/travel/airports.ts';
import { travelSweep } from '../src/services/travel/jobs.ts';
import { syncAll } from '../src/services/sync.ts';
import { makeHub } from './helpers.ts';
import { DocumentService } from '../src/services/documents/service.ts';
import { MemorySecretStore } from '../src/core/secrets.ts';
import { revokeAll } from '../src/core/ops.ts';
import { exportEverything } from '../src/core/memory/export.ts';
import os from 'node:os';

type Hub = ReturnType<typeof makeHub>;
const TZ = 'America/New_York';
const APPROVER = { channel: 'cli' as const, name: 'owner' };
const TRAVEL = { agent: 'travel', origin: 'user' as const };
const SCHEDULE = { agent: 'schedule', origin: 'user' as const };
const at = (h: Hub, iso: string) => { (h.clock as unknown as { t: number }).t = Date.parse(iso); };

async function world() {
  const h = makeHub();
  h.backend.addCalendar('Personal');
  await h.app.calendar.discover();
  h.app.calendar.setInclusion('Personal', { access: 'write' });
  await h.app.calendar.setupHub();
  await h.app.tasks.discoverLists();
  h.app.context.setActive({ namespace: 'profile', key: 'home_timezone', value: TZ, decidedBy: 'owner' });
  await syncAll(h.app);
  return h;
}
/** Run a travel tool as the Travel agent and approve it, the way the owner would. */
async function doIt(h: Hub, tool: string, args: unknown, ctx: { agent: string; origin: 'user' | 'email' } = TRAVEL) {
  const r = await h.app.gateway.invoke(tool, args, ctx);
  assert.equal(r.status, 'pending_confirmation', `${tool}: ${JSON.stringify(r)}`);
  const d = await h.app.gateway.decide((r as { confirmationId: string }).confirmationId, 'approve', APPROVER);
  assert.equal(d.status, 'approved', JSON.stringify(d));
  assert.equal((d as unknown as { result: { status: string } }).result.status, 'ok', JSON.stringify(d));
  return d as unknown as { result: Record<string, any> };
}
const lisbon = (over: Record<string, unknown> = {}) => ({ name: 'Lisbon in November', status: 'booked', startDate: '2026-11-10', endDate: '2026-11-17', destination: 'Lisbon, Portugal', international: true, ...over });
async function trip(h: Hub, over: Record<string, unknown> = {}): Promise<string> {
  const r = await doIt(h, 'travel_trip_create', lisbon(over));
  return r.result.result.trip.id as string;
}
const outbound = (tripId: string, over: Record<string, unknown> = {}) => ({
  tripId, kind: 'flight', title: 'TP 208 to Lisbon', start: '2026-11-10T21:30', end: '2026-11-11T09:40', from: 'JFK', to: 'LIS', carrier: 'TAP', number: 'TP208', confirmation: 'ZX81QP', status: 'booked', ...over,
});
const stay = (tripId: string, over: Record<string, unknown> = {}) => ({ tripId, kind: 'lodging', title: 'Hotel Avenida', start: '2026-11-11T15:00', end: '2026-11-17T11:00', to: 'Av. da Liberdade 1, Lisbon LIS', status: 'booked', ...over });

// ---------- the agent's brief ----------

test('the Travel prompt is word-for-word the one in the design document, and every placeholder is filled', async () => {
  const doc = fs.readFileSync(path.join(import.meta.dirname, '..', 'docs', 'Agent-2-Travel-Design.md'), 'utf8');
  const i = doc.indexOf('## 8. Agent 2 System Prompt');
  const j = doc.indexOf('```\n', i) + 4;
  const k = doc.indexOf('\n```', j);
  assert.equal(AGENT2_PROMPT_TEMPLATE, doc.slice(j, k));
  const h = await world();
  try {
    h.app.context.setActive({ namespace: 'travel', key: 'home_airport', value: 'JFK', decidedBy: 'owner' });
    const ctx = await assembleContext('travel', { context: h.app.context, memory: h.app.memory, now: h.clock.now(), defaultTimezone: TZ });
    const p = buildAgent2Prompt(ctx, travelTools(h.app.registry.list()), 'none');
    assert.equal(/\{\{[a-z_]+\}\}/.test(p), false);
    assert.match(p, /travel_trip_create — EXECUTE WITH CONFIRMATION/);
    assert.match(p, /travel_trip_delete — ALWAYS CONFIRM/);
    assert.match(p, /travel\.home_airport/);
    assert.equal(p.includes('demo_'), false);
    assert.doesNotMatch(p, /calendar_create_event —/, 'Travel books no calendar events itself');
    assert.doesNotMatch(p, /tasks_create —/);
  } finally { h.cleanup(); }
});

test('every Travel tool has an argument description, and none is missing or left over', async () => {
  const h = makeHub();
  try {
    const mine = h.app.registry.list().map((t) => t.name).filter((n) => n.startsWith('travel_') || n.startsWith('documents_')).sort();
    assert.deepEqual(Object.keys(TRAVEL_SCHEMAS).sort(), mine);
  } finally { h.cleanup(); }
});

// ---------- the two agents cannot cross over ----------

test('agents are walled off in the Gateway: Schedule cannot use travel or document tools, Travel cannot use anything else', async () => {
  const h = await world();
  try {
    for (const t of ['travel_trips_list', 'documents_list', 'travel_trip_create']) {
      const r = await h.app.gateway.invoke(t, {}, SCHEDULE);
      assert.equal(r.status, 'denied', t);
    }
    for (const t of ['calendar_create_event', 'tasks_create', 'email_draft_reply', 'permissions_grant', 'away_state_set', 'routines_create', 'review_queue_decide', 'data_export']) {
      const r = await h.app.gateway.invoke(t, {}, TRAVEL);
      assert.equal(r.status, 'denied', t);
      assert.match((r as { reason: string }).reason, /not allowed/);
    }
    const ok = await h.app.gateway.invoke('calendar_get_events', { from: '2026-10-02', to: '2026-10-05' }, TRAVEL);
    assert.notEqual(ok.status, 'denied');
    assert.ok(h.app.db.prepare("SELECT 1 FROM audit_log WHERE agent='travel' AND tool='calendar_create_event' AND result='denied'").get(), 'the attempt is in the audit log');
    const names = travelTools(h.app.registry.list()).map((t) => t.name);
    assert.equal(names.includes('calendar_create_event'), false);
    assert.equal(agentTools(h.app.registry.list()).some((t) => t.name.startsWith('travel_') || t.name.startsWith('documents_')), false);
  } finally { h.cleanup(); }
});

// ---------- checking a trip ----------

const facts = (over: Partial<TripFacts> = {}): TripFacts => ({ id: 't', name: 'Test', status: 'booked', start_date: '2026-11-10', end_date: '2026-11-17', destination: 'Lisbon', international: true, ...over });
const prefs = (over: Partial<TravelPrefs> = {}): TravelPrefs => ({ homeAirport: 'JFK', minConnectionMin: 75, homeTz: TZ, passportExpiry: '2030-01-01', ...over });
function seg(id: string, over: Partial<Segment>): Segment {
  return { id, kind: 'flight', title: id, start_local: '2026-11-10T09:00', start_tz: TZ, end_local: '2026-11-10T12:00', end_tz: TZ, start_utc: '2026-11-10T14:00:00.000Z', end_utc: '2026-11-10T17:00:00.000Z', from_place: null, to_place: null, carrier: null, number: null, confirmation: null, status: 'booked', notes: null, ...over };
}
const codes = (xs: { code: string }[]) => xs.map((x) => x.code);

test('checks: tight connection, wrong airport, overlap, nights with no stay, outside dates', () => {
  const a = seg('A', { to_place: 'LHR', end_utc: '2026-11-10T17:00:00.000Z' });
  const b = seg('B', { from_place: 'LHR', to_place: 'LIS', start_utc: '2026-11-10T17:30:00.000Z', end_utc: '2026-11-10T20:00:00.000Z', start_local: '2026-11-10T17:30', end_local: '2026-11-10T20:00' });
  assert.ok(codes(analyzeTrip(facts(), [a, b], prefs(), [], '2026-10-02')).includes('tight_connection'));
  const wrong = seg('C', { from_place: 'MAD', start_utc: '2026-11-10T19:00:00.000Z', end_utc: '2026-11-10T21:00:00.000Z' });
  assert.ok(codes(analyzeTrip(facts(), [a, wrong], prefs(), [], '2026-10-02')).includes('disconnected'));
  const o1 = seg('O1', { start_utc: '2026-11-10T14:00:00.000Z', end_utc: '2026-11-10T16:00:00.000Z' });
  const o2 = seg('O2', { kind: 'ground', start_utc: '2026-11-10T15:00:00.000Z', end_utc: '2026-11-10T17:00:00.000Z' });
  assert.ok(codes(analyzeTrip(facts(), [o1, o2], prefs(), [], '2026-10-02')).includes('overlap'));
  const hotel = seg('H', { kind: 'lodging', start_local: '2026-11-11T15:00', end_local: '2026-11-14T11:00', start_utc: '2026-11-11T15:00:00.000Z', end_utc: '2026-11-14T11:00:00.000Z' });
  const gap = analyzeTrip(facts(), [hotel], prefs(), [], '2026-10-02').find((i) => i.code === 'lodging_gap')!;
  assert.match(gap.message, /2026-11-10/, 'the first night is uncovered');
  assert.match(gap.message, /2026-11-14 to 2026-11-16/, 'and the last three');
  assert.ok(codes(analyzeTrip(facts(), [], prefs(), [], '2026-10-02')).includes('empty'));
  const far = seg('F', { start_local: '2027-03-01T09:00', start_utc: '2027-03-01T14:00:00.000Z', end_local: '2027-03-01T12:00', end_utc: '2027-03-01T17:00:00.000Z' });
  assert.ok(codes(analyzeTrip(facts(), [far], prefs(), [], '2026-10-02')).includes('outside_dates'));
  const out = analyzeTrip(facts(), [a, b, hotel], prefs(), [], '2026-10-02');
  assert.equal(out[0]!.severity, 'problem', 'most serious first');
});

test('checks: an overnight flight covers that night; one flight with no way home is flagged', () => {
  const night = seg('N', { start_local: '2026-11-10T21:30', end_local: '2026-11-11T09:40', start_utc: '2026-11-11T02:30:00.000Z', end_utc: '2026-11-11T09:40:00.000Z', from_place: 'JFK', to_place: 'LIS' });
  const hotel = seg('H', { kind: 'lodging', start_local: '2026-11-11T15:00', end_local: '2026-11-17T11:00', start_utc: '2026-11-11T15:00:00.000Z', end_utc: '2026-11-17T11:00:00.000Z' });
  const out = analyzeTrip(facts(), [night, hotel], prefs(), [], '2026-10-02');
  assert.equal(codes(out).includes('lodging_gap'), false, 'the night on the plane needs no bed');
  assert.ok(codes(out).includes('no_return'));
  const back = seg('B', { start_local: '2026-11-17T12:00', end_local: '2026-11-17T20:00', start_utc: '2026-11-17T12:00:00.000Z', end_utc: '2026-11-17T20:00:00.000Z', from_place: 'LIS', to_place: 'JFK' });
  assert.equal(codes(analyzeTrip(facts(), [night, hotel, back], prefs(), [], '2026-10-02')).includes('no_return'), false);
});

test('checks: passport and other documents must outlast the trip, cancelled parts are ignored', () => {
  assert.ok(codes(analyzeTrip(facts(), [], prefs({ passportExpiry: '2026-11-15' }), [], '2026-10-02')).includes('passport_expired'));
  assert.ok(codes(analyzeTrip(facts(), [], prefs({ passportExpiry: '2027-03-01' }), [], '2026-10-02')).includes('passport_short'));
  assert.equal(codes(analyzeTrip(facts(), [], prefs({ passportExpiry: '2028-01-01' }), [], '2026-10-02')).some((c) => c.startsWith('passport')), false);
  assert.ok(codes(analyzeTrip(facts(), [], prefs({ passportExpiry: null }), [], '2026-10-02')).includes('passport_unknown'));
  assert.equal(codes(analyzeTrip(facts({ international: false }), [], prefs({ passportExpiry: '2026-01-01' }), [], '2026-10-02')).some((c) => c.startsWith('passport')), false);
  assert.ok(codes(analyzeTrip(facts(), [], prefs(), [{ id: 'd', name: 'Visa', kind: 'visa', expires_on: '2026-11-12' }], '2026-10-02')).includes('document_expires'));
  const cancelled = [seg('X', { status: 'cancelled' }), seg('Y', { status: 'cancelled', start_utc: '2026-11-10T15:00:00.000Z' })];
  assert.equal(codes(analyzeTrip(facts(), cancelled, prefs(), [], '2026-10-02')).includes('overlap'), false);
});

test('airport codes give time zones', () => {
  assert.equal(tzForPlace('JFK'), 'America/New_York');
  assert.equal(tzForPlace('Lisbon (LIS)'), 'Europe/Lisbon');
  assert.equal(tzForPlace('lis terminal 1'), 'Europe/Lisbon');
  assert.equal(tzForPlace('Home'), null);
  assert.equal(tzForPlace(null), null);
});

// ---------- trips, the away state, and the schedule agent ----------

test('creating a trip needs approval; only a booked trip with dates marks you away, and Agent 1 then sees the clashes', async () => {
  const h = await world();
  try {
    const personal = h.backend.calendars.find((c) => c.title === 'Personal' || (c as { name?: string }).name === 'Personal')!;
    void personal;
    const r = await h.app.gateway.invoke('travel_trip_create', lisbon({ status: 'planning' }), TRAVEL);
    assert.equal(r.status, 'pending_confirmation');
    assert.match((r as { description: string }).description, /does not change your schedule/);
    assert.equal(h.app.travel.listTrips().length, 0, 'nothing happens before approval');
    await h.app.gateway.decide((r as { confirmationId: string }).confirmationId, 'approve', APPROVER);
    assert.equal(h.app.travel.listTrips().length, 1);
    assert.equal(h.app.context.listFacts({ status: 'active', zone: 'state' }).filter((f) => f.key.startsWith('away:')).length, 0, 'a plan does not block your schedule');

    const r2 = await h.app.gateway.invoke('travel_trip_create', lisbon({ name: 'Booked trip' }), TRAVEL);
    assert.match((r2 as { description: string }).description, /marks you as away 2026-11-10 to 2026-11-17/);
    // a task due during the trip, before approving: Agent 1's scan should flag it afterwards
    await h.app.tasks.create({ title: 'Mow the lawn', dueUtc: '2026-11-12T15:00:00.000Z', timezone: TZ, key: 'k1', context: 'home' });
    const d = await h.app.gateway.decide((r2 as { confirmationId: string }).confirmationId, 'approve', APPROVER);
    const res = (d as unknown as { result: { result: Record<string, any> } }).result.result;
    assert.match(res.away, /Marked away 2026-11-10 to 2026-11-17/);
    const away = h.app.context.listFacts({ status: 'active', zone: 'state' }).filter((f) => f.key.startsWith('away:'));
    assert.equal(away.length, 1);
    assert.deepEqual((away[0]!.value as { from: string; to: string }).from, '2026-11-10');
    assert.ok(res.clashes.some((c: { summary: string }) => /lawn/i.test(c.summary)), JSON.stringify(res.clashes));
    assert.ok(h.app.db.prepare("SELECT 1 FROM agent_messages WHERE subject='away_period' AND from_agent='travel'").get(), 'the Orchestrator is told');
    // Agent 1 sees it in its own context, without any travel tool
    const ctx = await assembleContext('schedule', { context: h.app.context, memory: h.app.memory, now: h.clock.now(), defaultTimezone: TZ });
    assert.ok(Object.keys(ctx.state).some((k) => k.startsWith('state.away:trip-')));
  } finally { h.cleanup(); }
});

test('changing dates moves the away period; cancelling ends it and removes only what the Hub made on the calendar', async () => {
  const h = await world();
  try {
    const id = await trip(h);
    await doIt(h, 'travel_segment_add', outbound(id));
    await doIt(h, 'travel_calendar_sync', { tripId: id });
    const mine = h.backend.events.length;
    assert.ok(mine >= 2, 'banner and flight');
    h.backend.phoneAddEvent({ calendarId: h.backend.calendars[0]!.id, title: 'Dentist', startUtc: '2026-11-12T14:00:00.000Z', endUtc: '2026-11-12T15:00:00.000Z' });
    await doIt(h, 'travel_trip_update', { tripId: id, startDate: '2026-11-11', endDate: '2026-11-18' });
    const away = () => h.app.context.listFacts({ status: 'active', zone: 'state' }).filter((f) => f.key.startsWith('away:'));
    assert.equal((away()[0]!.value as { from: string }).from, '2026-11-11');
    const c = await doIt(h, 'travel_trip_cancel', { tripId: id });
    assert.equal(away().length, 0);
    assert.ok(c.result.result.calendarEventsRemoved >= 2);
    assert.ok(h.backend.events.some((e) => e.title === 'Dentist'), "someone else's event is untouched");
    assert.equal(h.app.travel.getTrip(id).status, 'cancelled');
    await assert.rejects(async () => { throw new Error((await h.app.gateway.invoke('travel_trip_cancel', { tripId: id }, TRAVEL) as { reason: string }).reason); }, /already cancelled/);
  } finally { h.cleanup(); }
});

test('an existing away period is not duplicated, and bad trips are refused in plain words', async () => {
  const h = await world();
  try {
    await h.app.gateway.decide(((await h.app.gateway.invoke('away_state_set', { action: 'set', from: '2026-11-09', to: '2026-11-18', label: 'Family' }, SCHEDULE)) as { confirmationId: string }).confirmationId, 'approve', APPROVER);
    const id = await trip(h);
    assert.equal(h.app.context.listFacts({ status: 'active', zone: 'state' }).filter((f) => f.key.startsWith('away:')).length, 1, 'still one');
    assert.ok(id);
    const bad = async (args: unknown, re: RegExp) => { const r = await h.app.gateway.invoke('travel_trip_create', args, TRAVEL); assert.equal(r.status, 'denied', JSON.stringify(args)); assert.match((r as { reason: string }).reason, re); };
    await bad({ name: 'X', startDate: '2026-11-10' }, /both a start date and an end date/);
    await bad({ name: 'X', startDate: '2026-11-12', endDate: '2026-11-10' }, /must not be after/);
    await bad({ name: 'X', status: 'booked' }, /needs its dates/);
    await bad({ name: 'X', startDate: '2026-01-01', endDate: '2026-12-31' }, /at most 120 days/);
    await bad({ name: 'X', pwned: 1 }, /Unknown field/);
    await bad({ name: '' }, /required/);
  } finally { h.cleanup(); }
});

// ---------- parts of a trip ----------

test('flights get local time zones from airport codes, and times convert correctly across the Atlantic', async () => {
  const h = await world();
  try {
    const id = await trip(h);
    const r = await doIt(h, 'travel_segment_add', outbound(id));
    const s = h.app.travel.getSegment(r.result.result.segment.id as string);
    assert.equal(s.start_tz, 'America/New_York');
    assert.equal(s.end_tz, 'Europe/Lisbon');
    assert.equal(s.start_utc, '2026-11-11T02:30:00.000Z', '21:30 in New York in November is 02:30 UTC next day');
    assert.equal(s.end_utc, '2026-11-11T09:40:00.000Z', 'Lisbon is on UTC in November');
    const day = h.app.travel.itinerary(id).days.find((d) => d.date === '2026-11-10')!;
    assert.match(day.items[0]!.detail ?? '', /JFK → LIS/);
    assert.match(day.items[0]!.detail ?? '', /arrives 2026-11-11 9:40 AM/);
  } finally { h.cleanup(); }
});

test('unknown places fall back to the home zone and say so; impossible times are refused', async () => {
  const h = await world();
  try {
    const id = await trip(h);
    const r = await doIt(h, 'travel_segment_add', { tripId: id, kind: 'activity', title: 'Tram 28', start: '2026-11-12T10:00', end: '2026-11-12T12:00' });
    assert.match(r.result.result.assumptions[0], /home time zone/);
    const bad = async (args: Record<string, unknown>, re: RegExp) => { const x = await h.app.gateway.invoke('travel_segment_add', { tripId: id, ...args }, TRAVEL); assert.equal(x.status, 'denied', JSON.stringify(args)); assert.match((x as { reason: string }).reason, re); };
    await bad({ kind: 'flight', title: 'F', start: '2026-11-10T10:00', end: '2026-11-10T09:00', from: 'JFK', to: 'LIS' }, /before it starts/);
    await bad({ kind: 'flight', title: 'F', start: '2026-11-10T10:00', from: 'JFK', to: 'LIS' }, /needs an arrival time/);
    await bad({ kind: 'flight', title: 'F', start: '2026-11-10T10:00', end: '2026-11-13T10:00', from: 'JFK', to: 'LIS' }, /more than 30 hours/);
    await bad({ kind: 'flight', title: 'F', start: '10 Nov 10am', end: '2026-11-10T09:00' }, /local date and time/);
    await bad({ kind: 'teleport', title: 'F', start: '2026-11-10T10:00' }, /kind must be/);
    await bad({ kind: 'activity', title: 'F', start: '2026-11-10T10:00', startTz: 'Mars/Base' }, /Unknown timezone/);
    await bad({ kind: 'activity', title: 'F', start: '2026-11-10T10:00', sourceRef: 'x' }, /Review Queue reference/);
  } finally { h.cleanup(); }
});

test('a booking reference is kept for the owner only: not in what the assistant reads, approvals, audit log, alerts or the calendar', async () => {
  const h = await world();
  try {
    const id = await trip(h);
    const pending = await h.app.gateway.invoke('travel_segment_add', outbound(id), TRAVEL);
    assert.doesNotMatch((pending as { description: string }).description, /ZX81QP/);
    assert.match((pending as { description: string }).description, /booking reference saved/);
    await h.app.gateway.decide((pending as { confirmationId: string }).confirmationId, 'approve', APPROVER);
    await doIt(h, 'travel_calendar_sync', { tripId: id });
    const read = JSON.stringify((await h.app.gateway.invoke('travel_trip_get', { tripId: id }, TRAVEL) as { result: unknown }).result);
    assert.doesNotMatch(read, /ZX81QP/);
    assert.match(read, /hasConfirmation/);
    assert.doesNotMatch(JSON.stringify(h.app.db.prepare('SELECT * FROM audit_log').all()), /ZX81QP/);
    assert.doesNotMatch(JSON.stringify(h.backend.events), /ZX81QP/);
    assert.match(JSON.stringify(h.app.travel.itinerary(id, { withConfirmation: true }).segments), /ZX81QP/, 'the owner can see it');
    at(h, '2026-11-10T20:00:00Z');
    await travelSweep(h.app);
    assert.doesNotMatch(JSON.stringify(h.app.db.prepare('SELECT title, body FROM notifications').all()), /ZX81QP/);
  } finally { h.cleanup(); }
});

test('removing a part and deleting a trip always ask, and clean up what the Hub made', async () => {
  const h = await world();
  try {
    const id = await trip(h);
    const f = (await doIt(h, 'travel_segment_add', outbound(id))).result.result.segment.id as string;
    await doIt(h, 'travel_calendar_sync', { tripId: id });
    const before = h.backend.events.length;
    const rm = await h.app.gateway.invoke('travel_segment_remove', { segmentId: f }, TRAVEL);
    assert.equal(rm.status, 'pending_confirmation');
    assert.match((rm as { description: string }).description, /does NOT cancel the real booking/);
    await h.app.gateway.decide((rm as { confirmationId: string }).confirmationId, 'approve', APPROVER);
    assert.equal(h.backend.events.length, before - 1);
    const del = await h.app.gateway.invoke('travel_trip_delete', { tripId: id }, TRAVEL);
    assert.equal((del as { status: string }).status, 'pending_confirmation');
    assert.equal(h.app.gateway.listConfirmations('pending').find((c) => c.tool === 'travel_trip_delete')!.perm_class, 'CONFIRM_ALWAYS');
    await h.app.gateway.decide((del as { confirmationId: string }).confirmationId, 'approve', APPROVER);
    assert.equal(h.app.travel.listTrips({ includeFinished: true }).length, 0);
    assert.equal(h.backend.events.length, 0);
    assert.equal(h.app.context.listFacts({ status: 'active', zone: 'state' }).filter((f) => f.key.startsWith('away:')).length, 0);
  } finally { h.cleanup(); }
});

test('an approval goes stale if the trip changed after it was proposed', async () => {
  const h = await world();
  try {
    const id = await trip(h);
    const r = await h.app.gateway.invoke('travel_trip_update', { tripId: id, name: 'Renamed' }, TRAVEL);
    h.app.travel.updateTrip(id, { notes: 'edited elsewhere' });
    const d = await h.app.gateway.decide((r as { confirmationId: string }).confirmationId, 'approve', APPROVER);
    assert.notEqual(d.status, 'ok');
    assert.equal(h.app.travel.getTrip(id).name, 'Lisbon in November');
  } finally { h.cleanup(); }
});

// ---------- the calendar ----------

test('calendar sync makes a banner and one event per part on the Hub calendar, is repeatable, follows changes, and drops cancelled parts', async () => {
  const h = await world();
  try {
    const id = await trip(h);
    const f = (await doIt(h, 'travel_segment_add', outbound(id))).result.result.segment.id as string;
    await doIt(h, 'travel_segment_add', stay(id));
    const first = (await doIt(h, 'travel_calendar_sync', { tripId: id })).result.result;
    assert.equal(first.created, 3);
    const titles = h.backend.events.map((e) => e.title).sort();
    assert.deepEqual(titles, ['Check in: Hotel Avenida (check-out 2026-11-17)', 'Flight: TP 208 to Lisbon (JFK → LIS)', 'Trip: Lisbon in November']);
    assert.ok(h.backend.events.every((e) => e.calendarId === h.app.calendar.hubCalendar().apple_calendar_id), 'only the Hub calendar');
    const banner = h.backend.events.find((e) => e.title.startsWith('Trip:'))!;
    assert.equal(banner.allDay, true);
    const again = (await doIt(h, 'travel_calendar_sync', { tripId: id })).result.result;
    assert.deepEqual([again.created, again.updated, again.removed], [0, 0, 0]);
    assert.equal(h.backend.events.length, 3);
    await doIt(h, 'travel_segment_update', { segmentId: f, start: '2026-11-10T22:15', end: '2026-11-11T10:25' });
    const moved = (await doIt(h, 'travel_calendar_sync', { tripId: id })).result.result;
    assert.equal(moved.updated, 1);
    assert.equal(h.backend.events.length, 3);
    await doIt(h, 'travel_segment_update', { segmentId: f, status: 'cancelled' });
    const gone = (await doIt(h, 'travel_calendar_sync', { tripId: id })).result.result;
    assert.equal(gone.removed, 1);
    assert.equal(h.backend.events.some((e) => e.title.startsWith('Flight')), false);
  } finally { h.cleanup(); }
});

// ---------- the checklist ----------

test('the checklist never claims entry rules, adds international items, avoids duplicates, and can become tasks', async () => {
  const h = await world();
  try {
    const id = await trip(h);
    await doIt(h, 'travel_segment_add', outbound(id));
    const plan = h.app.travel.checklistPlan(id);
    const entry = plan.find((i) => i.autoKey === 'entry')!;
    assert.match(entry.title, /official entry rules/);
    assert.ok(plan.some((i) => i.autoKey === 'passport'));
    assert.ok(plan.some((i) => i.autoKey.startsWith('checkin:')));
    assert.ok(plan.every((i) => !i.dueDate || i.dueDate >= '2026-10-02'), 'never in the past');
    assert.doesNotMatch(JSON.stringify(plan), /no visa (is )?required|visa-free|you do not need a visa/i);
    const r = (await doIt(h, 'travel_checklist_add', { tripId: id, useTemplate: true, asTasks: true })).result.result;
    assert.ok(r.added >= 8);
    assert.equal(r.tasks, r.added);
    assert.ok(h.app.db.prepare("SELECT 1 FROM tasks WHERE title LIKE 'Lisbon in November: Check the official entry rules%'").get());
    const again = (await doIt(h, 'travel_checklist_add', { tripId: id, useTemplate: true })).result.result;
    assert.equal(again.added, 0, 'no duplicates');
    const domestic = await trip(h, { name: 'Boston', international: false, startDate: '2026-12-01', endDate: '2026-12-03', destination: 'Boston' });
    assert.equal(h.app.travel.checklistPlan(domestic).some((i) => i.autoKey === 'passport'), false);
    const item = h.app.db.prepare('SELECT id FROM trip_checklist LIMIT 1').get() as { id: string };
    await doIt(h, 'travel_checklist_done', { itemId: item.id, done: true });
    assert.equal((h.app.db.prepare('SELECT done FROM trip_checklist WHERE id = ?').get(item.id) as { done: number }).done, 1);
  } finally { h.cleanup(); }
});

// ---------- documents ----------

test('documents are encrypted on disk, come back intact, and the assistant sees only their details', async () => {
  const h = await world();
  try {
    const id = await trip(h);
    const secret = Buffer.from('PASSPORT SCAN SECRET CONTENT 12345');
    const d = h.app.documents.add({ name: 'Passport scan', kind: 'passport', fileName: 'passport.pdf', bytes: secret, tripId: id, expiresOn: '2031-06-01' }, 'owner');
    assert.equal(d.sensitivity, 'protected-identity');
    const onDisk = fs.readFileSync(path.join(h.app.config.dataDir, 'documents', fs.readdirSync(path.join(h.app.config.dataDir, 'documents'))[0]!));
    assert.equal(onDisk.includes(secret), false, 'not readable on disk');
    assert.deepEqual(h.app.documents.read(d.id).bytes, secret);
    const listed = JSON.stringify(((await h.app.gateway.invoke('documents_list', {}, TRAVEL)) as { result: unknown }).result);
    assert.match(listed, /Passport scan/);
    assert.doesNotMatch(listed, /SECRET|stored_name|\.bin|sha256/);
    assert.equal((await h.app.gateway.invoke('documents_list', {}, SCHEDULE)).status, 'denied');
    assert.equal(h.app.travel.itinerary(id).documents.length, 1);
    assert.equal(((await h.app.gateway.invoke('documents_expiring', { days: 30 }, TRAVEL)) as { result: { count: number } }).result.count, 0);
    h.app.documents.remove(d.id);
    assert.equal(fs.readdirSync(path.join(h.app.config.dataDir, 'documents')).length, 0);
    assert.throws(() => h.app.documents.read(d.id), /not found/);
  } finally { h.cleanup(); }
});

test('documents: odd files, huge files and bad dates are refused; tampering is detected', async () => {
  const h = await world();
  try {
    const add = (over: Record<string, unknown>) => h.app.documents.add({ name: 'x', kind: 'other', fileName: 'a.pdf', bytes: Buffer.from('hi'), ...over } as never, 'owner');
    assert.throws(() => add({ fileName: 'run.sh' }), /Only PDF/);
    assert.throws(() => add({ fileName: 'a.exe' }), /Only PDF/);
    assert.throws(() => add({ bytes: Buffer.alloc(16 * 1024 * 1024) }), /larger than 15 MB/);
    assert.throws(() => add({ bytes: Buffer.alloc(0) }), /empty/);
    assert.throws(() => add({ expiresOn: 'next year' }), /expiry date/);
    assert.throws(() => add({ kind: 'weapon' }), /kind must be/);
    assert.throws(() => add({ tripId: 'nope' }), /does not exist/);
    assert.throws(() => add({ name: '' }), /name/);
    const d = add({ fileName: '../../etc/passwd.pdf' });
    assert.equal(d.file_name.includes('/'), false, 'path parts are stripped');
    const file = path.join(h.app.config.dataDir, 'documents', fs.readdirSync(path.join(h.app.config.dataDir, 'documents'))[0]!);
    const raw = fs.readFileSync(file); raw[raw.length - 1] = raw[raw.length - 1]! ^ 1; fs.writeFileSync(file, raw);
    assert.throws(() => h.app.documents.read(d.id), /could not be opened/);
  } finally { h.cleanup(); }
});

// ---------- watching trips ----------

test('the hourly sweep sends check-in, airport, problem, prep and document alerts, once each', async () => {
  const h = await world();
  try {
    const id = await trip(h);
    await doIt(h, 'travel_segment_add', outbound(id));
    h.app.documents.add({ name: 'Travel insurance', kind: 'insurance', fileName: 'ins.pdf', bytes: Buffer.from('x'), expiresOn: '2026-11-12', tripId: id }, 'owner');
    const types = () => (h.app.db.prepare('SELECT event_type FROM notifications ORDER BY created_at').all() as { event_type: string }[]).map((r) => r.event_type);
    at(h, '2026-10-27T12:00:00Z'); // 14 days out
    await travelSweep(h.app);
    assert.ok(types().includes('trip_prep'));
    assert.ok(types().includes('document_expiring'));
    at(h, '2026-11-09T12:00:00Z'); // the flight leaves 02:30 UTC on Nov 11: 38.5 h away
    await travelSweep(h.app);
    assert.equal(types().includes('trip_checkin'), false, 'too early for check-in');
    at(h, '2026-11-10T03:00:00Z'); // ~23.5 h before departure
    await travelSweep(h.app);
    assert.ok(types().includes('trip_checkin'));
    at(h, '2026-11-10T22:00:00Z'); // 4.5 h before
    await travelSweep(h.app);
    assert.ok(types().includes('trip_departure'));
    const n = types().length;
    await travelSweep(h.app);
    assert.equal(types().length, n, 'nothing is repeated');
    const dep = h.app.db.prepare("SELECT body FROM notifications WHERE event_type='trip_departure'").get() as { body: string };
    assert.match(dep.body, /airport by 11\/10|airport by Tue, Nov 10, 11:30 PM|airport by/);
    assert.ok(['agent', 'travel'].includes((h.app.db.prepare("SELECT agent FROM notifications WHERE event_type='trip_checkin'").get() as { agent: string }).agent));
  } finally { h.cleanup(); }
});

test('trips move on by themselves: booked becomes active, then done, and the away period ends', async () => {
  const h = await world();
  try {
    const id = await trip(h);
    at(h, '2026-11-12T12:00:00Z');
    await travelSweep(h.app);
    assert.equal(h.app.travel.getTrip(id).status, 'active');
    at(h, '2026-11-20T12:00:00Z');
    await travelSweep(h.app);
    assert.equal(h.app.travel.getTrip(id).status, 'done');
    h.app.travel.syncAway(id);
    assert.equal(h.app.context.listFacts({ status: 'active', zone: 'state' }).filter((f) => f.key.startsWith('away:')).length, 0);
    assert.equal(h.app.travel.nextUp(), null);
  } finally { h.cleanup(); }
});

// ---------- from email ----------

function queueTravelItem(h: Hub, over: Record<string, unknown> = {}): string {
  const id = '11111111-1111-4111-8111-111111111111';
  h.app.db.prepare(`INSERT INTO review_queue (id, kind, subtype, account, message_refs, snippet, snippet_expires_at, extracted_fields, confidence, suggested_action, state, suspicious, flags, fingerprint, trusted_sender, sensitivity, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, 'confirmation', 'travel', 'gmail', '[{"account":"gmail","message_id":"m1"}]', 'Your flight', null,
    JSON.stringify({ title: 'Flight TP208 departure', date: '2026-11-10', time: '21:30', endTime: null, place: 'Lisbon', evidence: 'departs 21:30' }), 0.7, 'hold', 'new', over.suspicious ? 1 : 0, '[]', 'fp1', 0, 'general', h.clock.now().toISOString(), h.clock.now().toISOString());
  return id;
}

test('a travel email becomes a draft with the missing parts listed; a suspicious one is refused; adding it marks the email handled', async () => {
  const h = await world();
  try {
    const tripId = await trip(h);
    const rq = queueTravelItem(h);
    const r = (await h.app.gateway.invoke('travel_import_from_review', { reviewItemId: rq }, TRAVEL)) as { status: string; result: { draft: Record<string, string>; missing: string[]; notice: string } };
    assert.equal(r.status, 'prepared');
    assert.equal(r.result.draft.kind, 'flight');
    assert.equal(r.result.draft.start, '2026-11-10T21:30');
    assert.ok(r.result.missing.some((m) => /arrival/.test(m)));
    assert.match(r.result.notice, /third-party/);
    await doIt(h, 'travel_segment_add', { tripId, kind: 'flight', title: 'TP 208', start: '2026-11-10T21:30', end: '2026-11-11T09:40', from: 'JFK', to: 'LIS', sourceRef: `review_queue:${rq}` });
    const row = h.app.db.prepare('SELECT state, handed_to_agent FROM review_queue WHERE id = ?').get(rq) as { state: string; handed_to_agent: string };
    assert.deepEqual({ ...row }, { state: 'handed_off', handed_to_agent: 'travel' });
    assert.equal(h.app.travel.segments(tripId)[0]!.source, 'email');
    h.app.db.prepare("DELETE FROM review_queue").run();
    const bad = queueTravelItem(h, { suspicious: true });
    const x = await h.app.gateway.invoke('travel_import_from_review', { reviewItemId: bad }, TRAVEL);
    assert.equal(x.status, 'error');
    assert.match(JSON.stringify(x), /suspicious/);
  } finally { h.cleanup(); }
});

test('anything started from email content is still held for approval, and standing permissions never apply to it', async () => {
  const h = await world();
  try {
    const id = await trip(h);
    await doIt(h, 'travel_segment_add', outbound(id, { title: 'x', start: '2026-11-10T08:00', end: '2026-11-10T09:00', from: 'JFK', to: 'BOS' }));
    const item = h.app.db.prepare('SELECT id FROM trip_checklist LIMIT 1').get() as { id: string } | undefined;
    await doIt(h, 'travel_checklist_add', { tripId: id, items: [{ title: 'Pack' }] });
    const cl = h.app.db.prepare('SELECT id FROM trip_checklist LIMIT 1').get() as { id: string };
    void item;
    const g = await h.app.gateway.invoke('permissions_grant', { description: 'tick checklist', agent: 'travel', tool: 'travel_checklist_done', scope: [{ field: 'area', op: 'eq', value: 'trip_checklist' }] }, { agent: 'schedule', origin: 'user' });
    await h.app.gateway.decide((g as { confirmationId: string }).confirmationId, 'approve', APPROVER);
    const direct = await h.app.gateway.invoke('travel_checklist_done', { itemId: cl.id, done: true }, TRAVEL);
    assert.equal(direct.status, 'ok', 'a granted, safe tick-box runs by itself when you asked');
    const fromEmail = await h.app.gateway.invoke('travel_checklist_done', { itemId: cl.id, done: false }, { agent: 'travel', origin: 'email' });
    assert.equal(fromEmail.status, 'pending_confirmation');
    const tainted = await h.app.gateway.invoke('travel_checklist_done', { itemId: cl.id, done: false }, { agent: 'travel', origin: 'user', tainted: true });
    assert.equal(tainted.status, 'pending_confirmation');
    const t2 = await h.app.gateway.invoke('travel_trip_create', lisbon({ name: 'From an email' }), { agent: 'travel', origin: 'email' });
    assert.equal(t2.status, 'pending_confirmation');
    assert.equal(h.app.gateway.listConfirmations('pending').find((c) => c.tool === 'travel_trip_create')!.perm_class, 'CONFIRM');
  } finally { h.cleanup(); }
});

// ---------- private data ----------

test('passport expiry is visible to Travel only; Agent 1 never sees it', async () => {
  const h = await world();
  try {
    h.app.context.setActive({ namespace: 'travel', key: 'passport_expiry', value: '2031-06-01', decidedBy: 'owner' });
    h.app.context.setActive({ namespace: 'travel', key: 'passport_country', value: 'United States', decidedBy: 'owner' });
    const t = await assembleContext('travel', { context: h.app.context, memory: h.app.memory, now: h.clock.now(), defaultTimezone: TZ });
    assert.equal(t.preferences['travel.passport_expiry'], '2031-06-01');
    const s = await assembleContext('schedule', { context: h.app.context, memory: h.app.memory, now: h.clock.now(), defaultTimezone: TZ });
    assert.doesNotMatch(JSON.stringify(s), /2031-06-01|United States|passport/);
    assert.throws(() => h.app.context.setActive({ namespace: 'travel', key: 'passport_expiry', value: 'soon', decidedBy: 'owner' }), /date/);
    const prop = await h.app.gateway.invoke('context_propose_update', { namespace: 'scheduling', key: 'buffer_minutes', value: 5 }, TRAVEL);
    assert.notEqual(prop.status, 'ok', 'Travel cannot propose changes to scheduling preferences');
  } finally { h.cleanup(); }
});

test('the departure plan uses your buffers and never invents drive time', async () => {
  const h = await world();
  try {
    const id = await trip(h);
    await doIt(h, 'travel_segment_add', outbound(id));
    h.app.context.setActive({ namespace: 'travel', key: 'airport_buffer_international_min', value: 200, decidedBy: 'owner' });
    const r = (await h.app.gateway.invoke('travel_departure_plan', { tripId: id }, TRAVEL)) as { result: { flights: { bufferMinutes: number; leaveHomeBy: string | null; beAtAirportBy: string }[]; note: string } };
    assert.equal(r.result.flights[0]!.bufferMinutes, 200);
    assert.equal(r.result.flights[0]!.leaveHomeBy, null);
    const r2 = (await h.app.gateway.invoke('travel_departure_plan', { tripId: id, driveMinutes: 45 }, TRAVEL)) as { result: { flights: { leaveHomeBy: string }[] } };
    assert.ok(r2.result.flights[0]!.leaveHomeBy);
  } finally { h.cleanup(); }
});

// ---------- undo ----------

test('"undo" removes a trip the Hub just added, along with its away period', async () => {
  const h = await world();
  try {
    await trip(h);
    const p = planUndo(h.app)!;
    assert.equal(p.possible, true);
    assert.match(p.human, /remove the trip/);
    await performUndo(h.app, p.auditId);
    assert.equal(h.app.travel.listTrips({ includeFinished: true }).length, 0);
    assert.equal(h.app.context.listFacts({ status: 'active', zone: 'state' }).filter((f) => f.key.startsWith('away:')).length, 0);
  } finally { h.cleanup(); }
});

test('"undo" puts a changed trip and a changed part back', async () => {
  const h = await world();
  try {
    const id = await trip(h);
    await doIt(h, 'travel_trip_update', { tripId: id, name: 'Wrong name', startDate: '2026-11-12' });
    await performUndo(h.app, planUndo(h.app)!.auditId);
    assert.equal(h.app.travel.getTrip(id).name, 'Lisbon in November');
    assert.equal(h.app.travel.getTrip(id).start_date, '2026-11-10');
    const s = (await doIt(h, 'travel_segment_add', stay(id))).result.result.segment.id as string;
    await doIt(h, 'travel_segment_update', { segmentId: s, title: 'Other hotel' });
    await performUndo(h.app, planUndo(h.app)!.auditId);
    assert.equal(h.app.travel.getSegment(s).title, 'Hotel Avenida');
  } finally { h.cleanup(); }
});

// ---------- talking to it ----------

test('travel requests go to the Travel agent, everyday scheduling stays with Agent 1', () => {
  assert.equal(labelIntent('Plan a trip to Lisbon in November'), 'travel');
  assert.equal(labelIntent('Is my passport still valid for this?'), 'travel');
  assert.equal(labelIntent('What flights do I have booked?'), 'travel');
  assert.equal(labelIntent('Remind me to renew my passport'), 'task');
  assert.equal(labelIntent('Put dinner with Maya on Thursday at 7'), 'schedule');
  assert.equal(labelIntent("What's my day look like?"), 'planning');
  assert.equal(labelIntent('Remind me to call the plumber Friday'), 'task');
});

test('chat: a trip request runs as the Travel agent with its own tools, and still waits for approval', async () => {
  const h = await world();
  try {
    const seen: { system: string; tools: string[] }[] = [];
    const model = new ScriptedModel([
      (req) => { seen.push({ system: req.system, tools: req.tools.map((t) => t.name) }); return [toolUse('travel_trip_create', lisbon())]; },
      [text('I have proposed the trip. It is waiting for your approval in Waiting for you.')],
    ]);
    const { orchestrator } = makeOrchestrator(h.app, model);
    const reply = await orchestrator.handle('Plan a trip to Lisbon Nov 10 to 17, it is booked');
    assert.equal(reply.agent, 'travel');
    assert.equal(reply.result!.pendingConfirmations.length, 1);
    assert.match(seen[0]!.system, /Travel Manager/);
    assert.equal(seen[0]!.tools.includes('calendar_create_event'), false);
    assert.ok(seen[0]!.tools.includes('travel_trip_create'));
    assert.equal(h.app.travel.listTrips().length, 0, 'not created yet');
    assert.deepEqual(reply.result!.violations, []);
    assert.ok(h.app.db.prepare("SELECT 1 FROM audit_log WHERE agent='travel' AND tool='travel_trip_create'").get());
    // and a made-up tool, or one from the other agent, is refused
    const model2 = new ScriptedModel([
      [toolUse('calendar_create_event', { title: 'x', start: '2026-11-10T10:00', end: '2026-11-10T11:00' })],
      [text('Could not do that.')],
    ]);
    const r2 = await makeOrchestrator(h.app, model2).orchestrator.handle('Book a flight to Lisbon');
    assert.equal(r2.result!.trace[0]!.status, 'not_allowed');
  } finally { h.cleanup(); }
});

test('chat: "when did I go to ..." questions go to the Travel agent, which is told to look at finished trips', async () => {
  const h = await world();
  try {
    for (const q of ['when did I go to conowingo', 'Where have I been this year?', 'when was my last trip', 'How many trips did I take', 'when did we visit Lisbon']) assert.equal(labelIntent(q), 'travel', q);
    assert.equal(labelIntent('when did I last sleep well'), 'health');
    assert.equal(labelIntent('when can I take a long photo walk this weekend?'), 'planning');
    await doIt(h, 'travel_trip_create', { name: 'Bald Eagle Photography', status: 'done', startDate: '2026-10-01', endDate: '2026-10-01', destination: 'Conowingo Dam, MD' });
    const seen: { system: string; tools: string[] }[] = [];
    const model = new ScriptedModel([
      (req) => { seen.push({ system: req.system, tools: req.tools.map((t) => t.name) }); return [toolUse('travel_trips_list', { includeFinished: true })]; },
      (req) => { assert.match(JSON.stringify(req.messages.at(-1)), /Conowingo Dam/); return [text('You went to Conowingo Dam, MD on 2026-10-01 (Bald Eagle Photography).')]; },
    ]);
    const r = await makeOrchestrator(h.app, model).orchestrator.handle('when did I go to conowingo');
    assert.equal(r.agent, 'travel');
    assert.match(seen[0]!.system, /asks about the PAST/);
    assert.match(seen[0]!.system, /includeFinished true/);
    assert.ok(seen[0]!.tools.includes('travel_trips_list'));
    assert.match(r.result!.final, /Conowingo Dam/);
    // an ordinary travel question carries no past-tense instruction
    const m2 = new ScriptedModel([(req) => { seen.push({ system: req.system, tools: [] }); return [text('ok')]; }]);
    await makeOrchestrator(h.app, m2).orchestrator.handle('When should I leave for the airport?');
    assert.doesNotMatch(seen[1]!.system, /asks about the PAST/);
  } finally { h.cleanup(); }
});

test('itinerary: days, nights, countdown, and the next trip for the home screen', async () => {
  const h = await world();
  try {
    const id = await trip(h);
    await doIt(h, 'travel_segment_add', outbound(id));
    await doIt(h, 'travel_segment_add', stay(id));
    const it = h.app.travel.itinerary(id);
    assert.equal(it.nights, 7);
    assert.equal(it.countdownDays, 39);
    assert.equal(it.days[0]!.date, '2026-11-10');
    assert.equal(it.days.at(-1)!.date, '2026-11-17');
    assert.ok(it.days.find((d) => d.date === '2026-11-13')!.sleepingAt, 'a place to sleep every night');
    assert.equal(it.issues.some((i) => i.code === 'lodging_gap'), false, 'the first night is on the overnight flight; the rest are covered');
    assert.equal(it.issues.some((i) => i.code === 'no_return'), true);
    const n = h.app.travel.nextUp()!;
    assert.equal(n.daysAway, 39);
    assert.equal(n.underway, false);
  } finally { h.cleanup(); }
});

test('documents: one recovery key opens them, backups copy the encrypted files, exports are readable, and a wipe erases them', async () => {
  const h = await world();
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-docs-'));
  try {
    const content = Buffer.from('TICKET CONTENT');
    const d = h.app.documents.add({ name: 'Ticket', kind: 'ticket', fileName: 'ticket.pdf', bytes: content }, 'owner');
    // the same recovery key (the backup key) opens it from a fresh service; a different key does not
    const again = new DocumentService(h.app.db, h.clock, h.app.config.dataDir, h.secrets);
    assert.deepEqual(again.read(d.id).bytes, content);
    const stranger = new DocumentService(h.app.db, h.clock, h.app.config.dataDir, new MemorySecretStore());
    assert.throws(() => stranger.read(d.id), /could not be opened/);
    // backup: encrypted copy, copied once
    const backup = path.join(outer, 'backup');
    assert.equal(h.app.documents.backupTo(backup).copied, 1);
    assert.equal(h.app.documents.backupTo(backup).copied, 0);
    const copied = fs.readFileSync(path.join(backup, 'documents', fs.readdirSync(path.join(backup, 'documents'))[0]!));
    assert.equal(copied.includes(content), false, 'the backup copy is still encrypted');
    // export: readable
    const exp = exportEverything(h.app.db, path.join(outer, 'export'), h.clock, h.app.context, h.app.memory, h.app.documents);
    const exported = fs.readdirSync(path.join(exp, 'documents'));
    assert.equal(exported.length, 1);
    assert.deepEqual(fs.readFileSync(path.join(exp, 'documents', exported[0]!)), content);
    assert.match(fs.readFileSync(path.join(exp, 'README.md'), 'utf8'), /decrypted for you/);
    assert.ok(fs.existsSync(path.join(exp, 'trips.json')), 'trips are exported too');
    // wipe: the documents folder goes (after an export was made)
    const steps = await revokeAll(h.app, { wipe: true, exportParent: path.join(outer, 'wipe-export') });
    assert.ok(steps.some((x) => x.step === 'Wipe the database' && x.done));
    assert.equal(fs.existsSync(path.join(h.app.config.dataDir, 'documents')), false);
    assert.equal(fs.readdirSync(path.join(outer, 'wipe-export', fs.readdirSync(path.join(outer, 'wipe-export'))[0]!, 'documents')).length, 1, 'but a readable copy is in the export');
  } finally { fs.rmSync(outer, { recursive: true, force: true }); h.cleanup(); }
});
