import crypto from 'node:crypto';
import type { Clock } from '../../core/clock.ts';
import type { ContextService } from '../../core/context/service.ts';
import type { Db } from '../../core/db/index.ts';
import { addDays, assertTimezone } from '../../core/time.ts';
import type { CalendarService } from '../calendar/service.ts';
import { dayBounds, loadPlanningRules, weekdayName } from './planning.ts';
import { findSlots, type Slot } from './slots.ts';

const DAY = 86400_000;
const BYDAY: Record<string, string> = { MO: 'monday', TU: 'tuesday', WE: 'wednesday', TH: 'thursday', FR: 'friday', SA: 'saturday', SU: 'sunday' };

export interface Cadence {
  freq: 'DAILY' | 'WEEKLY';
  interval: number;
  byDay: string[] | null;
}

/** A small, readable subset of RRULE: FREQ=DAILY|WEEKLY;INTERVAL=n;BYDAY=MO,WE,SA */
export function parseCadence(c: string): Cadence {
  const parts = Object.fromEntries(c.split(';').map((p) => p.split('=') as [string, string]));
  const freq = String(parts.FREQ ?? '').toUpperCase();
  if (freq !== 'DAILY' && freq !== 'WEEKLY') throw new Error('cadence must start with FREQ=DAILY or FREQ=WEEKLY (for example FREQ=WEEKLY;BYDAY=MO,WE,SA).');
  const interval = parts.INTERVAL ? Number(parts.INTERVAL) : 1;
  if (!Number.isInteger(interval) || interval < 1 || interval > 4) throw new Error('INTERVAL must be 1-4.');
  let byDay: string[] | null = null;
  if (parts.BYDAY) {
    byDay = parts.BYDAY.split(',').map((d) => BYDAY[d.trim().toUpperCase()] ?? '');
    if (byDay.some((d) => !d) || byDay.length === 0) throw new Error('BYDAY must use MO,TU,WE,TH,FR,SA,SU.');
  }
  if (freq === 'DAILY' && byDay) throw new Error('BYDAY goes with FREQ=WEEKLY.');
  for (const k of Object.keys(parts)) if (!['FREQ', 'INTERVAL', 'BYDAY'].includes(k)) throw new Error(`Unsupported cadence part "${k}".`);
  return { freq, interval, byDay };
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const weekdayOfDate = (d: string): number => new Date(`${d}T12:00:00Z`).getUTCDay();
const mondayOfDate = (d: string): string => addDays(d, -((weekdayOfDate(d) + 6) % 7));
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400_000);

/** Does a repeating pattern fall on this date? `anchor` is when the pattern started (needed for "every other week"). */
export function occursOn(c: Cadence, date: string, anchor: string): boolean {
  if (date < anchor) return false;
  if (c.freq === 'DAILY') return daysBetween(date, anchor) % c.interval === 0;
  const days = c.byDay ?? [WEEKDAYS[weekdayOfDate(anchor)]!];
  if (!days.includes(WEEKDAYS[weekdayOfDate(date)]!)) return false;
  // "every other week" counts from the week of the first real occurrence, not from the week the pattern was written down
  let first = anchor;
  while (!days.includes(WEEKDAYS[weekdayOfDate(first)]!)) first = addDays(first, 1);
  return Math.floor(daysBetween(mondayOfDate(date), mondayOfDate(first)) / 7) % c.interval === 0;
}

const cap = (w: string): string => w[0]!.toUpperCase() + w.slice(1);
const clock12 = (hhmm: string): string => { const [h, m] = hhmm.split(':').map(Number) as [number, number]; return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const list = (xs: string[]): string => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

export interface RoutineWindow {
  days: string[];
  start: string;
  end: string;
}

export interface RoutineRow {
  id: string;
  name: string;
  description: string | null;
  cadence: string;
  preferred_windows: string | null;
  duration_min: number;
  flexibility: 'fixed' | 'flexible';
  importance: number;
  min_frequency_goal: string | null;
  active: number;
  paused_until: string | null;
  owner_domain: string;
  created_at: string;
}

export interface InstanceRow {
  id: string;
  routine_id: string;
  planned_start: string;
  planned_end: string;
  event_id: string | null;
  outcome: 'done' | 'skipped' | 'moved' | 'missed' | null;
  reason: string | null;
  ts: string;
  source: string;
}

export interface Adherence {
  weekStart: string;
  goal: number;
  done: number;
  planned: number;
  missed: number;
  consecutiveMisses: number;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validateWindows(w: unknown): RoutineWindow[] {
  if (!Array.isArray(w) || w.length === 0 || w.length > 14) throw new Error('preferredWindows must be a list of 1-14 windows like {days:["monday"], start:"06:30", end:"09:00"}.');
  return w.map((x, i) => {
    const o = x as RoutineWindow;
    if (!Array.isArray(o.days) || o.days.length === 0 || o.days.some((d) => !Object.values(BYDAY).includes(String(d).toLowerCase()))) throw new Error(`Window ${i + 1}: days must be weekday names.`);
    if (!HHMM.test(o.start) || !HHMM.test(o.end) || o.start >= o.end) throw new Error(`Window ${i + 1}: start/end must be HH:MM with start before end.`);
    return { days: o.days.map((d) => d.toLowerCase()), start: o.start, end: o.end };
  });
}

export class RoutineService {
  private db: Db;
  private clock: Clock;
  private cal: CalendarService;
  private ctx: ContextService;
  private defaultTz: string;
  constructor(db: Db, clock: Clock, cal: CalendarService, ctx: ContextService, defaultTz: string) {
    this.db = db;
    this.clock = clock;
    this.cal = cal;
    this.ctx = ctx;
    this.defaultTz = defaultTz;
  }

  private tz(): string { return this.ctx.value<string>('profile', 'home_timezone') ?? this.defaultTz; }
  private now(): string { return this.clock.now().toISOString(); }
  private localDate(ms: number): string { return new Intl.DateTimeFormat('en-CA', { timeZone: this.tz() }).format(new Date(ms)); }

  list(includeInactive = false): RoutineRow[] {
    return this.db.prepare(`SELECT * FROM routines ${includeInactive ? '' : 'WHERE active = 1'} ORDER BY name`).all() as unknown as RoutineRow[];
  }
  get(id: string): RoutineRow | null {
    return (this.db.prepare('SELECT * FROM routines WHERE id = ?').get(id) as RoutineRow | undefined) ?? null;
  }
  windows(r: RoutineRow): RoutineWindow[] {
    return r.preferred_windows ? (JSON.parse(r.preferred_windows) as RoutineWindow[]) : [];
  }

  create(i: { name: string; description?: string | null; cadence: string; durationMinutes: number; preferredWindows?: RoutineWindow[]; flexibility?: 'fixed' | 'flexible'; importance?: number; goalPerWeek?: number | null }): RoutineRow {
    parseCadence(i.cadence);
    const id = crypto.randomUUID();
    const now = this.now();
    this.db
      .prepare(`INSERT INTO routines (id, name, description, cadence, preferred_windows, duration_min, flexibility, importance, min_frequency_goal, active, owner_domain, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,'schedule',?,?)`)
      .run(id, i.name, i.description ?? null, i.cadence.toUpperCase(), i.preferredWindows ? JSON.stringify(i.preferredWindows) : null, i.durationMinutes, i.flexibility ?? 'flexible', i.importance ?? 2, i.goalPerWeek ? `${i.goalPerWeek}/week` : null, now, now);
    return this.get(id)!;
  }

  update(id: string, p: { name?: string; description?: string | null; cadence?: string; durationMinutes?: number; preferredWindows?: RoutineWindow[]; flexibility?: 'fixed' | 'flexible'; importance?: number; goalPerWeek?: number | null; active?: boolean; pausedUntil?: string | null }): RoutineRow {
    const r = this.get(id);
    if (!r) throw new Error('No such routine.');
    if (p.cadence) parseCadence(p.cadence);
    const sets: string[] = [];
    const args: (string | number | null)[] = [];
    const add = (c: string, v: string | number | null | undefined): void => { if (v !== undefined) { sets.push(`${c} = ?`); args.push(v); } };
    add('name', p.name); add('description', p.description); add('cadence', p.cadence?.toUpperCase()); add('duration_min', p.durationMinutes);
    add('preferred_windows', p.preferredWindows === undefined ? undefined : JSON.stringify(p.preferredWindows)); add('importance', p.importance); add('flexibility', p.flexibility);
    add('min_frequency_goal', p.goalPerWeek === undefined ? undefined : p.goalPerWeek ? `${p.goalPerWeek}/week` : null);
    add('active', p.active === undefined ? undefined : p.active ? 1 : 0); add('paused_until', p.pausedUntil);
    sets.push('updated_at = ?'); args.push(this.now(), id);
    this.db.prepare(`UPDATE routines SET ${sets.join(', ')} WHERE id = ?`).run(...args);
    return this.get(id)!;
  }

  /** The repeat pattern and usual time in plain words: "Every Monday, Tuesday and Thursday, 6:30–7:30 PM (60 min)". */
  describeRepeat(r: RoutineRow): string {
    const c = parseCadence(r.cadence);
    const every = c.freq === 'DAILY' ? (c.interval > 1 ? `Every ${c.interval} days` : 'Every day') : `${c.interval > 1 ? `Every ${c.interval} weeks on` : 'Every'} ${list((c.byDay ?? []).map(cap)) || 'week'}`;
    const wins = this.windows(r);
    const times = wins.length ? `, ${list([...new Set(wins.map((w) => `${clock12(w.start)}–${clock12(w.end)}`))])}` : '';
    return `${every}${times} (${r.duration_min} min)`;
  }

  /**
   * The coming occurrences of a routine from its repeat pattern: which days, the usual time, and whether a time is already blocked
   * on the calendar. Days you are away, and days while it is paused, are left out.
   */
  upcoming(r: RoutineRow, days = 14, max = 10): { date: string; weekday: string; time: string | null; blockedOnCalendar: boolean }[] {
    if (!r.active) return [];
    const c = parseCadence(r.cadence);
    const today = this.localDate(this.clock.now().getTime());
    const made = Date.parse(r.created_at);
    const anchor = Number.isNaN(made) ? today : this.localDate(made);
    const rules = loadPlanningRules(this.ctx, this.tz());
    const out: { date: string; weekday: string; time: string | null; blockedOnCalendar: boolean }[] = [];
    for (let i = 0; i < days && out.length < max; i++) {
      const d = addDays(today, i);
      if (!occursOn(c, d, anchor) || (r.paused_until && d <= r.paused_until) || rules.awayOn(d)) continue;
      const wd = WEEKDAYS[weekdayOfDate(d)]!;
      const w = this.windows(r).find((x) => x.days.includes(wd)) ?? this.windows(r)[0];
      if (this.windows(r).length && !this.windows(r).some((x) => x.days.includes(wd))) continue;
      out.push({ date: d, weekday: cap(wd), time: w ? `${clock12(w.start)}–${clock12(w.end)}` : null, blockedOnCalendar: this.instanceOnDate(r.id, d) });
    }
    return out;
  }

  private instanceOnDate(routineId: string, date: string): boolean {
    const rows = this.db.prepare('SELECT planned_start FROM routine_instances WHERE routine_id = ? AND event_id IS NOT NULL').all(routineId) as { planned_start: string }[];
    return rows.some((x) => this.localDate(Date.parse(x.planned_start)) === date);
  }

  /** Put every editable field back exactly as it was (used by "undo"). */
  restoreRow(r: RoutineRow): void {
    this.db.prepare('UPDATE routines SET name=?, description=?, cadence=?, preferred_windows=?, duration_min=?, flexibility=?, importance=?, min_frequency_goal=?, active=?, paused_until=?, updated_at=? WHERE id=?')
      .run(r.name, r.description, r.cadence, r.preferred_windows, r.duration_min, r.flexibility, r.importance, r.min_frequency_goal, r.active, r.paused_until, this.now(), r.id);
  }

  /**
   * Remove a routine and its history. Occurrences already on the calendar stay unless `removeFutureEvents` is set,
   * in which case only the future ones the Hub itself made are removed.
   */
  async delete(id: string, o: { removeFutureEvents?: boolean } = {}): Promise<{ eventsRemoved: number }> {
    if (!this.get(id)) throw new Error('No such routine.');
    let removed = 0;
    if (o.removeFutureEvents) {
      const rows = this.db.prepare('SELECT event_id FROM routine_instances WHERE routine_id = ? AND outcome IS NULL AND event_id IS NOT NULL AND planned_start > ?').all(id, this.now()) as { event_id: string }[];
      for (const r of rows) {
        const ev = this.cal.eventById(r.event_id);
        if (ev && !ev.deleted_flag && ev.created_by === 'hub') { await this.cal.deleteEvent(ev, 'this', `routine:${id}`); removed++; }
      }
    }
    this.db.prepare('DELETE FROM routine_instances WHERE routine_id = ?').run(id);
    this.db.prepare('DELETE FROM routines WHERE id = ?').run(id);
    return { eventsRemoved: removed };
  }

  /** How many occurrences a week the routine is aiming for. */
  goalPerWeek(r: RoutineRow): number {
    const m = /^(\d+)\/week$/.exec(r.min_frequency_goal ?? '');
    if (m) return Number(m[1]);
    const c = parseCadence(r.cadence);
    return c.freq === 'DAILY' ? 7 : c.byDay ? c.byDay.length : 1;
  }

  isPaused(r: RoutineRow): boolean {
    return !r.active || Boolean(r.paused_until && r.paused_until > this.localDate(this.clock.now().getTime()));
  }

  weekStart(date: string): string {
    const [y, m, d] = date.split('-').map(Number) as [number, number, number];
    const dow = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; // Monday = 0
    return new Date(Date.UTC(y, m - 1, d - dow)).toISOString().slice(0, 10);
  }

  instances(routineId: string, fromIso: string, toIso: string): InstanceRow[] {
    return this.db.prepare('SELECT * FROM routine_instances WHERE routine_id = ? AND planned_start >= ? AND planned_start < ? ORDER BY planned_start').all(routineId, fromIso, toIso) as unknown as InstanceRow[];
  }

  adherence(r: RoutineRow, atDate?: string): Adherence {
    const tz = this.tz();
    const ws = this.weekStart(atDate ?? this.localDate(this.clock.now().getTime()));
    const from = new Date(dayBounds(ws, tz).s).toISOString();
    const to = new Date(dayBounds(ws, tz).s + 7 * DAY).toISOString();
    const inst = this.instances(r.id, from, to);
    const hist = this.db.prepare("SELECT outcome FROM routine_instances WHERE routine_id = ? AND outcome IN ('done','missed') ORDER BY planned_start DESC LIMIT 20").all(r.id) as { outcome: string }[];
    let streak = 0;
    for (const h of hist) { if (h.outcome === 'missed') streak++; else break; }
    return {
      weekStart: ws, goal: this.goalPerWeek(r), done: inst.filter((x) => x.outcome === 'done').length,
      planned: inst.filter((x) => x.outcome === null).length, missed: inst.filter((x) => x.outcome === 'missed').length, consecutiveMisses: streak,
    };
  }

  /** Record how an occurrence went. No instance given = the nearest un-recorded one, or a new one for what you just did. */
  logOutcome(routineId: string, outcome: 'done' | 'skipped' | 'moved' | 'missed', o: { instanceId?: string; reason?: string | null; source?: string } = {}): InstanceRow {
    const r = this.get(routineId);
    if (!r) throw new Error('No such routine.');
    const now = this.clock.now();
    let inst: InstanceRow | undefined;
    if (o.instanceId) inst = this.db.prepare('SELECT * FROM routine_instances WHERE id = ? AND routine_id = ?').get(o.instanceId, routineId) as InstanceRow | undefined;
    else {
      const lo = new Date(now.getTime() - 36 * 3600_000).toISOString();
      const hi = new Date(now.getTime() + 18 * 3600_000).toISOString();
      inst = this.db.prepare('SELECT * FROM routine_instances WHERE routine_id = ? AND outcome IS NULL AND planned_start >= ? AND planned_start <= ? ORDER BY ABS(julianday(planned_start) - julianday(?)) LIMIT 1').get(routineId, lo, hi, now.toISOString()) as InstanceRow | undefined;
    }
    if (o.instanceId && !inst) throw new Error('No such occurrence of that routine.');
    if (!inst) {
      const id = crypto.randomUUID();
      const start = now.toISOString();
      this.db.prepare('INSERT INTO routine_instances (id, routine_id, planned_start, planned_end, outcome, reason, ts, source) VALUES (?,?,?,?,?,?,?,?)')
        .run(id, routineId, start, new Date(now.getTime() + r.duration_min * 60000).toISOString(), outcome, o.reason ?? null, start, o.source ?? 'owner');
      return this.db.prepare('SELECT * FROM routine_instances WHERE id = ?').get(id) as unknown as InstanceRow;
    }
    this.db.prepare('UPDATE routine_instances SET outcome = ?, reason = ?, ts = ? WHERE id = ?').run(outcome, o.reason ?? null, now.toISOString(), inst.id);
    return this.db.prepare('SELECT * FROM routine_instances WHERE id = ?').get(inst.id) as unknown as InstanceRow;
  }

  addInstance(routineId: string, startUtc: string, endUtc: string, eventRowId: string | null): string {
    const id = crypto.randomUUID();
    this.db.prepare('INSERT INTO routine_instances (id, routine_id, planned_start, planned_end, event_id, ts, source) VALUES (?,?,?,?,?,?,?)').run(id, routineId, startUtc, endUtc, eventRowId, this.now(), 'plan');
    return id;
  }

  /**
   * Bookkeeping, not judgement: an occurrence nobody recorded 6 hours after it ended is marked "missed" (you can correct it),
   * except during an away period, where it is simply skipped.
   */
  closeOutOverdue(): { missed: number; skippedAway: number } {
    const now = this.clock.now();
    const rules = loadPlanningRules(this.ctx, this.tz());
    const rows = this.db.prepare('SELECT * FROM routine_instances WHERE outcome IS NULL AND planned_end < ?').all(new Date(now.getTime() - 6 * 3600_000).toISOString()) as unknown as InstanceRow[];
    let missed = 0;
    let skippedAway = 0;
    for (const i of rows) {
      const away = rules.awayOn(this.localDate(Date.parse(i.planned_start)));
      this.db.prepare('UPDATE routine_instances SET outcome = ?, reason = ?, ts = ? WHERE id = ?').run(away ? 'skipped' : 'missed', away ? 'away' : 'no outcome recorded', now.toISOString(), i.id);
      if (away) skippedAway++; else missed++;
    }
    return { missed, skippedAway };
  }

  /**
   * Suggest times for the occurrences still needed this week, inside the routine's preferred windows, on different days.
   * Nothing is booked: the owner approves blocks (plan_apply / timeblock_create).
   */
  async planWeek(routineId: string, weekOf?: string): Promise<{ routineId: string; name: string; weekStart: string; needed: number; durationMinutes: number; options: Slot[]; note: string }> {
    const r = this.get(routineId);
    if (!r) throw new Error('No such routine.');
    const tz = this.tz();
    assertTimezone(tz);
    const ad = this.adherence(r, weekOf);
    const needed = Math.max(0, ad.goal - ad.done - ad.planned);
    const ws = ad.weekStart;
    const nowMs = this.clock.now().getTime();
    const weekEnd = dayBounds(ws, tz).s + 7 * DAY;
    if (this.isPaused(r)) return { routineId, name: r.name, weekStart: ws, needed, durationMinutes: r.duration_min, options: [], note: 'This routine is paused.' };
    if (needed === 0) return { routineId, name: r.name, weekStart: ws, needed, durationMinutes: r.duration_min, options: [], note: `Already ${ad.done} done and ${ad.planned} planned: the goal of ${ad.goal} this week is covered.` };
    const rules = loadPlanningRules(this.ctx, tz);
    const s = await findSlots(rules, this.cal, {
      fromUtc: new Date(Math.max(nowMs, dayBounds(ws, tz).s)).toISOString(), toUtc: new Date(weekEnd).toISOString(), durationMin: r.duration_min, count: needed * 2, notBeforeUtc: new Date(nowMs).toISOString(),
      kind: 'waking', onlyWithin: this.windows(r),
    });
    const options = s.slots.slice(0, Math.max(needed, 1) + 1);
    return { routineId, name: r.name, weekStart: ws, needed, durationMinutes: r.duration_min, options, note: options.length ? `${needed} more needed this week to reach ${ad.goal}. Nothing is booked until you approve.` : 'No free time in your preferred windows left this week. Widen the windows or skip this week.' };
  }

  /** Routines that are behind this week, with one open slot suggested; and routines missed twice in a row. */
  async attention(): Promise<{ behind: { id: string; name: string; done: number; goal: number; slot: string | null }[]; stillFit: { id: string; name: string; misses: number }[] }> {
    const behind: { id: string; name: string; done: number; goal: number; slot: string | null }[] = [];
    const stillFit: { id: string; name: string; misses: number }[] = [];
    const tz = this.tz();
    const todayDow = (new Date(`${this.localDate(this.clock.now().getTime())}T12:00:00Z`).getUTCDay() + 6) % 7;
    for (const r of this.list()) {
      if (this.isPaused(r)) continue;
      const ad = this.adherence(r);
      if (ad.consecutiveMisses >= 2) stillFit.push({ id: r.id, name: r.name, misses: ad.consecutiveMisses });
      // "behind" only from midweek on, so Monday does not nag
      const remainingDays = 6 - todayDow;
      if (ad.done + ad.planned < ad.goal && remainingDays <= 4) {
        const p = await this.planWeek(r.id);
        behind.push({ id: r.id, name: r.name, done: ad.done, goal: ad.goal, slot: p.options[0] ? p.options[0].when.replace(` (${tz})`, '') : null });
      }
    }
    return { behind, stillFit };
  }
}

export { weekdayName };
