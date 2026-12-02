import crypto from 'node:crypto';
import type { Clock } from '../../core/clock.ts';
import type { HubConfig } from '../../core/config.ts';
import type { Db } from '../../core/db/index.ts';
import type { Logger } from '../../core/log.ts';
import { stricter, type Sensitivity } from '../../core/context/schema.ts';
import { HUB_URL_PREFIX, type BackendCalendar, type BackendEvent, type CalendarBackend, type Span } from './backend.ts';

export const HUB_CALENDAR_NAME = 'Hub';
export const HUB_LIST_INBOX = 'Hub – Inbox';
export const HUB_LIST_SCHEDULED = 'Hub – Scheduled';
export const DELETED_SNAPSHOT_DAYS = 30;

export interface CalendarRow {
  id: string;
  apple_calendar_id: string;
  name: string;
  account: string | null;
  access: 'none' | 'read' | 'write';
  is_hub_calendar: number;
  sensitivity_default: string;
  busy_only: number;
  display_title: string | null;
  include_in_planning: number;
}

/** An all-day entry, or one that runs a day or longer (a trip banner): it marks a day, not particular hours. */
export const spansDays = (e: { all_day: number; start_utc: string; end_utc: string }): boolean => Boolean(e.all_day) || Date.parse(e.end_utc) - Date.parse(e.start_utc) >= 86_400_000 - 1000;

export interface EventRow {
  id: string;
  calendar_id: string;
  apple_event_id: string;
  title_display: string;
  start_utc: string;
  end_utc: string;
  timezone: string | null;
  all_day: number;
  location_text: string | null;
  has_attendees: number;
  attendees_count: number;
  is_recurring: number;
  recurrence_summary: string | null;
  created_by: 'user' | 'hub';
  flexibility: string;
  sensitivity: string;
  deleted_flag: number;
  last_seen_at: string;
}

export interface InclusionOptions {
  access: 'none' | 'read' | 'write';
  planning?: boolean;
  sensitivity?: string;
  busyOnly?: boolean;
  displayTitle?: string | null;
}

export interface PrivacyRules {
  healthTitle: string;
  keywords: string[];
}

export interface EventOverride {
  apple_event_id: string;
  sensitivity: Sensitivity | null;
  busy_only: number;
  display_title: string | null;
}

export function titleMatchesKeywords(title: string, keywords: string[]): boolean {
  const lower = title.toLowerCase();
  const tokens = new Set(lower.split(/[^a-z0-9]+/).filter(Boolean));
  return keywords.some((k) => {
    const kk = k.toLowerCase().trim();
    return kk.length > 0 && (kk.includes(' ') ? lower.includes(kk) : tokens.has(kk));
  });
}

export function eventRowId(appleId: string, startUtc: string): string {
  return crypto.createHash('sha256').update(`${appleId}|${startUtc}`).digest('hex').slice(0, 24);
}

export class CalendarService {
  private db: Db;
  readonly backend: CalendarBackend;
  private clock: Clock;
  private log: Logger;
  private config: HubConfig;
  private privacy: () => PrivacyRules;
  /** Serialises sync runs so two overlapping syncs cannot race. */
  private syncing: Promise<unknown> = Promise.resolve();

  constructor(db: Db, backend: CalendarBackend, clock: Clock, config: HubConfig, log: Logger, privacy?: () => PrivacyRules) {
    this.privacy = privacy ?? (() => ({ healthTitle: 'Appointment', keywords: [] }));
    this.db = db;
    this.backend = backend;
    this.clock = clock;
    this.config = config;
    this.log = log;
  }

  private now(): string {
    return this.clock.now().toISOString();
  }

  // ---------- calendars: discovery and inclusion (owner-only operations) ----------

  /** Learn which calendars exist. Anything new starts EXCLUDED. */
  async discover(): Promise<{ calendars: CalendarRow[]; newlyFound: number }> {
    const found = await this.backend.listEventCalendars();
    const now = this.now();
    let newly = 0;
    const seen = new Set<string>();
    for (const c of found) {
      seen.add(c.id);
      const ex = this.db.prepare('SELECT id FROM calendars WHERE apple_calendar_id = ?').get(c.id) as { id: string } | undefined;
      if (ex) {
        this.db.prepare('UPDATE calendars SET name = ?, account = ?, updated_at = ?, missing_since = NULL WHERE id = ?').run(c.title, c.account, now, ex.id);
      } else {
        this.db
          .prepare(`INSERT INTO calendars (id, apple_calendar_id, name, account, access, first_seen_at, updated_at) VALUES (?,?,?,?, 'none', ?, ?)`)
          .run(crypto.randomUUID(), c.id, c.title, c.account, now, now);
        newly++;
      }
    }
    for (const row of this.db.prepare('SELECT id, apple_calendar_id FROM calendars WHERE missing_since IS NULL').all() as { id: string; apple_calendar_id: string }[]) {
      if (!seen.has(row.apple_calendar_id)) this.db.prepare('UPDATE calendars SET missing_since = ? WHERE id = ?').run(now, row.id);
    }
    return { calendars: this.allCalendars(), newlyFound: newly };
  }

  allCalendars(): CalendarRow[] {
    return this.db.prepare('SELECT * FROM calendars WHERE missing_since IS NULL ORDER BY name').all() as unknown as CalendarRow[];
  }

  /** Calendars the agents are allowed to know exist. Excluded ones are never returned. */
  visibleCalendars(): CalendarRow[] {
    return this.db.prepare("SELECT * FROM calendars WHERE access != 'none' AND missing_since IS NULL ORDER BY name").all() as unknown as CalendarRow[];
  }

  findCalendar(nameOrId: string): CalendarRow {
    const rows = this.db.prepare('SELECT * FROM calendars WHERE (id = ? OR apple_calendar_id = ? OR name = ?) AND missing_since IS NULL').all(nameOrId, nameOrId, nameOrId) as unknown as CalendarRow[];
    if (rows.length === 0) throw new Error(`No calendar "${nameOrId}". Run "hub calendars list" first.`);
    if (rows.length > 1) throw new Error(`More than one calendar is called "${nameOrId}". Use its id.`);
    return rows[0]!;
  }

  /** Owner decision. Excluding a calendar also forgets everything indexed from it. */
  setInclusion(nameOrId: string, o: InclusionOptions): CalendarRow {
    const c = this.findCalendar(nameOrId);
    if (c.is_hub_calendar && o.access !== 'write') throw new Error('The Hub calendar must stay writable.');
    const sens = o.sensitivity ?? c.sensitivity_default;
    if (!/^(general|personal|protected-health|protected-finance|protected-identity)$/.test(sens)) throw new Error('Unknown sensitivity tag.');
    this.db
      .prepare('UPDATE calendars SET access = ?, include_in_planning = ?, sensitivity_default = ?, busy_only = ?, display_title = ?, updated_at = ? WHERE id = ?')
      .run(o.access, o.access === 'none' ? 0 : o.planning === false ? 0 : 1, sens, o.busyOnly ? 1 : 0, o.displayTitle ?? c.display_title, this.now(), c.id);
    // Re-derive what we hold from this calendar under the new rules (or forget it entirely).
    this.db.prepare('DELETE FROM events_index WHERE calendar_id = ?').run(c.id);
    return this.findCalendar(c.id);
  }

  /** Create (if needed) the Hub calendar and Hub Reminders lists, and mark them as ours. */
  async setupHub(): Promise<{ calendar: CalendarRow; inboxListId: string; scheduledListId: string }> {
    await this.discover();
    const cal: BackendCalendar = await this.backend.ensureEventCalendar(HUB_CALENDAR_NAME);
    await this.discover();
    const row = this.findCalendar(cal.id);
    // Only one calendar is "the Hub calendar". If it moved (for example from this Mac to iCloud), the old one is left alone but no longer used.
    this.db.prepare("UPDATE calendars SET is_hub_calendar = 0, updated_at = ? WHERE is_hub_calendar = 1 AND id != ?").run(this.now(), row.id);
    this.db.prepare("UPDATE calendars SET is_hub_calendar = 1, access = 'write', include_in_planning = 1, updated_at = ? WHERE id = ?").run(this.now(), row.id);
    const inbox = await this.backend.ensureReminderList(HUB_LIST_INBOX);
    const sched = await this.backend.ensureReminderList(HUB_LIST_SCHEDULED);
    const now = this.now();
    for (const [l, role] of [[inbox, 'inbox'], [sched, 'scheduled']] as const) {
      this.db.prepare('UPDATE reminder_lists SET is_hub_list = 0, updated_at = ? WHERE role = ? AND apple_list_id != ?').run(now, role, l.id);
      const ex = this.db.prepare('SELECT id FROM reminder_lists WHERE apple_list_id = ?').get(l.id) as { id: string } | undefined;
      if (ex) {
        this.db.prepare('UPDATE reminder_lists SET included = 1, is_hub_list = 1, role = ?, name = ?, updated_at = ? WHERE id = ?').run(role, l.title, now, ex.id);
      } else {
        this.db
          .prepare('INSERT INTO reminder_lists (id, apple_list_id, name, account, included, is_hub_list, role, first_seen_at, updated_at) VALUES (?,?,?,?,1,1,?,?,?)')
          .run(crypto.randomUUID(), l.id, l.title, l.account, role, now, now);
      }
    }
    return { calendar: this.findCalendar(cal.id), inboxListId: inbox.id, scheduledListId: sched.id };
  }

  hubCalendar(): CalendarRow {
    const r = this.db.prepare('SELECT * FROM calendars WHERE is_hub_calendar = 1 AND missing_since IS NULL').get() as CalendarRow | undefined;
    if (!r) throw new Error('The Hub calendar is not set up yet. Run: hub calendars setup');
    return r;
  }

  // ---------- reading ----------

  private overrideFor(appleId: string, map?: Map<string, EventOverride>): EventOverride | null {
    if (map) return map.get(appleId) ?? null;
    return (this.db.prepare('SELECT * FROM event_overrides WHERE apple_event_id = ?').get(appleId) as unknown as EventOverride | undefined) ?? null;
  }

  private allOverrides(): Map<string, EventOverride> {
    const rows = this.db.prepare('SELECT * FROM event_overrides').all() as unknown as EventOverride[];
    return new Map(rows.map((r) => [r.apple_event_id, r]));
  }

  /** Decide what the Hub may keep about an event. The real title of a hidden event is never stored. */
  private toRow(ev: BackendEvent, cal: CalendarRow, ov: EventOverride | null, rules: PrivacyRules): Omit<EventRow, 'deleted_flag' | 'last_seen_at' | 'flexibility'> {
    let sens: Sensitivity = cal.sensitivity_default as Sensitivity;
    let busy = Boolean(cal.busy_only);
    if (ov?.sensitivity) sens = stricter(sens, ov.sensitivity);
    if (ov?.busy_only) busy = true;
    if (titleMatchesKeywords(ev.title, rules.keywords)) sens = stricter(sens, 'protected-health');
    const protectedTag = sens.startsWith('protected');
    const hidden = busy || protectedTag;
    return {
      id: eventRowId(ev.id, ev.startUtc),
      calendar_id: cal.id,
      apple_event_id: ev.id,
      title_display: busy ? ov?.display_title ?? 'Busy' : protectedTag ? ov?.display_title ?? cal.display_title ?? rules.healthTitle : ev.title,
      start_utc: ev.startUtc,
      end_utc: ev.endUtc,
      timezone: ev.timezone,
      all_day: ev.allDay ? 1 : 0,
      location_text: hidden ? null : ev.location,
      has_attendees: ev.hasAttendees ? 1 : 0,
      attendees_count: ev.attendeesCount,
      is_recurring: ev.isRecurring ? 1 : 0,
      recurrence_summary: ev.recurrenceSummary,
      created_by: cal.is_hub_calendar && ev.url?.startsWith(HUB_URL_PREFIX) ? 'hub' : 'user',
      sensitivity: sens,
    };
  }

  /**
   * Hide one event's details from agents (all occurrences). 'tighten' (used by chat tools) can only make it more private;
   * 'any' is for you, in the terminal.
   */
  setEventPrivacy(appleEventId: string, o: { sensitivity?: Sensitivity; busyOnly?: boolean; displayTitle?: string | null }, setBy: string, mode: 'tighten' | 'any'): void {
    const cur = this.overrideFor(appleEventId);
    let sens: Sensitivity | null = cur?.sensitivity ?? null;
    let busy = cur?.busy_only ?? 0;
    let title = cur?.display_title ?? null;
    if (o.sensitivity) sens = mode === 'tighten' && sens ? stricter(sens, o.sensitivity) : o.sensitivity;
    if (o.busyOnly !== undefined) busy = mode === 'tighten' ? (busy || o.busyOnly ? 1 : 0) : o.busyOnly ? 1 : 0;
    if (o.displayTitle !== undefined) title = o.displayTitle;
    const now = this.now();
    this.db
      .prepare('INSERT INTO event_overrides (apple_event_id, sensitivity, busy_only, display_title, set_by, set_at) VALUES (?,?,?,?,?,?) ON CONFLICT(apple_event_id) DO UPDATE SET sensitivity=excluded.sensitivity, busy_only=excluded.busy_only, display_title=excluded.display_title, set_by=excluded.set_by, set_at=excluded.set_at')
      .run(appleEventId, sens, busy, title, setBy, now);
    this.tightenIndexed(appleEventId);
  }

  /** Owner only: remove an event's privacy override. The next sync restores what the calendar's own rules allow. */
  clearEventPrivacy(appleEventId: string): boolean {
    return Number(this.db.prepare('DELETE FROM event_overrides WHERE apple_event_id = ?').run(appleEventId).changes) === 1;
  }

  /** Apply hiding rules immediately to rows already indexed (we only ever hide more here; loosening waits for a sync). */
  private tightenIndexed(appleEventId?: string): number {
    const rules = this.privacy();
    const rows = (appleEventId
      ? this.db.prepare('SELECT * FROM events_index WHERE apple_event_id = ?').all(appleEventId)
      : this.db.prepare('SELECT * FROM events_index').all()) as unknown as EventRow[];
    const ovs = this.allOverrides();
    let n = 0;
    for (const r of rows) {
      const cal = this.calendarById(r.calendar_id);
      const ov = ovs.get(r.apple_event_id) ?? null;
      let sens = r.sensitivity as Sensitivity;
      let busy = Boolean(cal.busy_only);
      if (ov?.sensitivity) sens = stricter(sens, ov.sensitivity);
      if (ov?.busy_only) busy = true;
      if (titleMatchesKeywords(r.title_display, rules.keywords)) sens = stricter(sens, 'protected-health');
      const hide = busy || sens.startsWith('protected');
      if (!hide) continue;
      const title = busy ? ov?.display_title ?? 'Busy' : ov?.display_title ?? cal.display_title ?? rules.healthTitle;
      if (title !== r.title_display || r.location_text !== null || sens !== r.sensitivity) {
        this.db.prepare('UPDATE events_index SET title_display = ?, location_text = NULL, sensitivity = ?, updated_at = ? WHERE id = ?').run(title, sens, this.now(), r.id);
        n++;
      }
    }
    return n;
  }

  /** Call after the privacy keyword list or display title changes. */
  applyKeywordTightening(): number {
    return this.tightenIndexed();
  }

  /** Pull events for a window from every visible calendar into the index. Safe to repeat. */
  async syncRange(startUtc: string, endUtc: string): Promise<{ seen: number; removed: number; changed: boolean }> {
    const run = this.syncing.then(() => this.doSync(startUtc, endUtc));
    this.syncing = run.catch(() => undefined);
    return run;
  }

  private windowDigest(startUtc: string, endUtc: string, calIds: string[]): string {
    const rows = this.db
      .prepare(`SELECT id, title_display, start_utc, end_utc, deleted_flag FROM events_index WHERE start_utc >= ? AND start_utc < ? AND calendar_id IN (${calIds.map(() => '?').join(',')}) ORDER BY id`)
      .all(startUtc, endUtc, ...calIds);
    return crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  }

  private async doSync(startUtc: string, endUtc: string): Promise<{ seen: number; removed: number; changed: boolean }> {
    const cals = this.visibleCalendars();
    if (cals.length === 0) return { seen: 0, removed: 0, changed: false };
    const beforeDigest = this.windowDigest(startUtc, endUtc, cals.map((c) => c.id));
    const byApple = new Map(cals.map((c) => [c.apple_calendar_id, c]));
    // Only visible calendars are ever requested from Apple.
    const events = await this.backend.listEvents([...byApple.keys()], startUtc, endUtc);
    const now = this.now();
    const ids = new Set<string>();
    const ovs = this.allOverrides();
    const rules = this.privacy();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const upsert = this.db.prepare(
        `INSERT INTO events_index (id, calendar_id, apple_event_id, title_display, start_utc, end_utc, timezone, all_day, location_text,
           has_attendees, attendees_count, is_recurring, recurrence_summary, created_by, sensitivity, last_seen_at, deleted_flag, source, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,'import',?,?)
         ON CONFLICT(apple_event_id, start_utc) DO UPDATE SET
           calendar_id=excluded.calendar_id, title_display=excluded.title_display, end_utc=excluded.end_utc, timezone=excluded.timezone,
           all_day=excluded.all_day, location_text=excluded.location_text, has_attendees=excluded.has_attendees,
           attendees_count=excluded.attendees_count, is_recurring=excluded.is_recurring, recurrence_summary=excluded.recurrence_summary,
           created_by=excluded.created_by, sensitivity=excluded.sensitivity, last_seen_at=excluded.last_seen_at, deleted_flag=0, updated_at=excluded.updated_at`,
      );
      for (const ev of events) {
        const cal = byApple.get(ev.calendarId);
        if (!cal) continue; // defence in depth: never index something from a calendar we did not ask for
        const r = this.toRow(ev, cal, this.overrideFor(ev.id, ovs), rules);
        ids.add(r.id);
        upsert.run(
          r.id, r.calendar_id, r.apple_event_id, r.title_display, r.start_utc, r.end_utc, r.timezone, r.all_day, r.location_text, r.has_attendees,
          r.attendees_count, r.is_recurring, r.recurrence_summary, r.created_by, r.sensitivity, now, now, now,
        );
      }
      // Anything we indexed in this window that Apple no longer returns has been deleted/moved away.
      const inWindow = this.db
        .prepare(`SELECT id FROM events_index WHERE deleted_flag = 0 AND start_utc >= ? AND start_utc < ? AND calendar_id IN (${cals.map(() => '?').join(',')})`)
        .all(startUtc, endUtc, ...cals.map((c) => c.id)) as { id: string }[];
      let removed = 0;
      for (const row of inWindow) {
        if (!ids.has(row.id)) {
          this.db.prepare('UPDATE events_index SET deleted_flag = 1, updated_at = ? WHERE id = ?').run(now, row.id);
          removed++;
        }
      }
      this.db.prepare("INSERT INTO sync_state(key,value,updated_at) VALUES ('events_last_ok',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").run(now, now);
      this.db.exec('COMMIT');
      return { seen: ids.size, removed, changed: this.windowDigest(startUtc, endUtc, cals.map((c) => c.id)) !== beforeDigest };
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** Events from visible calendars only, from the index. */
  getEvents(startUtc: string, endUtc: string): EventRow[] {
    return this.db
      .prepare(
        `SELECT e.* FROM events_index e JOIN calendars c ON c.id = e.calendar_id
         WHERE c.access != 'none' AND c.missing_since IS NULL AND e.deleted_flag = 0 AND e.start_utc < ? AND e.end_utc > ?
         ORDER BY e.start_utc, e.end_utc`,
      )
      .all(endUtc, startUtc) as unknown as EventRow[];
  }

  /** Sync a window then read it. If Apple cannot be reached, returns what we last knew and says so. */
  async eventsFresh(startUtc: string, endUtc: string): Promise<{ events: EventRow[]; stale: boolean; staleSince: string | null; error?: string }> {
    try {
      await this.syncRange(startUtc, endUtc);
      return { events: this.getEvents(startUtc, endUtc), stale: false, staleSince: null };
    } catch (e) {
      const last = this.db.prepare("SELECT value FROM sync_state WHERE key='events_last_ok'").get() as { value: string } | undefined;
      this.log.warn('calendar sync failed', { message: (e as Error).message });
      return { events: this.getEvents(startUtc, endUtc), stale: true, staleSince: last?.value ?? null, error: (e as Error).message };
    }
  }

  /** Busy intervals across planning calendars, merged. `timedOnly` leaves out all-day and multi-day entries (a birthday, a holiday, a trip banner), which do not occupy particular hours. */
  async freeBusy(startUtc: string, endUtc: string, o: { timedOnly?: boolean } = {}): Promise<{ busy: { start: string; end: string }[]; stale: boolean; staleSince: string | null }> {
    const r = await this.eventsFresh(startUtc, endUtc);
    const planning = new Set((this.db.prepare('SELECT id FROM calendars WHERE include_in_planning = 1 AND access != \'none\'').all() as { id: string }[]).map((x) => x.id));
    const ivs = r.events.filter((e) => planning.has(e.calendar_id) && !(o.timedOnly && spansDays(e))).map((e) => ({ start: e.start_utc < startUtc ? startUtc : e.start_utc, end: e.end_utc > endUtc ? endUtc : e.end_utc }));
    ivs.sort((a, b) => a.start.localeCompare(b.start));
    const merged: { start: string; end: string }[] = [];
    for (const iv of ivs) {
      const last = merged[merged.length - 1];
      if (last && iv.start <= last.end) { if (iv.end > last.end) last.end = iv.end; } else merged.push({ ...iv });
    }
    return { busy: merged, stale: r.stale, staleSince: r.staleSince };
  }

  /** Planning-calendar events overlapping a window (ignoring one event). */
  conflictsFor(startUtc: string, endUtc: string, ignoreAppleId?: string): EventRow[] {
    return this.getEvents(startUtc, endUtc).filter((e) => e.apple_event_id !== ignoreAppleId);
  }

  eventById(id: string): EventRow | null {
    const r = this.db
      .prepare("SELECT e.* FROM events_index e JOIN calendars c ON c.id = e.calendar_id WHERE e.id = ? AND e.deleted_flag = 0 AND c.access != 'none' AND c.missing_since IS NULL")
      .get(id) as EventRow | undefined;
    return r ?? null;
  }

  calendarById(id: string): CalendarRow {
    return this.db.prepare('SELECT * FROM calendars WHERE id = ?').get(id) as unknown as CalendarRow;
  }

  // ---------- writing (called only by Gateway-approved tool handlers) ----------

  async createEvent(input: { title: string; startUtc: string; endUtc: string; timezone: string; allDay: boolean; location?: string | null; notes?: string | null; key: string }): Promise<EventRow> {
    const hub = this.hubCalendar();
    const ev = await this.backend.createEvent({
      calendarId: hub.apple_calendar_id, title: input.title, startUtc: input.startUtc, endUtc: input.endUtc, timezone: input.timezone,
      allDay: input.allDay, location: input.location, notes: input.notes, idempotencyKey: input.key,
    });
    return this.indexOne(ev, hub);
  }

  private indexOne(ev: BackendEvent, cal: CalendarRow): EventRow {
    const r = this.toRow(ev, cal, this.overrideFor(ev.id), this.privacy());
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO events_index (id, calendar_id, apple_event_id, title_display, start_utc, end_utc, timezone, all_day, location_text,
           has_attendees, attendees_count, is_recurring, recurrence_summary, created_by, sensitivity, last_seen_at, deleted_flag, source, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,'hub',?,?)
         ON CONFLICT(apple_event_id, start_utc) DO UPDATE SET title_display=excluded.title_display, end_utc=excluded.end_utc, location_text=excluded.location_text,
           last_seen_at=excluded.last_seen_at, deleted_flag=0, updated_at=excluded.updated_at`,
      )
      .run(r.id, r.calendar_id, r.apple_event_id, r.title_display, r.start_utc, r.end_utc, r.timezone, r.all_day, r.location_text, r.has_attendees, r.attendees_count, r.is_recurring, r.recurrence_summary, r.created_by, r.sensitivity, now, now, now);
    return this.db.prepare('SELECT * FROM events_index WHERE id = ?').get(r.id) as unknown as EventRow;
  }

  async updateEvent(row: EventRow, patch: { title?: string; startUtc?: string; endUtc?: string; location?: string | null }, span: Span): Promise<EventRow> {
    const cal = this.calendarById(row.calendar_id);
    const ev = await this.backend.updateEvent({ id: row.apple_event_id, occurrenceStartUtc: row.start_utc, span, ...patch });
    // The start may have moved, so the old index row (keyed by start) is retired and the new one written.
    this.db.prepare('DELETE FROM events_index WHERE id = ?').run(row.id);
    const out = this.indexOne(ev, cal);
    // Carry Hub-only metadata over to the re-keyed row.
    const link = (row as unknown as { linked_task_id?: string | null }).linked_task_id ?? null;
    this.db.prepare('UPDATE events_index SET flexibility = ?, linked_task_id = ? WHERE id = ?').run(row.flexibility, link, out.id);
    return this.db.prepare('SELECT * FROM events_index WHERE id = ?').get(out.id) as unknown as EventRow;
  }

  async deleteEvent(row: EventRow, span: Span, auditHint?: string): Promise<string> {
    const snapId = crypto.randomUUID();
    const now = this.clock.now();
    this.db
      .prepare('INSERT INTO deleted_snapshots (id, kind, apple_id, payload, deleted_at, expires_at, audit_id) VALUES (?,?,?,?,?,?,?)')
      .run(
        snapId, 'event', row.apple_event_id,
        JSON.stringify({ title: row.title_display, start: row.start_utc, end: row.end_utc, timezone: row.timezone, location: row.location_text, calendarId: row.calendar_id, attendeesCount: row.attendees_count, span }),
        now.toISOString(), new Date(now.getTime() + DELETED_SNAPSHOT_DAYS * 86400_000).toISOString(), auditHint ?? null,
      );
    await this.backend.deleteEvent(row.apple_event_id, row.start_utc, span);
    this.db.prepare('UPDATE events_index SET deleted_flag = 1, updated_at = ? WHERE id = ?').run(now.toISOString(), row.id);
    return snapId;
  }

  /** Remove expired deletion snapshots. */
  pruneSnapshots(): number {
    const r = this.db.prepare('DELETE FROM deleted_snapshots WHERE expires_at <= ?').run(this.now());
    return Number(r.changes);
  }

  status(): Record<string, unknown> {
    const last = this.db.prepare("SELECT value FROM sync_state WHERE key='events_last_ok'").get() as { value: string } | undefined;
    const lastT = this.db.prepare("SELECT value FROM sync_state WHERE key='tasks_last_ok'").get() as { value: string } | undefined;
    const vis = this.visibleCalendars().length;
    return { calendarsVisible: vis, eventsLastSyncOk: last?.value ?? null, tasksLastSyncOk: lastT?.value ?? null };
  }
}
