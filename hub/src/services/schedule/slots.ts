import type { CalendarService, EventRow } from '../calendar/service.ts';
import { formatRange, localToUtc } from '../../core/time.ts';
import { dayBounds, intersect, localDates, mergeIntervals, subtractIntervals, weekdayName, type Interval, type PlanningRules } from './planning.ts';

export interface Slot {
  start: string;
  end: string;
  when: string;
  note: string;
}

export interface SlotQuery {
  fromUtc: string;
  toUtc: string;
  durationMin: number;
  count: number;
  bufferMin?: number;
  energy?: 'demanding' | 'light';
  /** Do not offer anything before this instant. */
  notBeforeUtc?: string;
  /** A calendar event (Apple id) to ignore, e.g. the block being moved. */
  ignoreAppleEventId?: string;
  alignMin?: number;
  /** 'planning' (default) = your planning hours; 'waking' = hours you are normally up, for moving social events. */
  kind?: 'planning' | 'waking';
  /** Only offer times inside these windows (a routine's preferred times). */
  onlyWithin?: { days: string[]; start: string; end: string }[];
}

const ALIGN_DEFAULT = 15;

/** Events that make time unavailable: timed events on planning calendars. All-day items (holidays, birthdays) do not block. */
export function blockingIntervals(cal: CalendarService, events: EventRow[], bufferMin: number, ignoreAppleId?: string): Interval[] {
  const planning = new Set(cal.visibleCalendars().filter((c) => c.include_in_planning).map((c) => c.id));
  return events
    .filter((e) => planning.has(e.calendar_id) && !e.all_day && e.apple_event_id !== ignoreAppleId)
    .map((e) => ({ s: Date.parse(e.start_utc) - bufferMin * 60000, e: Date.parse(e.end_utc) + bufferMin * 60000 }));
}

export function freeWindows(rules: PlanningRules, cal: CalendarService, events: EventRow[], q: SlotQuery): Interval[] {
  const buffer = q.bufferMin ?? rules.bufferMinutes;
  const busy = mergeIntervals(blockingIntervals(cal, events, buffer, q.ignoreAppleEventId));
  const range: Interval = { s: Math.max(Date.parse(q.fromUtc), q.notBeforeUtc ? Date.parse(q.notBeforeUtc) : 0), e: Date.parse(q.toUtc) };
  const out: Interval[] = [];
  for (const d of localDates(q.fromUtc, q.toUtc, rules.tz)) {
    for (const w of rules.windowsFor(d, q.kind ?? 'planning')) {
      const clipped = intersect(w, range);
      if (!clipped) continue;
      let pieces = subtractIntervals([clipped], busy);
      if (q.onlyWithin) {
        const wd = weekdayName(d);
        const allowed = q.onlyWithin.filter((x) => x.days.includes(wd)).map((x) => ({ s: Date.parse(localToUtc(`${d}T${x.start}`, rules.tz)), e: Date.parse(localToUtc(`${d}T${x.end}`, rules.tz)) }));
        pieces = pieces.flatMap((pc) => allowed.map((a) => intersect(pc, a)).filter((x): x is Interval => x !== null));
      }
      out.push(...pieces);
    }
  }
  return out.filter((i) => i.e - i.s >= q.durationMin * 60000);
}

/** Up to `count` options, spread over different windows, honouring buffers, planning hours, protected windows, no-plan days and away periods. */
export async function findSlots(
  rules: PlanningRules,
  cal: CalendarService,
  q: SlotQuery,
): Promise<{ slots: Slot[]; stale: boolean; staleSince: string | null; freeMinutes: number }> {
  const widen = (q.bufferMin ?? rules.bufferMinutes) * 60000;
  const fresh = await cal.eventsFresh(new Date(Date.parse(q.fromUtc) - widen - 86400_000).toISOString(), new Date(Date.parse(q.toUtc) + widen + 86400_000).toISOString());
  const wins = freeWindows(rules, cal, fresh.events, q);
  const align = (q.alignMin ?? ALIGN_DEFAULT) * 60000;
  const hourLocal = (ms: number): number => Number(new Intl.DateTimeFormat('en-US', { timeZone: rules.tz, hour: 'numeric', hourCycle: 'h23' }).format(new Date(ms)));
  const cands = wins.map((w) => {
    const start = Math.ceil(w.s / align) * align;
    return { start, win: w };
  }).filter((c) => c.start + q.durationMin * 60000 <= c.win.e);
  const rank = (start: number): number => {
    if (!q.energy) return 0;
    const h = hourLocal(start);
    const want = q.energy === 'demanding' ? (rules.energy.demanding ?? 'morning') : (rules.energy.light ?? 'afternoon');
    const ok = want === 'morning' ? h < 12 : want === 'afternoon' ? h >= 12 && h < 17 : h >= 17;
    return ok ? 0 : 1;
  };
  // First pass: the best option on each different day; second pass: fill up with the next-best ones.
  const dayOf = (ms: number): string => new Intl.DateTimeFormat('en-CA', { timeZone: rules.tz }).format(new Date(ms));
  const ordered = [...cands].sort((a, b) => rank(a.start) - rank(b.start) || a.start - b.start);
  const picked: typeof cands = [];
  const days = new Set<string>();
  for (const c of ordered) {
    if (picked.length >= q.count) break;
    if (!days.has(dayOf(c.start))) { days.add(dayOf(c.start)); picked.push(c); }
  }
  for (const c of ordered) {
    if (picked.length >= q.count) break;
    if (!picked.includes(c)) picked.push(c);
  }
  const slots: Slot[] = picked.sort((a, b) => a.start - b.start).map((c) => {
    const start = new Date(c.start).toISOString();
    const end = new Date(c.start + q.durationMin * 60000).toISOString();
    return { start, end, when: formatRange(start, end, rules.tz), note: rank(c.start) === 0 && q.energy ? `fits your ${q.energy === 'demanding' ? 'focus' : 'light-task'} time` : '' };
  });
  const freeMinutes = Math.round(wins.reduce((n, w) => n + (w.e - w.s) / 60000, 0));
  return { slots, stale: fresh.stale, staleSince: fresh.staleSince, freeMinutes };
}

export { dayBounds };
