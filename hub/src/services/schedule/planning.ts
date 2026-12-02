import type { ContextService } from '../../core/context/service.ts';
import { localToUtc } from '../../core/time.ts';

export interface Interval {
  s: number;
  e: number;
}

const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export const DEFAULT_PLANNING = { start: '09:00', end: '18:00' };

export function mergeIntervals(list: Interval[]): Interval[] {
  const xs = list.filter((i) => i.e > i.s).sort((a, b) => a.s - b.s);
  const out: Interval[] = [];
  for (const i of xs) {
    const last = out[out.length - 1];
    if (last && i.s <= last.e) last.e = Math.max(last.e, i.e);
    else out.push({ ...i });
  }
  return out;
}

export function subtractIntervals(base: Interval[], remove: Interval[]): Interval[] {
  const rm = mergeIntervals(remove);
  const out: Interval[] = [];
  for (const b of base) {
    let cur = b.s;
    for (const r of rm) {
      if (r.e <= cur || r.s >= b.e) continue;
      if (r.s > cur) out.push({ s: cur, e: r.s });
      cur = Math.max(cur, r.e);
    }
    if (cur < b.e) out.push({ s: cur, e: b.e });
  }
  return out;
}

export function intersect(a: Interval, b: Interval): Interval | null {
  const s = Math.max(a.s, b.s);
  const e = Math.min(a.e, b.e);
  return e > s ? { s, e } : null;
}

/** Local calendar dates (YYYY-MM-DD) touched by [from, to), in a timezone. */
export function localDates(fromUtc: string, toUtc: string, tz: string): string[] {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const first = fmt.format(new Date(fromUtc));
  const last = fmt.format(new Date(Date.parse(toUtc) - 1));
  const out: string[] = [];
  let cur = first;
  for (let i = 0; i < 400 && cur <= last; i++) {
    out.push(cur);
    const [y, m, d] = cur.split('-').map(Number) as [number, number, number];
    const n = new Date(Date.UTC(y, m - 1, d + 1));
    cur = n.toISOString().slice(0, 10);
  }
  return out;
}

export function weekdayName(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return DAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]!;
}

export function isWeekend(date: string): boolean {
  const w = weekdayName(date);
  return w === 'saturday' || w === 'sunday';
}

export function dayBounds(date: string, tz: string): Interval {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  return { s: Date.parse(localToUtc(`${date}T00:00`, tz)), e: Date.parse(localToUtc(`${next}T00:00`, tz)) };
}

const at = (date: string, hhmm: string, tz: string): number => Date.parse(localToUtc(`${date}T${hhmm}`, tz));

export interface AwayPeriod {
  id: string;
  from: string;
  to: string;
  label?: string;
}

export interface PlanningRules {
  tz: string;
  bufferMinutes: number;
  focusBlockLength: number;
  energy: { demanding?: string; light?: string };
  away: AwayPeriod[];
  windowsFor(date: string, kind?: 'planning' | 'waking'): Interval[];
  protectedFor(date: string): { name: string; i: Interval; importance: number }[];
  awayOn(date: string): AwayPeriod | null;
  capacityFor(date: string): number;
}

/** The owner's scheduling rules, resolved from the Context Store (with documented defaults). */
export function loadPlanningRules(ctx: ContextService, tz: string): PlanningRules {
  const hours = ctx.value<{ weekday?: { start: string; end: string }[]; weekend?: { start: string; end: string }[] }>('scheduling', 'planning_hours');
  const protectedWins = ctx.value<{ name: string; days: string[]; start: string; end: string; importance?: number }[]>('scheduling', 'protected_windows') ?? [];
  const noPlan = ctx.value<{ day: string; from?: string; to?: string }[]>('scheduling', 'no_plan_days') ?? [];
  const away: AwayPeriod[] = ctx
    .listFacts({ status: 'active', zone: 'state' })
    .filter((f) => f.key.startsWith('away:'))
    .map((f) => ({ id: f.key.slice(5), ...(f.value as { from: string; to: string; label?: string }) }));

  const awayOn = (date: string): AwayPeriod | null => away.find((a) => a.from <= date && date <= a.to) ?? null;
  const protectedFor = (date: string) =>
    protectedWins
      .filter((w) => w.days.map((d) => d.toLowerCase()).includes(weekdayName(date)))
      .map((w) => ({ name: w.name, i: { s: at(date, w.start, tz), e: at(date, w.end, tz) }, importance: w.importance ?? 2 }));

  const wake = ctx.value<{ weekday?: string; weekend?: string }>('scheduling', 'wake_time');
  const sleep = ctx.value<{ weekday?: string; weekend?: string }>('scheduling', 'sleep_time');
  const windowsFor = (date: string, kind: 'planning' | 'waking' = 'planning'): Interval[] => {
    if (awayOn(date)) return [];
    if (kind === 'waking') {
      // For social events and moves: the hours you are normally up (default 07:00-22:30), minus protected windows.
      const we = isWeekend(date);
      const w = (we ? wake?.weekend : wake?.weekday) ?? wake?.weekday ?? '07:00';
      const sl = (we ? sleep?.weekend : sleep?.weekday) ?? sleep?.weekday ?? '22:30';
      return subtractIntervals([{ s: at(date, w, tz), e: at(date, sl, tz) }], protectedFor(date).map((p) => p.i));
    }
    const configured = isWeekend(date) ? hours?.weekend : hours?.weekday;
    // Not set at all -> 09:00-18:00. Set but empty for that kind of day -> no planning that day.
    const ranges = hours ? configured ?? [] : [DEFAULT_PLANNING];
    let wins = ranges.map((r) => ({ s: at(date, r.start, tz), e: at(date, r.end, tz) }));
    const day = weekdayName(date);
    for (const np of noPlan) {
      if (np.day.toLowerCase() !== day) continue;
      const b = dayBounds(date, tz);
      wins = subtractIntervals(wins, [np.from && np.to ? { s: at(date, np.from, tz), e: at(date, np.to, tz) } : b]);
    }
    wins = subtractIntervals(wins, protectedFor(date).map((p) => p.i));
    return wins;
  };

  return {
    tz,
    bufferMinutes: ctx.value<number>('scheduling', 'buffer_minutes') ?? 10,
    focusBlockLength: ctx.value<number>('scheduling', 'focus_block_length') ?? 50,
    energy: ctx.value<{ demanding?: string; light?: string }>('scheduling', 'energy_windows') ?? {},
    away,
    windowsFor,
    protectedFor,
    awayOn,
    capacityFor: (date) => windowsFor(date).reduce((n, w) => n + (w.e - w.s) / 60000, 0),
  };
}
