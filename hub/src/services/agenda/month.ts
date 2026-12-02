import type { App } from '../../app.ts';
import { addDays, localDate, localToUtc } from '../../core/time.ts';
import { occursOn, parseCadence, type Cadence } from '../schedule/routines.ts';

export const LAYERS = ['events', 'tasks', 'routines', 'commitments', 'trips', 'away', 'workouts'] as const;
export type Layer = (typeof LAYERS)[number];
export type ItemKind = 'event' | 'task' | 'routine' | 'commitment' | 'trip' | 'travel' | 'away' | 'workout';

export interface AgendaItem {
  id: string;
  kind: ItemKind;
  date: string;
  /** Last day, for things that span several days (inclusive). */
  endDate?: string;
  allDay: boolean;
  time?: string;
  endTime?: string;
  title: string;
  detail?: string;
  /** Part of a repeating pattern (a repeating event, a routine, a standing commitment). */
  recurring: boolean;
  /** For tasks and routines: open, done, missed, planned... */
  status?: string;
  /** A projection of a pattern, not something that is booked. */
  projected?: boolean;
  source: string;
  link?: string;
}

export interface MonthView {
  month: string;
  from: string;
  to: string;
  today: string;
  timezone: string;
  layers: Layer[];
  days: Record<string, AgendaItem[]>;
  counts: Record<string, number>;
  stale: boolean;
  note: string | null;
}

const clock12 = (t: string): string => { const [h, m] = t.split(':').map(Number) as [number, number]; return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const hhmm = (utc: string, tz: string): string => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(utc));
const lastDayOf = (month: string): string => { const [y, m] = month.split('-').map(Number) as [number, number]; return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const weekdayOf = (d: string): number => new Date(`${d}T12:00:00Z`).getUTCDay();
const NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
export { occursOn };

const eachDay = (from: string, to: string): string[] => { const out: string[] = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; };

/**
 * Everything happening in one month, merged into one list per day: calendar events (including repeating ones, which Apple has already
 * expanded), tasks that fall due, routines (what is booked, how it went, and what the pattern projects), standing commitments,
 * trips, away periods, and optionally workouts. Read only; nothing here changes anything.
 */
export async function buildMonth(app: App, month: string, wanted: Layer[]): Promise<MonthView> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('month must look like 2026-10.');
  const tz = app.plans.tz();
  const first = `${month}-01`, last = lastDayOf(month);
  const today = localDate(app.clock.now().toISOString(), tz);
  const fromUtc = localToUtc(`${first}T00:00`, tz), toUtc = localToUtc(`${addDays(last, 1)}T00:00`, tz);
  const on = new Set<Layer>(wanted);
  const days: Record<string, AgendaItem[]> = Object.fromEntries(eachDay(first, last).map((d) => [d, []]));
  const counts: Record<string, number> = {};
  const put = (it: AgendaItem): void => {
    const end = it.endDate && it.endDate > it.date ? it.endDate : it.date;
    for (const d of eachDay(it.date < first ? first : it.date, end > last ? last : end)) days[d]!.push(it);
    counts[it.kind] = (counts[it.kind] ?? 0) + 1;
  };
  let stale = false;
  let note: string | null = null;

  // things other layers already show, so nothing appears twice
  const claimed = new Set<string>();
  const instRows = on.has('routines')
    ? (app.db.prepare('SELECT ri.id, ri.routine_id, ri.planned_start, ri.planned_end, ri.event_id, ri.outcome, r.name, r.duration_min FROM routine_instances ri JOIN routines r ON r.id = ri.routine_id WHERE ri.planned_start >= ? AND ri.planned_start < ?').all(fromUtc, toUtc) as { id: string; routine_id: string; planned_start: string; planned_end: string; event_id: string | null; outcome: string | null; name: string; duration_min: number }[])
    : [];
  for (const r of instRows) if (r.event_id) claimed.add(r.event_id);
  const trips = on.has('trips') ? app.travel.listTrips({ includeFinished: true }).filter((t) => t.start_date && t.end_date && t.start_date <= last && t.end_date >= first && t.status !== 'cancelled') : [];
  const segs = trips.flatMap((t) => app.travel.segments(t.id).filter((s) => s.status !== 'cancelled').map((s) => ({ t, s })));
  for (const t of trips) if (t.banner_ref) claimed.add(t.banner_ref);
  for (const { s } of segs) if (s.event_ref) claimed.add(s.event_ref);

  // ---- calendar events ----
  if (on.has('events')) {
    const fresh = await app.calendar.eventsFresh(fromUtc, toUtc);
    stale = fresh.stale;
    if (stale) note = 'The calendar could not be reached just now, so this may be out of date.';
    for (const e of fresh.events) {
      if (claimed.has(e.id)) continue;
      const etz = e.timezone ?? tz;
      const date = localDate(e.start_utc, e.all_day ? etz : tz);
      const endDate = e.all_day ? localDate(new Date(Date.parse(e.end_utc) - 1).toISOString(), etz) : localDate(new Date(Date.parse(e.end_utc) - 1).toISOString(), tz);
      let cal = 'Calendar';
      try { cal = app.calendar.calendarById(e.calendar_id).name; } catch { /* a removed calendar */ }
      // only all-day events stretch over several days; a timed one that runs past midnight stays on the day it starts
      const past = !e.all_day && endDate > date ? `until ${clock12(hhmm(e.end_utc, tz))} the next day` : null;
      put({ id: `event:${e.id}`, kind: 'event', date, ...(e.all_day && endDate > date ? { endDate } : {}), allDay: Boolean(e.all_day), ...(e.all_day ? {} : { time: hhmm(e.start_utc, tz), ...(past ? {} : { endTime: hhmm(e.end_utc, tz) }) }), title: e.title_display, detail: [e.location_text, past].filter(Boolean).join(' · ') || undefined, recurring: Boolean(e.is_recurring), source: e.created_by === 'hub' ? 'Hub' : cal });
    }
  }

  // ---- tasks ----
  if (on.has('tasks')) {
    for (const t of app.tasks.list({ includeDone: true })) {
      if (!t.due_at || t.due_at < fromUtc || t.due_at >= toUtc) continue;
      const date = localDate(t.due_at, tz);
      const done = t.status === 'done';
      put({ id: `task:${t.id}`, kind: 'task', date, allDay: Boolean(t.due_all_day), ...(t.due_all_day ? {} : { time: hhmm(t.due_at, tz) }), title: t.title, detail: t.deadline_type === 'hard' ? 'Hard deadline' : undefined, recurring: false, status: done ? 'done' : date < today ? 'overdue' : 'open', source: 'Tasks' });
    }
  }

  // ---- routines: what is booked, how it went, and what the pattern projects ----
  if (on.has('routines')) {
    const booked = new Set<string>();
    for (const r of instRows) {
      const date = localDate(r.planned_start, tz);
      booked.add(`${r.routine_id}|${date}`);
      put({ id: `routine:${r.id}`, kind: 'routine', date, allDay: false, time: hhmm(r.planned_start, tz), endTime: hhmm(r.planned_end, tz), title: r.name, recurring: true, status: r.outcome ?? 'planned', source: 'Routine' });
    }
    const away = app.context.listFacts({ status: 'active', zone: 'state' }).filter((f) => f.key.startsWith('away:')).map((f) => f.value as { from: string; to: string });
    for (const r of app.routines.list(true)) {
      if (!r.active) continue;
      let c: Cadence;
      try { c = parseCadence(r.cadence); } catch { continue; }
      const anchor = localDate(r.created_at, tz);
      const win = app.routines.windows(r)[0];
      for (const d of eachDay(first, last)) {
        if (d < today || booked.has(`${r.id}|${d}`) || !occursOn(c, d, anchor)) continue;
        if (r.paused_until && d <= r.paused_until) continue;
        if (away.some((a) => a.from <= d && d <= a.to)) continue;
        if (win && !win.days.includes(NAMES[weekdayOf(d)]!)) continue;
        const fixed = r.flexibility === 'fixed';
        put({ id: `routine-proj:${r.id}:${d}`, kind: 'routine', date: d, allDay: !win, ...(win ? { time: win.start, endTime: win.end } : {}), title: r.name, detail: fixed ? `Fixed time · ${r.duration_min} min · not blocked on the Hub calendar` : `Not booked yet · ${r.duration_min} min${win ? ` · preferably ${clock12(win.start)}–${clock12(win.end)}` : ''}`, recurring: true, projected: !fixed, status: fixed ? 'scheduled' : 'projected', source: 'Routine' });
      }
    }
  }

  // ---- standing commitments (a weekly class, pickups) ----
  if (on.has('commitments')) {
    for (const r of app.db.prepare('SELECT id, name, cadence, duration_min, paused_until, created_at FROM recurring_commitments WHERE active = 1').all() as { id: string; name: string; cadence: string; duration_min: number | null; paused_until: string | null; created_at: string }[]) {
      let c: Cadence;
      try { c = parseCadence(r.cadence); } catch { continue; }
      const anchor = localDate(r.created_at, tz);
      for (const d of eachDay(first, last)) {
        if (!occursOn(c, d, d < anchor ? d : anchor) || (r.paused_until && d <= r.paused_until)) continue;
        put({ id: `commitment:${r.id}:${d}`, kind: 'commitment', date: d, allDay: true, title: r.name, detail: r.duration_min ? `${r.duration_min} min` : undefined, recurring: true, projected: true, source: 'Standing commitment' });
      }
    }
  }

  // ---- trips and their parts ----
  for (const t of trips) put({ id: `trip:${t.id}`, kind: 'trip', date: t.start_date!, endDate: t.end_date!, allDay: true, title: t.name, detail: [t.destination, t.status].filter(Boolean).join(' · '), recurring: false, status: t.status, source: 'Trip', link: `#/trips/${t.id}` });
  for (const { t, s } of segs) {
    const date = s.start_local.slice(0, 10);
    const label = ({ flight: 'Flight', lodging: 'Check in', ground: 'Travel', activity: '', other: '' } as Record<string, string>)[s.kind] ?? '';
    put({ id: `seg:${s.id}`, kind: 'travel', date, allDay: false, time: s.start_local.slice(11, 16), ...(s.end_local && s.end_local.slice(0, 10) === date && s.kind !== 'lodging' ? { endTime: s.end_local.slice(11, 16) } : {}), title: `${label ? `${label}: ` : ''}${s.title}`, detail: [s.from_place && s.to_place ? `${s.from_place} → ${s.to_place}` : null, `${t.name}`, s.kind === 'flight' && s.end_local && s.end_local.slice(0, 10) !== date ? `lands ${s.end_local.slice(0, 10)} ${clock12(s.end_local.slice(11, 16))} local` : null].filter(Boolean).join(' · '), recurring: false, status: s.status, source: 'Trip', link: `#/trips/${t.id}` });
    if (s.kind === 'lodging' && s.end_local) put({ id: `seg-out:${s.id}`, kind: 'travel', date: s.end_local.slice(0, 10), allDay: false, time: s.end_local.slice(11, 16), title: `Check out: ${s.title}`, detail: t.name, recurring: false, status: s.status, source: 'Trip', link: `#/trips/${t.id}` });
  }

  // ---- away periods (a trip's own away period is shown as the trip) ----
  if (on.has('away')) {
    for (const f of app.context.listFacts({ status: 'active', zone: 'state' })) {
      if (!f.key.startsWith('away:') || f.key.startsWith('away:trip-')) continue;
      const v = f.value as { from: string; to: string; label?: string };
      if (v.from > last || v.to < first) continue;
      put({ id: `away:${f.key}`, kind: 'away', date: v.from, endDate: v.to, allDay: true, title: v.label ? `Away: ${v.label}` : 'Away', recurring: false, source: 'Away' });
    }
  }

  // ---- workouts from Health (off unless asked for) ----
  if (on.has('workouts')) {
    for (const w of app.health.store.db.prepare('SELECT id, activity, start_utc, local_date, duration_min FROM workouts WHERE local_date >= ? AND local_date <= ?').all(first, last) as { id: string; activity: string; start_utc: string; local_date: string; duration_min: number }[]) {
      put({ id: `workout:${w.id}`, kind: 'workout', date: w.local_date, allDay: false, time: hhmm(w.start_utc, tz), title: w.activity, detail: `${Math.round(w.duration_min)} min`, recurring: false, source: 'Health' });
    }
  }

  const rank = (i: AgendaItem): number => (i.endDate && i.endDate > i.date ? 0 : i.allDay ? 1 : 2);
  for (const d of Object.keys(days)) days[d]!.sort((a, b) => rank(a) - rank(b) || (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title));
  return { month, from: first, to: last, today, timezone: tz, layers: [...on], days, counts, stale, note };
}
