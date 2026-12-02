import crypto from 'node:crypto';
import type { Clock } from '../../core/clock.ts';
import type { ContextService } from '../../core/context/service.ts';
import type { Db } from '../../core/db/index.ts';
import { formatRange } from '../../core/time.ts';
import type { CalendarService, EventRow } from '../calendar/service.ts';
import type { TaskRow, TaskService } from '../tasks/service.ts';
import type { TimeBlockService } from './blocks.ts';
import { dayBounds, loadPlanningRules, localDates, type Interval } from './planning.ts';
import { findSlots, type Slot } from './slots.ts';
import { localToUtc } from '../../core/time.ts';
import { DEFAULT_EFFORT_MIN, triage, type Triage } from './triage.ts';

export type ConflictType = 'overlap' | 'overload' | 'deadline_risk' | 'away_conflict' | 'routine_collision' | 'protected_window';
export type Severity = 'low' | 'medium' | 'high' | 'critical';

export interface ConflictOption {
  label: string;
  /** Concrete proposal, when there is one (a new time slot). */
  slot?: Slot;
  moveItem?: string;
  /** For a task: the first day after the away period when you could do it. */
  suggestedDate?: string;
}

export interface Conflict {
  id: string;
  type: ConflictType;
  severity: Severity;
  summary: string;
  items: { kind: 'event' | 'task' | 'routine'; id: string; title: string; start?: string; end?: string; blockId?: string }[];
  options: ConflictOption[];
  recommendation: string;
  triage?: Triage;
  /** True when the only thing that needs to move is a Hub-made flexible block, so it can be fixed without bothering you. */
  safeToAutoAdjust: boolean;
  dedupeKey: string;
}

const HOUR = 3600_000;
const DAY = 86400_000;

function severityFor(startMs: number, nowMs: number): Severity {
  const d = startMs - nowMs;
  if (d < 2 * HOUR) return 'critical';
  if (d < 72 * HOUR) return 'high';
  if (d < 7 * 24 * HOUR) return 'medium';
  return 'low';
}

export class ConflictService {
  private db: Db;
  private cal: CalendarService;
  private tasks: TaskService;
  private blocks: TimeBlockService;
  private ctx: ContextService;
  private clock: Clock;
  private defaultTz: string;

  constructor(db: Db, cal: CalendarService, tasks: TaskService, blocks: TimeBlockService, ctx: ContextService, clock: Clock, defaultTz: string) {
    this.db = db;
    this.cal = cal;
    this.tasks = tasks;
    this.blocks = blocks;
    this.ctx = ctx;
    this.clock = clock;
    this.defaultTz = defaultTz;
  }

  private tz(): string {
    return this.ctx.value<string>('profile', 'home_timezone') ?? this.defaultTz;
  }

  /** Look at the next `days` days (default 14) and report every conflict, each with options and a recommendation. */
  async scan(days = 14): Promise<{ conflicts: Conflict[]; stale: boolean; staleSince: string | null }> {
    const nowMs = this.clock.now().getTime();
    const fromUtc = new Date(nowMs).toISOString();
    const toUtc = new Date(nowMs + days * 24 * HOUR).toISOString();
    const tz = this.tz();
    const rules = loadPlanningRules(this.ctx, tz);
    const fresh = await this.cal.eventsFresh(new Date(nowMs - 24 * HOUR).toISOString(), toUtc);
    const planning = new Set(this.cal.visibleCalendars().filter((c) => c.include_in_planning).map((c) => c.id));
    const timed = fresh.events.filter((e) => planning.has(e.calendar_id) && !e.all_day);
    const blockByEvent = new Map(this.blocks.active().map((b) => [b.event_id, b]));
    const found: Conflict[] = [];

    const evItem = (e: EventRow) => ({ kind: 'event' as const, id: e.id, title: e.title_display, start: e.start_utc, end: e.end_utc, blockId: blockByEvent.get(e.id)?.id });

    // ---- overlaps ----
    for (let i = 0; i < timed.length; i++) {
      for (let j = i + 1; j < timed.length; j++) {
        const a = timed[i]!;
        const b = timed[j]!;
        if (a.apple_event_id === b.apple_event_id) continue;
        const s = Math.max(Date.parse(a.start_utc), Date.parse(b.start_utc));
        const e = Math.min(Date.parse(a.end_utc), Date.parse(b.end_utc));
        if (e <= s || e <= nowMs) continue;
        const [first, second] = [a, b].sort((x, y) => x.id.localeCompare(y.id)) as [EventRow, EventRow];
        const blockA = blockByEvent.get(a.id);
        const blockB = blockByEvent.get(b.id);
        // Who should move? A Hub-made flexible block first; else the one that is not recurring and has no other attendees.
        const movable = blockA && a.flexibility === 'flexible' ? a : blockB && b.flexibility === 'flexible' ? b : [a, b].find((x) => !x.is_recurring && !x.has_attendees && x.created_by === 'hub') ?? [a, b].find((x) => !x.is_recurring && !x.has_attendees) ?? null;
        const other = movable === a ? b : a;
        const options: ConflictOption[] = [];
        let recommendation = '';
        if (movable) {
          const dur = Math.round((Date.parse(movable.end_utc) - Date.parse(movable.start_utc)) / 60000);
          const dayStart = dayBounds(new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(movable.start_utc)), tz).s;
          const slots = await findSlots(rules, this.cal, {
            fromUtc: new Date(Math.max(dayStart, nowMs)).toISOString(), toUtc: new Date(dayStart + 4 * 24 * HOUR).toISOString(), durationMin: dur, count: 3,
            ignoreAppleEventId: movable.apple_event_id, notBeforeUtc: fromUtc, kind: 'waking',
          });
          const dayEnd = dayBounds(new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(movable.start_utc)), tz).e;
          const afterProbe = await findSlots(rules, this.cal, { fromUtc: other.end_utc, toUtc: new Date(dayEnd).toISOString(), durationMin: dur, count: 1, ignoreAppleEventId: movable.apple_event_id, notBeforeUtc: fromUtc, kind: 'waking' });
          const sameDayAfter: Slot | undefined = afterProbe.slots[0];
          // Same clock time on the next days, if free: usually the least disruptive change.
          const localStart = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(movable.start_utc));
          const part = (t: string): string => localStart.find((p) => p.type === t)!.value;
          let sameTime: Slot | undefined;
          for (let k = 1; k <= 3 && !sameTime; k++) {
            const d0 = new Date(Date.UTC(Number(part('year')), Number(part('month')) - 1, Number(part('day')) + k)).toISOString().slice(0, 10);
            const startUtc = localToUtc(`${d0}T${part('hour')}:${part('minute')}`, tz);
            const probe = await findSlots(rules, this.cal, { fromUtc: startUtc, toUtc: new Date(Date.parse(startUtc) + dur * 60000).toISOString(), durationMin: dur, count: 1, ignoreAppleEventId: movable.apple_event_id, notBeforeUtc: fromUtc, kind: 'waking', alignMin: 5 });
            if (probe.slots[0]?.start === startUtc) sameTime = probe.slots[0];
          }
          if (sameDayAfter) options.push({ label: `Move "${movable.title_display}" to ${sameDayAfter.when}`, slot: sameDayAfter, moveItem: movable.id });
          if (sameTime) options.push({ label: `Move "${movable.title_display}" to the same time on another day: ${sameTime.when}`, slot: sameTime, moveItem: movable.id });
          // Only fall back to generic "earliest free time" if neither of the natural options exists.
          if (!sameDayAfter && !sameTime) for (const s2 of slots.slots.slice(0, 2)) options.push({ label: `Move "${movable.title_display}" to ${s2.when}`, slot: s2, moveItem: movable.id });
          const best = other.is_recurring ? sameTime ?? sameDayAfter ?? slots.slots[0] : sameDayAfter ?? sameTime ?? slots.slots[0];
          recommendation = best
            ? `I would move "${movable.title_display}" to ${best.when}${other.is_recurring ? `, since "${other.title_display}" is a recurring commitment` : ''}.`
            : '';
        }
        options.push({ label: `Keep both as they are (you handle the clash)` });
        if (!movable) recommendation = 'Both items are fixed or involve other people, so this is your call; I will not move either.';
        else if (other.is_recurring) options.push({ label: `Skip "${other.title_display}" this time (you would need to cancel it yourself)` });
        const safe = Boolean(movable && blockByEvent.get(movable.id) && movable.flexibility === 'flexible');
        found.push({
          id: '', type: 'overlap', severity: severityFor(s, nowMs),
          summary: `"${a.title_display}" and "${b.title_display}" overlap (${formatRange(new Date(s).toISOString(), new Date(e).toISOString(), tz)}).`,
          items: [evItem(a), evItem(b)], options, recommendation, safeToAutoAdjust: safe, dedupeKey: `overlap:${first.id}|${second.id}`,
        });
      }
    }

    // ---- protected-window clashes ----
    for (const d of localDates(fromUtc, toUtc, tz)) {
      for (const pw of rules.protectedFor(d)) {
        for (const e of timed) {
          const s = Math.max(Date.parse(e.start_utc), pw.i.s);
          const en = Math.min(Date.parse(e.end_utc), pw.i.e);
          if (en <= s || en <= nowMs) continue;
          const blk = blockByEvent.get(e.id);
          found.push({
            id: '', type: 'protected_window', severity: blk ? 'medium' : 'low',
            summary: `"${e.title_display}" falls inside your protected time "${pw.name}" on ${d}.`,
            items: [evItem(e)], options: [{ label: blk ? 'Move this block out of the protected window' : 'Keep it (you scheduled it yourself)' }],
            recommendation: blk ? 'I can move my own block out of that window.' : 'This is your own commitment, so I will leave it unless you say otherwise.',
            safeToAutoAdjust: Boolean(blk), dedupeKey: `protected:${e.id}:${pw.name}:${d}`,
          });
        }
      }
    }

    // ---- tasks: deadline risk and overload ----
    const open = this.tasks.list({}).filter((t) => t.status !== 'done' && t.status !== 'dropped');
    const dueMs = (t: TaskRow): number | null => {
      if (!t.due_at) return null;
      if (!t.due_all_day) return Date.parse(t.due_at);
      const date = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(t.due_at));
      return dayBounds(date, tz).e - 1;
    };
    for (const t of open) {
      const due = dueMs(t);
      if (due === null || t.deadline_type !== 'hard' || due < nowMs || due > nowMs + 7 * 24 * HOUR) continue;
      if (t.status === 'scheduled') continue;
      const hours = (due - nowMs) / HOUR;
      const sev: Severity = hours <= 4 ? 'critical' : hours <= 24 ? 'high' : hours <= 72 ? 'medium' : 'low';
      const dur = t.effort_minutes ?? DEFAULT_EFFORT_MIN;
      const slots = await findSlots(rules, this.cal, { fromUtc, toUtc: new Date(due).toISOString(), durationMin: dur, count: 2 });
      found.push({
        id: '', type: 'deadline_risk', severity: sev,
        summary: `"${t.title}" is a hard deadline due ${formatRange(new Date(due - 1).toISOString(), new Date(due).toISOString(), tz).split(' – ')[0]} and has no time scheduled.`,
        items: [{ kind: 'task', id: t.id, title: t.title }],
        options: [...slots.slots.map((s): ConflictOption => ({ label: `Block ${dur} min at ${s.when}`, slot: s })), ...(slots.slots.length ? [] : [{ label: 'No free time before the deadline: decide what to move or drop' }])],
        recommendation: slots.slots[0] ? 'I would block the first option now.' : 'There is no free slot before the deadline; something has to give.',
        safeToAutoAdjust: false, dedupeKey: `deadline:${t.id}`,
      });
    }
    const byDay = new Map<string, TaskRow[]>();
    for (const t of open) {
      const due = dueMs(t);
      if (due === null || t.status === 'scheduled') continue;
      const d = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(due - 1));
      if (d < localDates(fromUtc, toUtc, tz)[0]! || due > Date.parse(toUtc)) continue;
      byDay.set(d, [...(byDay.get(d) ?? []), t]);
    }
    for (const d of localDates(fromUtc, toUtc, tz)) {
      const wins: Interval[] = rules.windowsFor(d);
      const capacity = wins.reduce((n, w) => n + (w.e - w.s) / 60000, 0);
      const meetingMin = timed.reduce((n, e) => {
        let m = 0;
        for (const w of wins) m += Math.max(0, Math.min(Date.parse(e.end_utc), w.e) - Math.max(Date.parse(e.start_utc), w.s)) / 60000;
        return n + m;
      }, 0);
      const dayTasks = byDay.get(d) ?? [];
      const taskMin = dayTasks.reduce((n, t) => n + (t.effort_minutes ?? DEFAULT_EFFORT_MIN), 0);
      if (capacity === 0 && dayTasks.length === 0) continue;
      if (meetingMin + taskMin <= capacity || (capacity === 0 && dayTasks.length === 0)) continue;
      const tri = triage(dayTasks, Math.max(0, capacity - meetingMin));
      const dayStart = dayBounds(d, tz).s;
      found.push({
        id: '', type: 'overload', severity: severityFor(dayStart, nowMs),
        summary: `${d} is overloaded: about ${Math.round((meetingMin + taskMin) / 6) / 10} hours of events and tasks for ${Math.round(capacity / 6) / 10} hours of planning time.`,
        items: dayTasks.map((t) => ({ kind: 'task' as const, id: t.id, title: t.title })),
        options: [{ label: 'Choose what to do, defer or drop (see the suggested triage)' }],
        recommendation: tri.note, triage: tri, safeToAutoAdjust: false, dedupeKey: `overload:${d}`,
      });
    }

    // ---- away periods ----
    for (const a of rules.away) {
      const aStart = dayBounds(a.from, tz).s;
      const aEnd = dayBounds(a.to, tz).e;
      if (aEnd < nowMs || aStart > Date.parse(toUtc)) continue;
      // The first day you are back and have planning time.
      let backDate: string | null = null;
      for (let k = 0; k < 14 && !backDate; k++) {
        const dt = new Date(aEnd + k * DAY + 12 * HOUR).toISOString().slice(0, 10);
        if (rules.windowsFor(dt).length) backDate = dt;
      }
      for (const e of timed) {
        if (Date.parse(e.end_utc) <= aStart || Date.parse(e.start_utc) >= aEnd) continue;
        const dur = Math.round((Date.parse(e.end_utc) - Date.parse(e.start_utc)) / 60000);
        const slot = await findSlots(rules, this.cal, { fromUtc: new Date(aEnd).toISOString(), toUtc: new Date(aEnd + 14 * DAY).toISOString(), durationMin: dur, count: 1, ignoreAppleEventId: e.apple_event_id, notBeforeUtc: fromUtc, kind: 'waking' });
        const options: ConflictOption[] = [];
        if (slot.slots[0]) options.push({ label: `Move "${e.title_display}" to ${slot.slots[0].when}${e.has_attendees ? ' (it has other attendees: you would need to tell them)' : ''}`, slot: slot.slots[0], moveItem: e.id });
        options.push({ label: 'Keep it (for example, it is something you will do remotely)' });
        found.push({
          id: '', type: 'away_conflict', severity: severityFor(Math.max(aStart, Date.parse(e.start_utc)), nowMs),
          summary: `"${e.title_display}" is during your away period ${a.from} to ${a.to}${a.label ? ` (${a.label})` : ''}.`,
          items: [evItem(e)], options, recommendation: slot.slots[0] ? `I would move it to ${slot.slots[0].when}, but nothing changes until you say so.` : 'I could not find a free slot after you are back; tell me when you want it.',
          safeToAutoAdjust: false, dedupeKey: `away:${a.id}:${e.id}`,
        });
      }
      for (const t of open) {
        const due = dueMs(t);
        if (!t.context || !['home', 'errand'].includes(t.context) || due === null || due < aStart || due >= aEnd) continue;
        found.push({
          id: '', type: 'away_conflict', severity: 'medium',
          summary: `"${t.title}" needs you at home/out and is due while you are away (${a.from} to ${a.to}).`,
          items: [{ kind: 'task', id: t.id, title: t.title }],
          options: [...(backDate ? [{ label: `Move the due date to ${backDate} (your first day back)`, suggestedDate: backDate }] : []), { label: 'Keep it (someone else can do it)' }],
          recommendation: backDate ? `I would move it to ${backDate}, but nothing changes until you say so.` : 'I would move it to after you return.', safeToAutoAdjust: false, dedupeKey: `away:${a.id}:${t.id}`,
        });
      }
      const awayInst = this.db.prepare("SELECT ri.id, ri.planned_start, ri.planned_end, r.name FROM routine_instances ri JOIN routines r ON r.id = ri.routine_id WHERE ri.outcome IS NULL AND ri.planned_start >= ? AND ri.planned_start < ?").all(new Date(aStart).toISOString(), new Date(aEnd).toISOString()) as { id: string; planned_start: string; planned_end: string; name: string }[];
      for (const r of awayInst) {
        found.push({
          id: '', type: 'away_conflict', severity: 'low', summary: `Your routine "${r.name}" (${formatRange(r.planned_start, r.planned_end, tz)}) falls in your away period.`,
          items: [{ kind: 'routine', id: r.id, title: r.name, start: r.planned_start, end: r.planned_end }], options: [{ label: 'Skip it while you are away' }, { label: 'Keep it (you will do it while away)' }],
          recommendation: 'I would skip it while you are away; I will not count it as a miss.', safeToAutoAdjust: false, dedupeKey: `away:${a.id}:${r.id}`,
        });
      }
    }

    // ---- routine instances colliding with fixed events ----
    const inst = this.db.prepare("SELECT ri.id, ri.planned_start, ri.planned_end, r.name FROM routine_instances ri JOIN routines r ON r.id = ri.routine_id WHERE ri.outcome IS NULL AND ri.planned_end > ? AND ri.planned_start < ?").all(fromUtc, toUtc) as { id: string; planned_start: string; planned_end: string; name: string }[];
    for (const r of inst) {
      for (const e of timed) {
        if (e.created_by === 'hub' || Date.parse(e.end_utc) <= Date.parse(r.planned_start) || Date.parse(e.start_utc) >= Date.parse(r.planned_end)) continue;
        found.push({
          id: '', type: 'routine_collision', severity: severityFor(Date.parse(r.planned_start), nowMs),
          summary: `Your routine "${r.name}" (${formatRange(r.planned_start, r.planned_end, tz)}) collides with "${e.title_display}".`,
          items: [{ kind: 'routine', id: r.id, title: r.name, start: r.planned_start, end: r.planned_end }, evItem(e)],
          options: [{ label: `Move the routine to another time` }, { label: 'Skip the routine this time' }],
          recommendation: 'I would move the routine; the other item is a fixed commitment.', safeToAutoAdjust: false, dedupeKey: `routine:${r.id}:${e.id}`,
        });
      }
    }

    // ---- persist: new ones open, vanished ones resolved, ignored ones stay quiet ----
    const nowIso = this.clock.now().toISOString();
    const keys = new Set(found.map((c) => c.dedupeKey));
    const outList: Conflict[] = [];
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const c of found) {
        const ign = this.db.prepare("SELECT id FROM conflicts WHERE dedupe_key = ? AND status = 'ignored'").get(c.dedupeKey);
        if (ign) continue;
        const open = this.db.prepare("SELECT id FROM conflicts WHERE dedupe_key = ? AND status = 'open'").get(c.dedupeKey) as { id: string } | undefined;
        if (open) {
          c.id = open.id;
          this.db.prepare('UPDATE conflicts SET summary = ?, severity = ?, items_involved = ?, options_offered = ? WHERE id = ?').run(c.summary, c.severity, JSON.stringify(c.items), JSON.stringify(c.options), open.id);
        } else {
          c.id = crypto.randomUUID();
          this.db.prepare("INSERT INTO conflicts (id, dedupe_key, type, items_involved, severity, summary, detected_at, status, options_offered) VALUES (?,?,?,?,?,?,?, 'open', ?)").run(c.id, c.dedupeKey, c.type, JSON.stringify(c.items), c.severity, c.summary, nowIso, JSON.stringify(c.options));
        }
        outList.push(c);
      }
      for (const r of this.db.prepare("SELECT id, dedupe_key FROM conflicts WHERE status = 'open'").all() as { id: string; dedupe_key: string }[]) {
        if (!keys.has(r.dedupe_key)) this.db.prepare("UPDATE conflicts SET status = 'resolved', resolution_taken = COALESCE(resolution_taken, 'no longer present'), resolved_at = ? WHERE id = ?").run(nowIso, r.id);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    const order: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };
    outList.sort((a, b) => order[a.severity] - order[b.severity]);
    return { conflicts: outList, stale: fresh.stale, staleSince: fresh.staleSince };
  }

  getOpen(id: string): { id: string; type: ConflictType; items: Conflict['items']; summary: string } | null {
    const r = this.db.prepare("SELECT * FROM conflicts WHERE id = ? AND status = 'open'").get(id) as { id: string; type: ConflictType; items_involved: string; summary: string } | undefined;
    return r ? { id: r.id, type: r.type, items: JSON.parse(r.items_involved) as Conflict['items'], summary: r.summary } : null;
  }

  markResolved(id: string, how: string): void {
    this.db.prepare("UPDATE conflicts SET status = 'resolved', resolution_taken = ?, resolved_at = ? WHERE id = ?").run(how, this.clock.now().toISOString(), id);
  }
}
