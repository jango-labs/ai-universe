import crypto from 'node:crypto';
import type { Clock } from '../../core/clock.ts';
import type { ContextService } from '../../core/context/service.ts';
import type { Db } from '../../core/db/index.ts';
import { addDays, assertTimezone, formatLocal, localDate, localToUtc } from '../../core/time.ts';
import type { CalendarService } from '../calendar/service.ts';
import type { DocumentService } from '../documents/service.ts';
import type { TaskService } from '../tasks/service.ts';
import { tzForPlace } from './airports.ts';
import { analyzeTrip, buildDays, endDate, startDate, type DayPlan, type DocFacts, type Issue, type Segment, type SegKind, type TravelPrefs, type TripFacts } from './analysis.ts';
import { checklistFor, type ChecklistItem } from './checklist.ts';

export const TRIP_STATUSES = ['idea', 'planning', 'booked', 'active', 'done', 'cancelled'] as const;
export type TripStatus = (typeof TRIP_STATUSES)[number];
export const SEG_KINDS: readonly SegKind[] = ['flight', 'lodging', 'ground', 'activity', 'other'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;

export interface TripRow {
  id: string;
  name: string;
  status: TripStatus;
  start_date: string | null;
  end_date: string | null;
  destination: string | null;
  international: number;
  travelers: string;
  notes: string | null;
  away_key: string | null;
  banner_ref: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface SegmentRow extends Segment {
  trip_id: string;
  source: string;
  source_ref: string | null;
  event_ref: string | null;
  created_at: string;
  updated_at: string;
}

export interface TripInput {
  name: string;
  status?: TripStatus;
  startDate?: string | null;
  endDate?: string | null;
  destination?: string | null;
  international?: boolean;
  travelers?: string[];
  notes?: string | null;
}

export interface SegmentInput {
  kind: SegKind;
  title: string;
  start: string;
  startTz?: string;
  end?: string | null;
  endTz?: string | null;
  from?: string | null;
  to?: string | null;
  carrier?: string | null;
  number?: string | null;
  confirmation?: string | null;
  status?: 'planned' | 'booked' | 'cancelled';
  notes?: string | null;
}

export interface Itinerary {
  trip: ReturnType<TravelService['presentTrip']>;
  days: DayPlan[];
  segments: ReturnType<TravelService['presentSegment']>[];
  issues: Issue[];
  checklist: { id: string; title: string; category: string; dueDate: string | null; done: boolean; hasTask: boolean }[];
  documents: { id: string; name: string; kind: string; expiresOn: string | null }[];
  nights: number;
  countdownDays: number | null;
}

const shortText = (v: unknown, max: number, what: string, required = false): string | null => {
  if (v === undefined || v === null || v === '') { if (required) throw new Error(`${what} is required.`); return null; }
  if (typeof v !== 'string') throw new Error(`${what} must be text.`);
  const t = v.trim();
  if (required && !t) throw new Error(`${what} is required.`);
  if (t.length > max) throw new Error(`${what} must be at most ${max} characters.`);
  return t || null;
};
const checkDate = (v: unknown, what: string): string | null => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !DATE.test(v) || Number.isNaN(Date.parse(v))) throw new Error(`${what} must be a date like 2027-02-08.`);
  return v;
};

interface Deps {
  db: Db;
  clock: Clock;
  context: ContextService;
  calendar: CalendarService;
  tasks: TaskService;
  documents: DocumentService;
  defaultTz: string;
}

export class TravelService {
  private d: Deps;
  /** Set by the app: the passport record in Personal Admin (country and expiry only). It wins over the old Travel setting so a passport is entered once. */
  passportSource?: () => { country: string | null; expiry: string } | null;
  /** Set by the app: what falls due at home between two dates, from the Home agent (titles, dates and counts only). */
  homeImpact?: (from: string, to: string) => { maintenance: unknown[]; deliveries: unknown[]; chores: number; overdueNow: number; suggestions: string[] };
  constructor(deps: Deps) {
    this.d = deps;
  }

  // ---------- small helpers ----------
  private now(): string { return this.d.clock.now().toISOString(); }
  homeTz(): string { return this.d.context.value<string>('profile', 'home_timezone') ?? this.d.defaultTz; }
  today(): string { return localDate(this.now(), this.homeTz()); }

  prefs(): TravelPrefs {
    const v = <T>(k: string): T | null => this.d.context.value<T>('travel', k) ?? null;
    return { homeAirport: v<string>('home_airport'), minConnectionMin: v<number>('min_connection_min') ?? 75, homeTz: this.homeTz(), passportExpiry: this.passportSource?.()?.expiry ?? v<string>('passport_expiry') };
  }

  // ---------- trips ----------
  listTrips(f: { status?: TripStatus; includeFinished?: boolean } = {}): TripRow[] {
    const rows = this.d.db.prepare('SELECT * FROM trips ORDER BY COALESCE(start_date, \'9999\'), created_at').all() as unknown as TripRow[];
    return rows.filter((t) => (f.status ? t.status === f.status : f.includeFinished ? true : !['done', 'cancelled'].includes(t.status)));
  }

  getTrip(id: string): TripRow {
    const t = this.d.db.prepare('SELECT * FROM trips WHERE id = ?').get(id) as unknown as TripRow | undefined;
    if (!t) throw new Error('That trip was not found. Ask for the list of trips to see the ids.');
    return t;
  }

  /** Check a trip request. Used for the question "what would this do?" and again when it runs. */
  checkTrip(input: Partial<TripInput>, existing?: TripRow): Required<Pick<TripInput, 'name' | 'status' | 'international' | 'travelers'>> & { startDate: string | null; endDate: string | null; destination: string | null; notes: string | null } {
    const name = shortText(input.name ?? existing?.name, 100, 'The trip name', true)!;
    const status = (input.status ?? existing?.status ?? 'planning') as TripStatus;
    if (!TRIP_STATUSES.includes(status)) throw new Error(`status must be one of: ${TRIP_STATUSES.join(', ')}.`);
    const startDate = input.startDate !== undefined ? checkDate(input.startDate, 'The start date') : existing?.start_date ?? null;
    const endDate = input.endDate !== undefined ? checkDate(input.endDate, 'The end date') : existing?.end_date ?? null;
    if ((startDate && !endDate) || (!startDate && endDate)) throw new Error('Give both a start date and an end date, or neither.');
    if (startDate && endDate) {
      if (startDate > endDate) throw new Error('The start date must not be after the end date.');
      if ((Date.parse(endDate) - Date.parse(startDate)) / 86400_000 > 120) throw new Error('A trip can be at most 120 days. For longer stays, split it into trips.');
    }
    if (['booked', 'active'].includes(status) && !startDate) throw new Error('A booked trip needs its dates.');
    const travelers = input.travelers ?? (existing ? (JSON.parse(existing.travelers) as string[]) : []);
    if (!Array.isArray(travelers) || travelers.length > 12 || travelers.some((t) => typeof t !== 'string' || !t.trim() || t.length > 40)) throw new Error('travelers must be a list of up to 12 short names.');
    return {
      name, status, startDate, endDate,
      destination: input.destination !== undefined ? shortText(input.destination, 120, 'The destination') : existing?.destination ?? null,
      international: input.international ?? Boolean(existing?.international),
      travelers: travelers.map((t) => t.trim()),
      notes: input.notes !== undefined ? shortText(input.notes, 1000, 'Notes') : existing?.notes ?? null,
    };
  }

  createTrip(input: TripInput, by: string): TripRow {
    const c = this.checkTrip(input);
    const id = crypto.randomUUID();
    const now = this.now();
    this.d.db.prepare('INSERT INTO trips (id, name, status, start_date, end_date, destination, international, travelers, notes, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, c.name, c.status, c.startDate, c.endDate, c.destination, c.international ? 1 : 0, JSON.stringify(c.travelers), c.notes, by, now, now);
    return this.getTrip(id);
  }

  updateTrip(id: string, patch: Partial<TripInput>): TripRow {
    const t = this.getTrip(id);
    const c = this.checkTrip(patch, t);
    this.d.db.prepare('UPDATE trips SET name=?, status=?, start_date=?, end_date=?, destination=?, international=?, travelers=?, notes=?, updated_at=? WHERE id=?')
      .run(c.name, c.status, c.startDate, c.endDate, c.destination, c.international ? 1 : 0, JSON.stringify(c.travelers), c.notes, this.now(), id);
    return this.getTrip(id);
  }

  // ---------- parts of a trip ----------
  segments(tripId: string): SegmentRow[] {
    return this.d.db.prepare('SELECT * FROM trip_segments WHERE trip_id = ? ORDER BY start_utc, created_at').all(tripId) as unknown as SegmentRow[];
  }

  getSegment(id: string): SegmentRow {
    const s = this.d.db.prepare('SELECT * FROM trip_segments WHERE id = ?').get(id) as unknown as SegmentRow | undefined;
    if (!s) throw new Error('That part of the trip was not found.');
    return s;
  }

  /** Turn what you typed into stored times. Airport codes supply time zones; anything unknown uses your home zone and says so. */
  checkSegment(input: SegmentInput, existing?: SegmentRow): { row: Omit<SegmentRow, 'id' | 'trip_id' | 'source' | 'source_ref' | 'event_ref' | 'created_at' | 'updated_at'>; assumptions: string[] } {
    const assumptions: string[] = [];
    const kind = (input.kind ?? existing?.kind) as SegKind;
    if (!SEG_KINDS.includes(kind)) throw new Error(`kind must be one of: ${SEG_KINDS.join(', ')}.`);
    const title = shortText(input.title ?? existing?.title, 120, 'The title', true)!;
    const start = (input.start ?? existing?.start_local) as string;
    if (typeof start !== 'string' || !LOCAL.test(start)) throw new Error('start must be a local date and time like 2027-02-08T19:30.');
    const from = input.from !== undefined ? shortText(input.from, 120, 'from') : existing?.from_place ?? null;
    const to = input.to !== undefined ? shortText(input.to, 120, 'to') : existing?.to_place ?? null;
    let startTz = input.startTz ?? existing?.start_tz ?? null;
    if (!startTz) {
      startTz = kind === 'lodging' ? tzForPlace(to) : tzForPlace(from);
      if (!startTz) { startTz = this.homeTz(); assumptions.push(`No time zone was given for the start of "${title}", so your home time zone (${startTz}) was used.`); }
    }
    assertTimezone(startTz);
    const end = input.end !== undefined ? input.end : existing?.end_local ?? null;
    if (end !== null && end !== undefined && (typeof end !== 'string' || !LOCAL.test(end))) throw new Error('end must be a local date and time like 2027-02-09T07:45.');
    let endTz: string | null = null;
    let startUtc: string;
    let endUtc: string | null = null;
    startUtc = localToUtc(start, startTz);
    if (end) {
      endTz = input.endTz ?? (input.end !== undefined ? null : existing?.end_tz ?? null);
      if (!endTz) {
        endTz = kind === 'flight' || kind === 'ground' ? tzForPlace(to) : kind === 'lodging' ? tzForPlace(to) ?? startTz : startTz;
        if (!endTz) { endTz = startTz; if (kind === 'flight') assumptions.push(`No time zone was found for where "${title}" lands, so the departure time zone (${startTz}) was used for the arrival time. Add the airport code or a time zone to fix this.`); }
      }
      assertTimezone(endTz);
      endUtc = localToUtc(end, endTz);
      if (endUtc <= startUtc) throw new Error(`"${title}" would end before it starts. Check the times and time zones (arrival times are in the arrival place's time zone).`);
      if (kind === 'flight' && Date.parse(endUtc) - Date.parse(startUtc) > 30 * 3600_000) throw new Error('That flight would last more than 30 hours. Check the times and time zones.');
    } else if (kind === 'flight') {
      throw new Error('A flight needs an arrival time.');
    } else if (kind === 'lodging') {
      assumptions.push(`"${title}" has no check-out time yet.`);
    }
    const status = input.status ?? (existing && existing.status !== 'cancelled' ? existing.status : 'planned');
    if (!['planned', 'booked', 'cancelled'].includes(status)) throw new Error('status must be planned, booked or cancelled.');
    return {
      assumptions,
      row: {
        kind, title, start_local: start, start_tz: startTz, end_local: end ?? null, end_tz: endTz, start_utc: startUtc, end_utc: endUtc, from_place: from, to_place: to,
        carrier: input.carrier !== undefined ? shortText(input.carrier, 60, 'carrier') : existing?.carrier ?? null,
        number: input.number !== undefined ? shortText(input.number, 20, 'number') : existing?.number ?? null,
        confirmation: input.confirmation !== undefined ? shortText(input.confirmation, 40, 'confirmation') : existing?.confirmation ?? null,
        status: status as 'planned' | 'booked' | 'cancelled',
        notes: input.notes !== undefined ? shortText(input.notes, 500, 'notes') : existing?.notes ?? null,
      },
    };
  }

  addSegment(tripId: string, input: SegmentInput, by: string, source: { kind: string; ref?: string } = { kind: 'owner' }): { segment: SegmentRow; assumptions: string[] } {
    this.getTrip(tripId);
    const { row, assumptions } = this.checkSegment(input);
    const id = crypto.randomUUID();
    const now = this.now();
    this.d.db.prepare(`INSERT INTO trip_segments (id, trip_id, kind, title, start_local, start_tz, end_local, end_tz, start_utc, end_utc, from_place, to_place, carrier, number, confirmation, status, notes, source, source_ref, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, tripId, row.kind, row.title, row.start_local, row.start_tz, row.end_local, row.end_tz, row.start_utc, row.end_utc, row.from_place, row.to_place, row.carrier, row.number, row.confirmation, row.status, row.notes, source.kind === 'owner' ? by : source.kind, source.ref ?? null, now, now);
    this.touch(tripId);
    return { segment: this.getSegment(id), assumptions };
  }

  updateSegment(id: string, input: Partial<SegmentInput>): { segment: SegmentRow; assumptions: string[] } {
    const s = this.getSegment(id);
    const { row, assumptions } = this.checkSegment({ ...input } as SegmentInput, s);
    this.d.db.prepare(`UPDATE trip_segments SET kind=?, title=?, start_local=?, start_tz=?, end_local=?, end_tz=?, start_utc=?, end_utc=?, from_place=?, to_place=?, carrier=?, number=?, confirmation=?, status=?, notes=?, updated_at=? WHERE id=?`)
      .run(row.kind, row.title, row.start_local, row.start_tz, row.end_local, row.end_tz, row.start_utc, row.end_utc, row.from_place, row.to_place, row.carrier, row.number, row.confirmation, row.status, row.notes, this.now(), id);
    this.touch(s.trip_id);
    return { segment: this.getSegment(id), assumptions };
  }

  cancelSegment(id: string): SegmentRow {
    const s = this.getSegment(id);
    this.d.db.prepare("UPDATE trip_segments SET status='cancelled', updated_at=? WHERE id=?").run(this.now(), id);
    this.touch(s.trip_id);
    return this.getSegment(id);
  }

  deleteSegment(id: string): void {
    const s = this.getSegment(id);
    this.d.db.prepare('DELETE FROM trip_segments WHERE id = ?').run(id);
    this.touch(s.trip_id);
  }

  private touch(tripId: string): void {
    this.d.db.prepare('UPDATE trips SET updated_at = ? WHERE id = ?').run(this.now(), tripId);
  }

  /** A fingerprint of a trip and all its parts: changes whenever anything in it changes (used to void stale approvals). */
  stamp(tripId: string): string {
    return crypto.createHash('sha256').update(JSON.stringify([this.getTrip(tripId), this.segments(tripId)])).digest('hex').slice(0, 24);
  }

  /** Put a trip or part back exactly as it was (used by "undo"). */
  restoreTripRow(t: TripRow): void {
    this.d.db.prepare('UPDATE trips SET name=?, status=?, start_date=?, end_date=?, destination=?, international=?, travelers=?, notes=?, updated_at=? WHERE id=?')
      .run(t.name, t.status, t.start_date, t.end_date, t.destination, t.international, t.travelers, t.notes, this.now(), t.id);
    this.syncAway(t.id);
  }

  restoreSegmentRow(s: SegmentRow): void {
    this.d.db.prepare('UPDATE trip_segments SET kind=?, title=?, start_local=?, start_tz=?, end_local=?, end_tz=?, start_utc=?, end_utc=?, from_place=?, to_place=?, carrier=?, number=?, confirmation=?, status=?, notes=?, updated_at=? WHERE id=?')
      .run(s.kind, s.title, s.start_local, s.start_tz, s.end_local, s.end_tz, s.start_utc, s.end_utc, s.from_place, s.to_place, s.carrier, s.number, s.confirmation, s.status, s.notes, this.now(), s.id);
  }

  // ---------- reading it back ----------
  presentTrip(t: TripRow): { id: string; name: string; status: TripStatus; startDate: string | null; endDate: string | null; destination: string | null; international: boolean; travelers: string[]; notes: string | null; marksAway: boolean; onCalendar: boolean } {
    return {
      id: t.id, name: t.name, status: t.status, startDate: t.start_date, endDate: t.end_date, destination: t.destination, international: Boolean(t.international),
      travelers: JSON.parse(t.travelers) as string[], notes: t.notes, marksAway: Boolean(t.away_key), onCalendar: Boolean(t.banner_ref),
    };
  }

  /** Booking references are included only when `withConfirmation` is set (the owner's own screen), never for the assistant or alerts. */
  presentSegment(s: SegmentRow, withConfirmation = false): { id: string; kind: SegKind; title: string; start: string; startTz: string; end: string | null; endTz: string | null; when: string; from: string | null; to: string | null; carrier: string | null; number: string | null; confirmation?: string | null; hasConfirmation: boolean; status: string; notes: string | null; source: string; onCalendar: boolean } {
    return {
      id: s.id, kind: s.kind, title: s.title, start: s.start_local, startTz: s.start_tz, end: s.end_local, endTz: s.end_tz,
      when: `${formatLocal(s.start_utc, s.start_tz)}${s.end_utc ? ` → ${formatLocal(s.end_utc, s.end_tz ?? s.start_tz)}` : ''}`,
      from: s.from_place, to: s.to_place, carrier: s.carrier, number: s.number, hasConfirmation: Boolean(s.confirmation), ...(withConfirmation ? { confirmation: s.confirmation } : {}),
      status: s.status, notes: s.notes, source: s.source, onCalendar: Boolean(s.event_ref),
    };
  }

  private facts(t: TripRow): TripFacts {
    return { id: t.id, name: t.name, status: t.status, start_date: t.start_date, end_date: t.end_date, destination: t.destination, international: Boolean(t.international) };
  }

  issues(tripId: string): Issue[] {
    const t = this.getTrip(tripId);
    const docs: DocFacts[] = this.d.documents.list({ tripId }).map((d) => ({ id: d.id, name: d.name, kind: d.kind, expires_on: d.expires_on }));
    return analyzeTrip(this.facts(t), this.segments(tripId), this.prefs(), docs, this.today());
  }

  itinerary(tripId: string, opts: { withConfirmation?: boolean } = {}): Itinerary {
    const t = this.getTrip(tripId);
    const segs = this.segments(tripId);
    const today = this.today();
    const items = this.d.db.prepare('SELECT * FROM trip_checklist WHERE trip_id = ? ORDER BY COALESCE(due_date, \'9999\'), created_at').all(tripId) as unknown as { id: string; title: string; category: string; due_date: string | null; done: number; task_ref: string | null }[];
    return {
      trip: this.presentTrip(t),
      days: buildDays(this.facts(t), segs),
      segments: segs.map((s) => this.presentSegment(s, opts.withConfirmation)),
      issues: this.issues(tripId),
      checklist: items.map((i) => ({ id: i.id, title: i.title, category: i.category, dueDate: i.due_date, done: Boolean(i.done), hasTask: Boolean(i.task_ref) })),
      documents: this.d.documents.list({ tripId }).map((d) => ({ id: d.id, name: d.name, kind: d.kind, expiresOn: d.expires_on })),
      nights: t.start_date && t.end_date ? Math.round((Date.parse(t.end_date) - Date.parse(t.start_date)) / 86400_000) : 0,
      countdownDays: t.start_date ? Math.round((Date.parse(t.start_date) - Date.parse(today)) / 86400_000) : null,
    };
  }

  /** The next trip that is coming up or under way, for the home screen. */
  nextUp(): { id: string; name: string; status: string; startDate: string | null; endDate: string | null; daysAway: number; underway: boolean; problems: number } | null {
    const today = this.today();
    const t = this.listTrips().filter((x) => x.start_date && x.end_date && x.end_date >= today && x.status !== 'idea').sort((a, b) => a.start_date!.localeCompare(b.start_date!))[0];
    if (!t) return null;
    const issues = this.issues(t.id);
    return { id: t.id, name: t.name, status: t.status, startDate: t.start_date, endDate: t.end_date, daysAway: Math.round((Date.parse(t.start_date!) - Date.parse(today)) / 86400_000), underway: t.start_date! <= today, problems: issues.filter((i) => i.severity !== 'info').length };
  }

  // ---------- checklist ----------
  checklistPlan(tripId: string): ChecklistItem[] {
    const t = this.getTrip(tripId);
    const have = new Set((this.d.db.prepare('SELECT auto_key FROM trip_checklist WHERE trip_id = ? AND auto_key IS NOT NULL').all(tripId) as { auto_key: string }[]).map((r) => r.auto_key));
    return checklistFor(this.facts(t), this.segments(tripId), this.today()).filter((i) => !have.has(i.autoKey));
  }

  async addChecklist(tripId: string, items: { title: string; category?: string; dueDate?: string | null; autoKey?: string }[], asTasks: boolean): Promise<{ added: number; tasks: number }> {
    const t = this.getTrip(tripId);
    let added = 0, tasks = 0;
    for (const i of items) {
      const title = shortText(i.title, 160, 'Each checklist item', true)!;
      const due = checkDate(i.dueDate ?? null, 'A due date');
      const id = crypto.randomUUID();
      let ref: string | null = null;
      if (asTasks) {
        const task = await this.d.tasks.create({
          title: `${t.name}: ${title}`.slice(0, 200), dueUtc: due ? localToUtc(`${due}T00:00`, this.homeTz()) : null, dueAllDay: Boolean(due), timezone: this.homeTz(),
          deadlineType: 'none', area: 'travel', source: 'user', originRef: `trip:${tripId}`, key: `tc:${tripId}:${i.autoKey ?? id}`,
        });
        ref = `task:${task.id}`; tasks++;
      }
      const now = this.now();
      const r = this.d.db.prepare('INSERT OR IGNORE INTO trip_checklist (id, trip_id, title, category, due_date, done, task_ref, auto_key, created_at, updated_at) VALUES (?,?,?,?,?,0,?,?,?,?)')
        .run(id, tripId, title, (i.category ?? 'general').slice(0, 30), due, ref, i.autoKey ?? null, now, now);
      added += Number(r.changes);
    }
    this.touch(tripId);
    return { added, tasks };
  }

  setChecklistDone(id: string, done: boolean): void {
    const r = this.d.db.prepare('UPDATE trip_checklist SET done = ?, updated_at = ? WHERE id = ?').run(done ? 1 : 0, this.now(), id);
    if (Number(r.changes) !== 1) throw new Error('That checklist item was not found.');
  }

  removeChecklist(id: string): void {
    this.d.db.prepare('DELETE FROM trip_checklist WHERE id = ?').run(id);
  }

  // ---------- being away ----------
  awayKey(t: TripRow): string { return `away:trip-${t.id.slice(0, 8)}`; }

  /** Should this trip currently mark you as away? Only booked or under-way trips with dates do; ideas and plans do not block your schedule. */
  wantsAway(t: TripRow): boolean {
    return Boolean(t.start_date && t.end_date && (t.status === 'booked' || t.status === 'active'));
  }

  /** Other away periods that overlap these dates (not this trip's own). */
  overlappingAway(t: TripRow): { key: string; from: string; to: string }[] {
    if (!t.start_date || !t.end_date) return [];
    const own = this.awayKey(t);
    return this.d.context.listFacts({ status: 'active', zone: 'state' })
      .filter((f) => f.key.startsWith('away:') && f.key !== own)
      .map((f) => ({ key: f.key, ...(f.value as { from: string; to: string }) }))
      .filter((p) => p.from <= t.end_date! && t.start_date! <= p.to);
  }

  /** Make the away period match the trip. Returns what changed so the caller can scan for clashes. */
  syncAway(tripId: string): { change: 'set' | 'updated' | 'cleared' | 'none'; key: string; from?: string; to?: string; skippedBecause?: string } {
    const t = this.getTrip(tripId);
    const key = this.awayKey(t);
    const existing = this.d.context.listFacts({ status: 'active', zone: 'state' }).find((f) => f.key === key);
    if (!this.wantsAway(t)) {
      if (existing) { this.d.context.endState('state', key, 'owner'); this.d.db.prepare('UPDATE trips SET away_key = NULL WHERE id = ?').run(t.id); return { change: 'cleared', key }; }
      return { change: 'none', key };
    }
    const clash = this.overlappingAway(t)[0];
    if (clash) return { change: 'none', key, skippedBecause: `You already have an away period ${clash.from} to ${clash.to} that overlaps this trip, so no second one was added.` };
    const value = { from: t.start_date!, to: t.end_date!, label: t.name.slice(0, 80) };
    if (existing && JSON.stringify(existing.value) === JSON.stringify(value)) return { change: 'none', key, from: value.from, to: value.to };
    this.d.context.setActive({ namespace: 'state', key, value, decidedBy: 'owner', reason: `trip: ${t.name}` });
    this.d.db.prepare('UPDATE trips SET away_key = ? WHERE id = ?').run(key, t.id);
    return { change: existing ? 'updated' : 'set', key, from: value.from, to: value.to };
  }

  // ---------- the Hub calendar ----------
  /**
   * Bring the Hub calendar in line with the trip: one all-day banner for the whole trip and one timed event for each part.
   * Only events the Hub made are touched. Booking references are not written to the calendar.
   */
  async syncCalendar(tripId: string): Promise<{ created: number; updated: number; removed: number }> {
    const t = this.getTrip(tripId);
    const tz = this.homeTz();
    let created = 0, updated = 0, removed = 0;
    const live = (ref: string | null) => { const e = ref ? this.d.calendar.eventById(ref) : null; return e && !e.deleted_flag && e.created_by === 'hub' ? e : null; };

    if (t.start_date && t.end_date && t.status !== 'cancelled') {
      const startUtc = localToUtc(`${t.start_date}T00:00`, tz);
      const endUtc = localToUtc(`${addDays(t.end_date, 1)}T00:00`, tz);
      const title = `Trip: ${t.name}`;
      const ev = live(t.banner_ref);
      if (!ev) {
        const made = await this.d.calendar.createEvent({ title, startUtc, endUtc, timezone: tz, allDay: true, location: t.destination, key: `trip:${t.id}:banner:${t.updated_at}` });
        this.d.db.prepare('UPDATE trips SET banner_ref = ? WHERE id = ?').run(made.id, t.id); created++;
      } else if (ev.title_display !== title || ev.start_utc !== startUtc || ev.end_utc !== endUtc || (ev.location_text ?? null) !== (t.destination ?? null)) {
        const row = await this.d.calendar.updateEvent(ev, { title, startUtc, endUtc, location: t.destination }, 'this');
        this.d.db.prepare('UPDATE trips SET banner_ref = ? WHERE id = ?').run(row.id, t.id); updated++;
      }
    } else if (t.banner_ref) {
      const ev = live(t.banner_ref);
      if (ev) { await this.d.calendar.deleteEvent(ev, 'this', `trip:${t.id}`); removed++; }
      this.d.db.prepare('UPDATE trips SET banner_ref = NULL WHERE id = ?').run(t.id);
    }

    for (const s of this.segments(tripId)) {
      const ev = live(s.event_ref);
      if (s.status === 'cancelled' || t.status === 'cancelled') {
        if (ev) { await this.d.calendar.deleteEvent(ev, 'this', `trip:${t.id}`); removed++; }
        if (s.event_ref) this.d.db.prepare('UPDATE trip_segments SET event_ref = NULL WHERE id = ?').run(s.id);
        continue;
      }
      const label = { flight: 'Flight', lodging: 'Check in', ground: 'Travel', activity: '', other: '' }[s.kind];
      const route = s.from_place && s.to_place ? ` (${s.from_place} → ${s.to_place})` : '';
      const checkout = s.kind === 'lodging' && s.end_local ? ` (check-out ${s.end_local.slice(0, 10)})` : '';
      const title = `${label ? `${label}: ` : ''}${s.title}${s.kind === 'flight' ? route : checkout}`.slice(0, 200);
      const startUtc = s.start_utc;
      const endUtc = s.kind === 'lodging' ? new Date(Date.parse(s.start_utc) + 30 * 60_000).toISOString() : s.end_utc ?? new Date(Date.parse(s.start_utc) + 3600_000).toISOString();
      const location = s.kind === 'lodging' ? s.to_place ?? s.from_place : s.from_place;
      if (!ev) {
        const made = await this.d.calendar.createEvent({ title, startUtc, endUtc, timezone: s.start_tz, allDay: false, location, key: `trip:${s.id}:${s.updated_at}` });
        this.d.db.prepare('UPDATE trip_segments SET event_ref = ? WHERE id = ?').run(made.id, s.id); created++;
      } else if (ev.title_display !== title || ev.start_utc !== startUtc || ev.end_utc !== endUtc || (ev.location_text ?? null) !== (location ?? null)) {
        const row = await this.d.calendar.updateEvent(ev, { title, startUtc, endUtc, location }, 'this');
        this.d.db.prepare('UPDATE trip_segments SET event_ref = ? WHERE id = ?').run(row.id, s.id); updated++;
      }
    }
    return { created, updated, removed };
  }

  /** Remove a trip and the Hub-calendar events it made. The away period it owned is cleared too. */
  async deleteTrip(tripId: string): Promise<{ eventsRemoved: number }> {
    const t = this.getTrip(tripId);
    let eventsRemoved = 0;
    const del = async (ref: string | null): Promise<void> => {
      const e = ref ? this.d.calendar.eventById(ref) : null;
      if (e && !e.deleted_flag && e.created_by === 'hub') { await this.d.calendar.deleteEvent(e, 'this', `trip:${t.id}`); eventsRemoved++; }
    };
    await del(t.banner_ref);
    for (const s of this.segments(tripId)) await del(s.event_ref);
    const key = this.awayKey(t);
    if (this.d.context.listFacts({ status: 'active', zone: 'state' }).some((f) => f.key === key)) this.d.context.endState('state', key, 'owner');
    this.d.db.prepare('UPDATE documents SET trip_id = NULL WHERE trip_id = ?').run(tripId);
    this.d.db.prepare('DELETE FROM trips WHERE id = ?').run(tripId);
    return { eventsRemoved };
  }

  /** Trips whose dates have passed are marked done; trips that have begun become active. Called daily. */
  advanceStatuses(): { started: string[]; finished: string[] } {
    const today = this.today();
    const started: string[] = [], finished: string[] = [];
    for (const t of this.listTrips()) {
      if (!t.start_date || !t.end_date) continue;
      if (t.status === 'booked' && t.start_date <= today && today <= t.end_date) { this.d.db.prepare("UPDATE trips SET status='active', updated_at=? WHERE id=?").run(this.now(), t.id); started.push(t.id); }
      else if ((t.status === 'booked' || t.status === 'active') && t.end_date < today) { this.d.db.prepare("UPDATE trips SET status='done', updated_at=? WHERE id=?").run(this.now(), t.id); finished.push(t.id); }
    }
    return { started, finished };
  }
}
