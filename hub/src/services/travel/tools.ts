import crypto from 'node:crypto';
import { recordHandshake } from '../../core/handshake.ts';
import type { ToolEnv, ToolRegistry, ToolContext } from '../../core/permissions/registry.ts';
import { formatLocal } from '../../core/time.ts';
import type { ConflictService } from '../schedule/conflicts.ts';
import type { SweepService } from '../schedule/sweeps.ts';
import type { DocumentService } from '../documents/service.ts';
import type { EmailService } from '../email/service.ts';
import { tzForPlace } from './airports.ts';
import type { SegmentInput, SegmentRow, TravelService, TripInput, TripRow } from './service.ts';

const tv = (e: ToolEnv): TravelService => e.travel as TravelService;
const docs = (e: ToolEnv): DocumentService => e.documents as DocumentService;
const digest = (v: unknown): string => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 24);
const TRIP_FIELDS = ['name', 'status', 'startDate', 'endDate', 'destination', 'international', 'travelers', 'notes'];
const SEG_FIELDS = ['kind', 'title', 'start', 'startTz', 'end', 'endTz', 'from', 'to', 'carrier', 'number', 'confirmation', 'status', 'notes'];

function unknownFields(a: object, allowed: string[], extra: string[] = []): string | null {
  for (const k of Object.keys(a)) if (!allowed.includes(k) && !extra.includes(k)) return `Unknown field "${k}".`;
  return null;
}

/** Same words everywhere for "what happens to your schedule". */
function awayNote(t: { status: string; startDate: string | null; endDate: string | null }): string {
  return ['booked', 'active'].includes(t.status) && t.startDate && t.endDate
    ? ` This also marks you as away ${t.startDate} to ${t.endDate}, so the Schedule agent stops planning at-home items then and lists anything that clashes (nothing is moved or cancelled).`
    : ' It does not change your schedule; only booked trips mark you as away.';
}

/** After a trip changes, keep the away period in step, tell the Orchestrator, and list what clashes (never changing any of it). */
async function afterTripChange(e: ToolEnv, ctx: ToolContext, tripId: string): Promise<Record<string, unknown>> {
  const r = tv(e).syncAway(tripId);
  if (r.change === 'none') return r.skippedBecause ? { away: r.skippedBecause } : {};
  e.db.prepare('INSERT INTO agent_messages (id, from_agent, to_agents, type, subject, payload, privacy_tags, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(crypto.randomUUID(), ctx.agent, '["orchestrator","schedule"]', 'FYI', r.change === 'cleared' ? 'away_period_ended' : 'away_period', JSON.stringify({ id: r.key, from: r.from ?? null, to: r.to ?? null, source: 'travel' }), '["general"]', e.clock.now().toISOString());
  if (r.change === 'cleared') return { away: 'The away period for this trip was ended.' };
  const endDate = tv(e).getTrip(tripId).end_date ?? r.to ?? null;
  const daysOut = endDate ? Math.round((Date.parse(endDate) - Date.parse(tv(e).today())) / 86400_000) + 2 : 31;
  const scan = await (e.conflicts as ConflictService).scan(Math.min(Math.max(daysOut, 31), 400));
  const clashes = scan.conflicts.filter((c) => c.type === 'away_conflict' && c.dedupeKey.startsWith(`${r.key}:`));
  await (e.sweeps as SweepService | undefined)?.conflictSweep();
  return {
    away: `Marked away ${r.from} to ${r.to}.`,
    clashes: clashes.slice(0, 10).map((c) => ({ summary: c.summary, options: c.options.map((o) => o.label) })),
    clashNote: clashes.length ? `${clashes.length} item${clashes.length === 1 ? '' : 's'} overlap this trip. Nothing has been changed.` : 'Nothing on your calendar or tasks overlaps this trip.',
  };
}

/** The kinds of stored file that are travel business. The other kinds belong to Personal Admin. */
const TRAVEL_DOC_KINDS = new Set(['passport', 'visa', 'ticket', 'confirmation', 'insurance', 'id', 'other']);

export function registerTravelTools(registry: ToolRegistry): void {
  // ---------- reading ----------
  registry.register<{ includeFinished?: boolean }>({
    name: 'travel_trips_list',
    description: 'Your trips (ideas, planned, booked, under way). Pass includeFinished to also see done and cancelled ones.',
    permClass: 'READ',
    handler: (a, _c, e) => {
      const trips = tv(e).listTrips({ includeFinished: Boolean(a.includeFinished) }).map((t) => tv(e).presentTrip(t));
      return { result: { trips, count: trips.length, today: tv(e).today() }, accessed: [{ source: 'trips', count: trips.length }] };
    },
  });

  registry.register<{ tripId: string }>({
    name: 'travel_trip_get',
    description: 'One trip laid out day by day with every part, the problems found (tight connections, nights with no stay, passport validity, overlaps), the checklist and documents. Booking references are never included.',
    permClass: 'READ',
    handler: (a, _c, e) => {
      const it = tv(e).itinerary(String(a.tripId));
      // The handshake with Home: what falls due at the house while you are away (titles, dates and counts only).
      const t = tv(e).getTrip(String(a.tripId));
      const home = t.start_date && t.end_date && !['done', 'cancelled'].includes(t.status) ? tv(e).homeImpact?.(t.start_date, t.end_date) ?? null : null;
      if (home && (home.maintenance.length || home.deliveries.length || home.chores || home.overdueNow)) recordHandshake(e.db, e.clock, 'home.away_impact', 'Showed what falls due at home while the trip is on.');
      return { result: { ...it, homeWhileAway: home }, accessed: [{ source: 'trips', count: 1 }] };
    },
  });

  registry.register<{ tripId: string; driveMinutes?: number }>({
    name: 'travel_departure_plan',
    description: 'For each upcoming flight of a trip: when to be at the airport and, if you give the drive time, when to leave home. Uses your airport-buffer preferences. No maps or live traffic are used.',
    permClass: 'READ',
    handler: (a, _c, e) => {
      const t = tv(e).getTrip(String(a.tripId));
      const drive = Math.min(Math.max(Number(a.driveMinutes ?? 0) || 0, 0), 600);
      const buf = (kind: 'domestic' | 'international'): number => (e.context as { value<T>(n: string, k: string): T | undefined }).value<number>('travel', `airport_buffer_${kind}_min`) ?? (kind === 'domestic' ? 120 : 180);
      const flights = tv(e).segments(t.id).filter((s) => s.kind === 'flight' && s.status !== 'cancelled' && s.start_utc > e.clock.now().toISOString());
      const home = tv(e).homeTz();
      return {
        result: {
          flights: flights.map((f) => {
            const international = Boolean(t.international);
            const before = buf(international ? 'international' : 'domestic');
            const at = new Date(Date.parse(f.start_utc) - before * 60_000).toISOString();
            const leave = drive ? new Date(Date.parse(at) - drive * 60_000).toISOString() : null;
            return { flight: f.title, departs: formatLocal(f.start_utc, f.start_tz), beAtAirportBy: formatLocal(at, f.start_tz), bufferMinutes: before, leaveHomeBy: leave ? formatLocal(leave, home) : null };
          }),
          note: 'Estimates from your buffer preferences. Check the airline for check-in and bag-drop deadlines, and allow for traffic.',
        },
      };
    },
  });

  registry.register<{ tripId?: string; kind?: string }>({
    name: 'documents_list',
    description: 'The documents stored for you (name, kind, expiry date, which trip). Only the details are shown; file contents are never given to the assistant.',
    permClass: 'READ',
    handler: (a, c, e) => {
      // Paperwork kept by Personal Admin (warranties, receipts, manuals...) is not travel business: the Travel agent does not see it.
      const list = docs(e).list({ tripId: a.tripId, kind: a.kind as never }).filter((d) => c.agent !== 'travel' || TRAVEL_DOC_KINDS.has(d.kind));
      return { result: { documents: list.map((d) => ({ id: d.id, name: d.name, kind: d.kind, expiresOn: d.expires_on, tripId: d.trip_id, addedAt: d.created_at })), count: list.length }, accessed: [{ source: 'documents', count: list.length }] };
    },
  });

  registry.register<{ days?: number }>({
    name: 'documents_expiring',
    description: 'Stored documents (passport, visa, insurance, ID) that expire within the next N days (default 180) or already have.',
    permClass: 'READ',
    handler: (a, c, e) => {
      const days = Math.min(Math.max(Math.round(a.days ?? 180), 1), 1500);
      const list = docs(e).expiring(days, tv(e).today()).filter((d) => c.agent !== 'travel' || TRAVEL_DOC_KINDS.has(d.kind));
      return { result: { documents: list.map((d) => ({ id: d.id, name: d.name, kind: d.kind, expiresOn: d.expires_on })), count: list.length } };
    },
  });

  registry.register<{ reviewItemId: string }>({
    name: 'travel_import_from_review',
    description: 'Turn a travel item found in your email (held in the Review Queue) into a DRAFT trip part with what is missing listed. Changes nothing. The text came from an email: verify it against your booking.',
    permClass: 'PREPARE',
    untrustedOutput: true,
    handler: (a, _c, e) => {
      const it = (e.email as EmailService).queue('open').concat((e.email as EmailService).queue('handed_off')).find((x) => x.id === a.reviewItemId);
      if (!it) throw new Error('That Review Queue item was not found.');
      if (it.kind !== 'confirmation' || it.subtype !== 'travel') throw new Error('That item is not a travel confirmation.');
      if (it.suspicious) throw new Error('That email looked suspicious, so nothing is drafted from it. Look at it yourself first.');
      const text = `${it.fields.title} ${it.fields.place ?? ''}`.toLowerCase();
      const kind = /\b(flight|boarding|airline|airways|departure|arrival)\b/.test(text) ? 'flight' : /\b(hotel|resort|inn|stay|airbnb|check-?in|check-?out|lodg)/.test(text) ? 'lodging' : /\b(train|rail|rental car|car rental|bus|ferry|shuttle|transfer)\b/.test(text) ? 'ground' : 'other';
      const f = it.fields;
      const draft: Partial<SegmentInput> = { kind, title: f.title.slice(0, 120), ...(f.date && f.time ? { start: `${f.date}T${f.time}` } : {}), ...(f.date && f.endTime ? { end: `${f.date}T${f.endTime}` } : {}), ...(f.place ? { to: f.place } : {}) };
      const missing: string[] = [];
      if (!draft.start) missing.push('start (date and time)');
      if (kind === 'flight') { if (!draft.end) missing.push('end (arrival time)'); missing.push('from and to airports (so the time zones are right)'); }
      if (kind === 'lodging' && !draft.end) missing.push('end (check-out)');
      return {
        result: { draft, missing, sourceRef: `review_queue:${it.id}`, evidence: f.evidence.slice(0, 200), notice: 'Derived from an email: third-party data. Confirm the details with the owner before adding.' },
        accessed: [{ source: 'review_queue', count: 1 }],
      };
    },
  });

  // ---------- trips ----------
  interface TripArgs extends TripInput { tripId?: string }
  registry.register<TripInput>({
    name: 'travel_trip_create',
    description: 'Create a trip (name, optional dates, destination, status idea/planning/booked). A booked trip with dates also marks you as away for those days. Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => unknownFields(a, TRIP_FIELDS) ?? ((): string | null => { try { tv(e).checkTrip(a); return null; } catch (x) { return (x as Error).message; } })(),
    describe: (a, e) => {
      const c = tv(e).checkTrip(a);
      return { human: `Add the trip "${c.name}"${c.destination ? ` to ${c.destination}` : ''}${c.startDate ? `, ${c.startDate} to ${c.endDate}` : ' (no dates yet)'}, status ${c.status}${c.international ? ', international' : ''}.${awayNote(c)} No one is contacted.`, affectedParties: [], undoable: true };
    },
    auditView: (a) => ({ name: a.name, status: a.status, startDate: a.startDate, endDate: a.endDate }),
    handler: async (a, ctx, e) => {
      const t = tv(e).createTrip(a, ctx.agent === 'travel' ? 'assistant' : 'owner');
      const extra = await afterTripChange(e, ctx, t.id);
      return { result: { trip: tv(e).presentTrip(t), ...extra, next: 'Add flights, stays and plans with travel_segment_add.' }, target: [t.id], undoInfo: { deleteTrip: t.id } };
    },
  });

  registry.register<TripArgs>({
    name: 'travel_trip_update',
    description: 'Change a trip: rename, change dates, destination, travelers, notes, or status (idea, planning, booked, active, done, cancelled). Keeps the away period in step. Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => {
      if (!a.tripId) return 'tripId is required.';
      const bad = unknownFields(a, TRIP_FIELDS, ['tripId']);
      if (bad) return bad;
      try { const t = tv(e).getTrip(a.tripId); if (t.status === 'cancelled' && a.status === undefined) return 'That trip is cancelled. Set a new status to bring it back.'; tv(e).checkTrip(a, t); return null; } catch (x) { return (x as Error).message; }
    },
    describe: (a, e) => {
      const t = tv(e).getTrip(a.tripId!);
      const c = tv(e).checkTrip(a, t);
      const changes: string[] = [];
      if (c.name !== t.name) changes.push(`rename to "${c.name}"`);
      if (c.status !== t.status) changes.push(`status ${t.status} → ${c.status}`);
      if (c.startDate !== t.start_date || c.endDate !== t.end_date) changes.push(`dates ${t.start_date ?? 'none'}–${t.end_date ?? 'none'} → ${c.startDate ?? 'none'}–${c.endDate ?? 'none'}`);
      if (c.destination !== t.destination) changes.push(`destination "${c.destination ?? ''}"`);
      if (c.international !== Boolean(t.international)) changes.push(c.international ? 'mark international' : 'mark not international');
      if (JSON.stringify(c.travelers) !== t.travelers) changes.push('travelers');
      if (c.notes !== t.notes) changes.push('notes');
      return { human: `Update the trip "${t.name}": ${changes.join('; ') || 'no change'}.${awayNote(c)} Calendar events already made for it are not changed until you ask to update the calendar.`, affectedParties: [], undoable: true };
    },
    fingerprint: (a, e) => tv(e).stamp(a.tripId!),
    auditView: (a) => ({ tripId: a.tripId, status: a.status, startDate: a.startDate, endDate: a.endDate }),
    handler: async (a, ctx, e) => {
      const before = tv(e).getTrip(a.tripId!);
      const { tripId, ...patch } = a;
      const t = tv(e).updateTrip(tripId!, patch);
      const extra = await afterTripChange(e, ctx, t.id);
      return { result: { trip: tv(e).presentTrip(t), ...extra }, target: [t.id], undoInfo: { restoreTrip: before } };
    },
  });

  registry.register<{ tripId: string }>({
    name: 'travel_trip_cancel',
    description: 'Cancel a trip: marks it cancelled, ends its away period and removes the Hub-calendar events the Hub made for it. It does not cancel any real booking; that is done with the airline or hotel. Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => { try { const t = tv(e).getTrip(a.tripId); return t.status === 'cancelled' ? 'That trip is already cancelled.' : null; } catch (x) { return (x as Error).message; } },
    describe: (a, e) => ({ human: `Cancel the trip "${tv(e).getTrip(a.tripId).name}" in the Hub: mark it cancelled, end its away period, and remove the Hub-calendar events the Hub made for it. This does NOT cancel any flight or hotel; do that with the airline or hotel yourself. Nothing is sent to anyone.`, affectedParties: [], undoable: false }),
    fingerprint: (a, e) => tv(e).stamp(a.tripId),
    handler: async (a, ctx, e) => {
      tv(e).updateTrip(a.tripId, { status: 'cancelled' });
      const cal = await tv(e).syncCalendar(a.tripId);
      const extra = await afterTripChange(e, ctx, a.tripId);
      return { result: { cancelled: a.tripId, calendarEventsRemoved: cal.removed, ...extra, reminder: 'Remember to cancel real bookings with the airline or hotel.' }, target: [a.tripId] };
    },
  });

  registry.register<{ tripId: string }>({
    name: 'travel_trip_delete',
    description: 'Delete a trip and everything in it (parts, checklist), remove its Hub-calendar events and end its away period. Documents stay stored, unlinked. Always needs your approval.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => { try { tv(e).getTrip(a.tripId); return null; } catch (x) { return (x as Error).message; } },
    describe: (a, e) => {
      const t = tv(e).getTrip(a.tripId);
      return { human: `DELETE the trip "${t.name}" with its ${tv(e).segments(t.id).length} parts and checklist, and remove the Hub-calendar events the Hub made for it. Your stored documents are kept. This cannot be undone.`, affectedParties: [], undoable: false };
    },
    fingerprint: (a, e) => tv(e).stamp(a.tripId),
    handler: async (a, ctx, e) => {
      const t = tv(e).getTrip(a.tripId);
      const r = await tv(e).deleteTrip(a.tripId);
      e.db.prepare('INSERT INTO agent_messages (id, from_agent, to_agents, type, subject, payload, privacy_tags, created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(crypto.randomUUID(), ctx.agent, '["orchestrator","schedule"]', 'FYI', 'away_period_ended', JSON.stringify({ id: tv(e).awayKey(t), source: 'travel' }), '["general"]', e.clock.now().toISOString());
      return { result: { deleted: t.name, calendarEventsRemoved: r.eventsRemoved }, target: [a.tripId] };
    },
  });

  // ---------- parts of a trip ----------
  interface SegArgs extends SegmentInput { tripId?: string; segmentId?: string; sourceRef?: string }
  const segSummary = (s: SegmentRow, e: ToolEnv): string => `${s.kind} "${s.title}" ${formatLocal(s.start_utc, s.start_tz)} (${s.start_tz})${s.end_utc ? ` to ${formatLocal(s.end_utc, s.end_tz ?? s.start_tz)} (${s.end_tz})` : ''}${s.from_place || s.to_place ? `, ${[s.from_place, s.to_place].filter(Boolean).join(' → ')}` : ''}`;
  void segSummary;

  registry.register<SegArgs>({
    name: 'travel_segment_add',
    description: 'Add a flight, stay, ground transport, or activity to a trip. Times are LOCAL to where they happen (e.g. 2027-02-08T19:30); airport codes in from/to supply the time zones. A booking reference can be saved but is never shown to the assistant or put in alerts. Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => {
      if (!a.tripId) return 'tripId is required.';
      const bad = unknownFields(a, SEG_FIELDS, ['tripId', 'sourceRef']);
      if (bad) return bad;
      if (a.sourceRef !== undefined && !/^review_queue:[0-9a-f-]{36}$/.test(String(a.sourceRef))) return 'sourceRef must be a Review Queue reference.';
      try { tv(e).getTrip(a.tripId); tv(e).checkSegment(a); return null; } catch (x) { return (x as Error).message; }
    },
    describe: (a, e) => {
      const t = tv(e).getTrip(a.tripId!);
      const { row, assumptions } = tv(e).checkSegment(a);
      const when = `${formatLocal(row.start_utc, row.start_tz)} (${row.start_tz})${row.end_utc ? ` to ${formatLocal(row.end_utc, row.end_tz ?? row.start_tz)} (${row.end_tz})` : ''}`;
      return { human: `Add to "${t.name}": ${row.kind} "${row.title}", ${when}${row.from_place || row.to_place ? `, ${[row.from_place, row.to_place].filter(Boolean).join(' → ')}` : ''}, marked ${row.status}${row.confirmation ? ', with a booking reference saved' : ''}.${assumptions.length ? ' Note: ' + assumptions.join(' ') : ''} Nothing is booked or sent; this only records it in the Hub.${a.sourceRef ? ' The email it came from is marked as handled.' : ''}`, affectedParties: [], undoable: true };
    },
    fingerprint: (a, e) => tv(e).stamp(a.tripId!),
    auditView: (a) => ({ tripId: a.tripId, kind: a.kind, title: a.title, start: a.start, status: a.status }),
    handler: async (a, ctx, e) => {
      const { tripId, sourceRef, ...input } = a;
      const r = tv(e).addSegment(tripId!, input as SegmentInput, ctx.agent === 'travel' ? 'assistant' : 'owner', sourceRef ? { kind: 'email', ref: sourceRef } : { kind: 'owner' });
      if (sourceRef) { try { (e.email as EmailService).hold(sourceRef.split(':')[1]!, 'travel'); } catch { /* already handled */ } }
      const issues = tv(e).issues(tripId!);
      return { result: { segment: tv(e).presentSegment(r.segment), assumptions: r.assumptions, issuesNow: issues.filter((i) => i.severity !== 'info').slice(0, 6) }, target: [r.segment.id], undoInfo: { deleteSegment: r.segment.id } };
    },
  });

  registry.register<SegArgs>({
    name: 'travel_segment_update',
    description: 'Change a part of a trip (times, places, title, status planned/booked/cancelled, booking reference). Needs your approval. Calendar events already made are updated only when you ask to update the calendar.',
    permClass: 'CONFIRM',
    validate: (a, e) => {
      if (!a.segmentId) return 'segmentId is required.';
      const bad = unknownFields(a, SEG_FIELDS, ['segmentId']);
      if (bad) return bad;
      try { const s = tv(e).getSegment(a.segmentId); tv(e).checkSegment({ ...a, kind: a.kind ?? s.kind } as SegmentInput, s); return null; } catch (x) { return (x as Error).message; }
    },
    describe: (a, e) => {
      const s = tv(e).getSegment(a.segmentId!);
      const { row, assumptions } = tv(e).checkSegment({ ...a, kind: a.kind ?? s.kind } as SegmentInput, s);
      return { human: `Change ${s.kind} "${s.title}" to: "${row.title}", ${formatLocal(row.start_utc, row.start_tz)} (${row.start_tz})${row.end_utc ? ` to ${formatLocal(row.end_utc, row.end_tz ?? row.start_tz)}` : ''}, status ${row.status}.${assumptions.length ? ' Note: ' + assumptions.join(' ') : ''} Nothing is booked, changed with the airline/hotel, or sent.`, affectedParties: [], undoable: true };
    },
    fingerprint: (a, e) => digest(tv(e).getSegment(a.segmentId!)),
    auditView: (a) => ({ segmentId: a.segmentId, title: a.title, start: a.start, status: a.status }),
    handler: (a, _c, e) => {
      const before = tv(e).getSegment(a.segmentId!);
      const { segmentId, ...patch } = a;
      const r = tv(e).updateSegment(segmentId!, { ...patch, kind: patch.kind ?? before.kind } as SegmentInput);
      return { result: { segment: tv(e).presentSegment(r.segment), assumptions: r.assumptions, issuesNow: tv(e).issues(before.trip_id).filter((i) => i.severity !== 'info').slice(0, 6) }, target: [segmentId], undoInfo: { restoreSegment: before } };
    },
  });

  registry.register<{ segmentId: string }>({
    name: 'travel_segment_remove',
    description: 'Remove a part of a trip from the Hub (and the Hub-calendar event the Hub made for it). It does not cancel the real booking. Always needs your approval.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => { try { tv(e).getSegment(a.segmentId); return null; } catch (x) { return (x as Error).message; } },
    describe: (a, e) => { const s = tv(e).getSegment(a.segmentId); return { human: `Remove ${s.kind} "${s.title}" (${formatLocal(s.start_utc, s.start_tz)}) from the trip record, and its Hub-calendar event if the Hub made one. This does NOT cancel the real booking.`, affectedParties: [], undoable: false }; },
    fingerprint: (a, e) => digest(tv(e).getSegment(a.segmentId)),
    handler: async (a, _c, e) => {
      const s = tv(e).getSegment(a.segmentId);
      tv(e).cancelSegment(a.segmentId);
      await tv(e).syncCalendar(s.trip_id);
      tv(e).deleteSegment(a.segmentId);
      return { result: { removed: s.title }, target: [a.segmentId] };
    },
  });

  // ---------- calendar and checklist ----------
  registry.register<{ tripId: string }>({
    name: 'travel_calendar_sync',
    description: 'Put the trip on your Hub calendar: one all-day banner for the whole trip and one timed event per flight, stay, transport or activity; update ones already made; remove ones for cancelled parts. Only the Hub calendar is touched; booking references are not written to it. Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => { try { tv(e).getTrip(a.tripId); return null; } catch (x) { return (x as Error).message; } },
    describe: (a, e) => {
      const t = tv(e).getTrip(a.tripId);
      const segs = tv(e).segments(t.id);
      const toMake = segs.filter((s) => s.status !== 'cancelled' && !s.event_ref).length + (t.start_date && !t.banner_ref ? 1 : 0);
      return { human: `Sync "${t.name}" with your Hub calendar: about ${toMake} event${toMake === 1 ? '' : 's'} to add, plus updates for ones already there and removal for cancelled parts. No one is invited or notified.`, affectedParties: [], undoable: false };
    },
    fingerprint: (a, e) => tv(e).stamp(a.tripId),
    handler: async (a, _c, e) => {
      const r = await tv(e).syncCalendar(a.tripId);
      return { result: { ...r, note: 'Events are on your Hub calendar and will show on your phone.' }, target: [a.tripId] };
    },
  });

  interface ChecklistArgs { tripId: string; useTemplate?: boolean; items?: { title: string; category?: string; dueDate?: string | null }[]; asTasks?: boolean }
  registry.register<ChecklistArgs>({
    name: 'travel_checklist_add',
    description: 'Add preparation items to a trip: either the standard checklist for this trip (useTemplate) and/or your own items. With asTasks they also become Reminders tasks due before you leave. The standard list never states visa or entry rules; it tells you to check the official source. Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => {
      if (!a.tripId) return 'tripId is required.';
      const bad = unknownFields(a, ['tripId', 'useTemplate', 'items', 'asTasks']);
      if (bad) return bad;
      if (!a.useTemplate && !(Array.isArray(a.items) && a.items.length)) return 'Give items, or set useTemplate to true.';
      if (a.items && (!Array.isArray(a.items) || a.items.length > 40 || a.items.some((i) => !i || typeof i.title !== 'string' || !i.title.trim() || i.title.length > 160))) return 'items must be up to 40 entries with a title of up to 160 characters.';
      try { tv(e).getTrip(a.tripId); return null; } catch (x) { return (x as Error).message; }
    },
    describe: (a, e) => {
      const t = tv(e).getTrip(a.tripId);
      const n = (a.useTemplate ? tv(e).checklistPlan(t.id).length : 0) + (a.items?.length ?? 0);
      return { human: `Add ${n} preparation item${n === 1 ? '' : 's'} to "${t.name}"${a.asTasks ? ` and create a matching Reminders task for each in your Hub Inbox, due before you leave` : ''}. No one is contacted.`, affectedParties: [], undoable: false };
    },
    fingerprint: (a, e) => digest([tv(e).stamp(a.tripId), a.useTemplate ? tv(e).checklistPlan(a.tripId).map((i) => i.autoKey) : null]),
    auditView: (a) => ({ tripId: a.tripId, useTemplate: Boolean(a.useTemplate), custom: a.items?.length ?? 0, asTasks: Boolean(a.asTasks) }),
    handler: async (a, _c, e) => {
      const list = [...(a.useTemplate ? tv(e).checklistPlan(a.tripId) : []), ...(a.items ?? [])];
      const r = await tv(e).addChecklist(a.tripId, list, Boolean(a.asTasks));
      return { result: r, target: [a.tripId] };
    },
  });

  registry.register<{ itemId: string; done: boolean }>({
    name: 'travel_checklist_done',
    description: 'Tick or untick an item on a trip checklist (only the Hub checklist; a matching Reminders task is not changed). Can be allowed automatically.',
    permClass: 'CONFIRM',
    standingEligible: true,
    scopeFacts: () => ({ area: 'trip_checklist' }),
    validate: (a, e) => { const r = e.db.prepare('SELECT 1 FROM trip_checklist WHERE id = ?').get(String(a.itemId)); return r ? (typeof a.done === 'boolean' ? null : 'done must be true or false.') : 'That checklist item was not found.'; },
    describe: (a, e) => { const r = e.db.prepare('SELECT title FROM trip_checklist WHERE id = ?').get(a.itemId) as { title: string }; return { human: `${a.done ? 'Tick off' : 'Reopen'} the checklist item "${r.title}".`, affectedParties: [], undoable: true }; },
    handler: (a, _c, e) => { tv(e).setChecklistDone(a.itemId, a.done); return { result: { itemId: a.itemId, done: a.done }, target: [a.itemId] }; },
  });

  // Not exposed to the assistant: a lookup the dashboard and helpers use to guess a time zone from an airport.
  void tzForPlace;
}

export type { TripRow };
