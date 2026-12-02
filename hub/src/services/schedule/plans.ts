import crypto from 'node:crypto';
import type { Clock } from '../../core/clock.ts';
import type { ContextService } from '../../core/context/service.ts';
import type { Db } from '../../core/db/index.ts';
import { formatLocal } from '../../core/time.ts';
import type { CalendarService, EventRow } from '../calendar/service.ts';
import type { TaskRow, TaskService } from '../tasks/service.ts';
import type { RoutineService } from './routines.ts';
import type { TimeBlockService } from './blocks.ts';
import type { ConflictService } from './conflicts.ts';
import { dayBounds, loadPlanningRules, localDates, weekdayName } from './planning.ts';
import { findSlots, type Slot } from './slots.ts';
import { DEFAULT_EFFORT_MIN, triage, type Triage } from './triage.ts';

const HOUR = 3600_000;
const MAX_LIST = 8;

export interface PlanDeps {
  db: Db;
  cal: CalendarService;
  tasks: TaskService;
  blocks: TimeBlockService;
  conflicts: ConflictService;
  ctx: ContextService;
  clock: Clock;
  defaultTz: string;
  routines?: RoutineService;
}

export interface AgendaItem {
  id: string;
  title: string;
  start: string;
  end: string;
  when: string;
  conflict: boolean;
  attendees: boolean;
  recurring: boolean;
  block: boolean;
}

export interface TaskLite {
  id: string;
  title: string;
  due: string | null;
  dueLocal: string | null;
  deadline: string;
  rolledOver: number;
}

export interface DailyPlan {
  date: string;
  weekday: string;
  tz: string;
  generatedAt: string;
  stale: boolean;
  staleSince: string | null;
  away: { from: string; to: string; label?: string } | null;
  agenda: AgendaItem[];
  allDay: string[];
  dueToday: TaskLite[];
  overdue: TaskLite[];
  conflicts: { severity: string; summary: string }[];
  headsUp: string[];
  freeMinutes: number;
  pendingApprovals: number;
  pendingProposals: number;
  reviewQueue: number;
  routineNotes: string[];
  digest: string[];
}

export interface WeeklyPlan {
  fromDate: string;
  toDate: string;
  tz: string;
  generatedAt: string;
  stale: boolean;
  lastWeek: { completed: number; created: number; stillOpenAfterRollover: number };
  days: { date: string; weekday: string; events: number; hardDeadlines: number; capacityMinutes: number; loadMinutes: number; overloaded: boolean }[];
  away: { from: string; to: string; label?: string }[];
  conflicts: { severity: string; summary: string }[];
  unprotectedDeadlines: TaskLite[];
  proposals: { taskId: string; title: string; durationMinutes: number; options: Slot[] }[];
  /** For each overloaded day: what to do, defer or drop (only that day's own work against that day's own free time). */
  triageByDay: { date: string; triage: Triage }[];
  routineNotes: string[];
  staleTasks: TaskLite[];
  questions: string[];
}

export class PlanService {
  private d: PlanDeps;
  constructor(deps: PlanDeps) {
    this.d = deps;
  }

  tz(): string {
    return this.d.ctx.value<string>('profile', 'home_timezone') ?? this.d.defaultTz;
  }

  localDate(ms: number): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.tz() }).format(new Date(ms));
  }

  private lite(t: TaskRow, tz: string): TaskLite {
    return {
      id: t.id, title: t.title, due: t.due_at, deadline: t.deadline_type,
      dueLocal: t.due_at ? formatLocal(t.due_at, tz, { allDay: Boolean(t.due_all_day) }) : null,
      rolledOver: (this.d.db.prepare('SELECT rollover_count AS n FROM tasks WHERE id = ?').get(t.id) as { n: number }).n,
    };
  }

  /** End of the due day for date-only tasks; the exact time otherwise. */
  dueMs(t: TaskRow, tz: string): number | null {
    if (!t.due_at) return null;
    if (!t.due_all_day) return Date.parse(t.due_at);
    return dayBounds(new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(t.due_at)), tz).e - 1;
  }

  private openTasks(): TaskRow[] {
    return this.d.tasks.list({}).filter((t) => t.status !== 'done' && t.status !== 'dropped');
  }

  // ---------- W3: the day ----------

  async daily(opts: { date?: string; includeDigest?: (() => string[]) | null } = {}): Promise<DailyPlan> {
    const tz = this.tz();
    const now = this.d.clock.now();
    const date = opts.date ?? this.localDate(now.getTime());
    const day = dayBounds(date, tz);
    const fresh = await this.d.cal.eventsFresh(new Date(day.s).toISOString(), new Date(day.e).toISOString());
    const rows = fresh.events.filter((e) => e.start_utc < new Date(day.e).toISOString() && e.end_utc > new Date(day.s).toISOString());
    const blockEvents = new Set(this.d.blocks.active().map((b) => b.event_id));
    const timed = rows.filter((e) => !e.all_day).sort((a, b) => a.start_utc.localeCompare(b.start_utc));
    const overlaps = new Set<string>();
    for (let i = 0; i < timed.length; i++) for (let j = i + 1; j < timed.length; j++) {
      if (timed[i]!.apple_event_id !== timed[j]!.apple_event_id && timed[i]!.start_utc < timed[j]!.end_utc && timed[j]!.start_utc < timed[i]!.end_utc) { overlaps.add(timed[i]!.id); overlaps.add(timed[j]!.id); }
    }
    const fmt = (e: EventRow): string => `${new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(e.start_utc))}–${new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(e.end_utc))}`;
    const agenda: AgendaItem[] = timed.map((e) => ({ id: e.id, title: e.title_display, start: e.start_utc, end: e.end_utc, when: fmt(e), conflict: overlaps.has(e.id), attendees: Boolean(e.has_attendees), recurring: Boolean(e.is_recurring), block: blockEvents.has(e.id) }));

    const open = this.openTasks();
    const dueToday: TaskLite[] = [];
    const overdue: TaskLite[] = [];
    for (const t of open) {
      const due = this.dueMs(t, tz);
      if (due === null) continue;
      if (due >= day.s && due < day.e) dueToday.push(this.lite(t, tz));
      else if (due < day.s) overdue.push(this.lite(t, tz));
    }

    const rules = loadPlanningRules(this.d.ctx, tz);
    const free = await findSlots(rules, this.d.cal, { fromUtc: new Date(Math.max(day.s, now.getTime())).toISOString(), toUtc: new Date(day.e).toISOString(), durationMin: 15, count: 1 });
    const scan = await this.d.conflicts.scan(5); // a little beyond 3 days so work due on day 3 is counted
    const headsUp: string[] = [];
    for (const dt of localDates(new Date(day.e).toISOString(), new Date(day.e + 3 * 24 * HOUR).toISOString(), tz).slice(0, 3)) {
      if (!scan.conflicts.some((c) => c.type === 'overload' && c.dedupeKey === `overload:${dt}`)) continue;
      const b = dayBounds(dt, tz);
      const nEv = this.d.cal.getEvents(new Date(b.s).toISOString(), new Date(b.e).toISOString()).filter((e) => !e.all_day).length;
      const nHard = open.filter((t) => t.deadline_type === 'hard' && (this.dueMs(t, tz) ?? 0) >= b.s && (this.dueMs(t, tz) ?? 0) < b.e).length;
      headsUp.push(`${weekdayName(dt)[0]!.toUpperCase()}${weekdayName(dt).slice(1)} looks overloaded: ${nEv} event${nEv === 1 ? '' : 's'} + ${nHard} hard deadline${nHard === 1 ? '' : 's'}.`);
    }
    const awayPeriod = rules.awayOn(date);
    const pending = this.d.db.prepare("SELECT COUNT(*) AS n FROM pending_confirmations WHERE status='pending' AND expires_at > ?").get(now.toISOString()) as { n: number };
    const rq = this.d.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='review_queue'").get()
      ? (this.d.db.prepare("SELECT COUNT(*) AS n FROM review_queue WHERE state = 'new'").get() as { n: number }).n
      : 0;
    return {
      date, weekday: weekdayName(date), tz, generatedAt: now.toISOString(), stale: fresh.stale, staleSince: fresh.staleSince,
      away: awayPeriod ? { from: awayPeriod.from, to: awayPeriod.to, label: awayPeriod.label } : null,
      agenda, allDay: rows.filter((e) => e.all_day).map((e) => e.title_display), dueToday, overdue,
      conflicts: scan.conflicts.filter((c) => c.severity === 'critical' || c.severity === 'high').slice(0, 5).map((c) => ({ severity: c.severity, summary: c.summary })),
      headsUp, routineNotes: await this.routineNotes(), freeMinutes: free.freeMinutes, pendingApprovals: pending.n, pendingProposals: this.d.ctx.stats().pendingProposals, reviewQueue: rq,
      digest: opts.includeDigest ? opts.includeDigest() : [],
    };
  }

  /** Neutral routine notes: where you are against each goal, and a question after two misses in a row. */
  async routineNotes(): Promise<string[]> {
    if (!this.d.routines) return [];
    const at = await this.d.routines.attention();
    const notes: string[] = [];
    for (const r of at.stillFit) notes.push(`"${r.name}" has been missed ${r.misses} times in a row. Does it still fit your week? (keep it, change the times, or pause it)`);
    for (const r of at.behind) notes.push(`${r.name}: ${r.done} of ${r.goal} this week${r.slot ? `; ${r.slot} is open` : ''}.`);
    return notes;
  }

  // ---------- W4: the week ----------

  async weekly(opts: { record?: boolean; days?: number } = {}): Promise<WeeklyPlan> {
    const tz = this.tz();
    const now = this.d.clock.now();
    const span = opts.days ?? 10;
    const today = this.localDate(now.getTime());
    const from = dayBounds(today, tz).s;
    const to = from + span * 24 * HOUR;
    const rules = loadPlanningRules(this.d.ctx, tz);
    const fresh = await this.d.cal.eventsFresh(new Date(from).toISOString(), new Date(to).toISOString());
    const open = this.openTasks();
    const lastWeekStart = new Date(now.getTime() - 7 * 24 * HOUR).toISOString();
    const completed = (this.d.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE completed_at >= ?").get(lastWeekStart) as { n: number }).n;
    const created = (this.d.db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE created_at >= ?').get(lastWeekStart) as { n: number }).n;
    const rolled = (this.d.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE rollover_count > 0 AND status NOT IN ('done','dropped')").get() as { n: number }).n;
    const planning = new Set(this.d.cal.visibleCalendars().filter((c) => c.include_in_planning).map((c) => c.id));
    const timed = fresh.events.filter((e) => planning.has(e.calendar_id) && !e.all_day);
    const unscheduled = open.filter((t) => t.status !== 'scheduled');
    const days = localDates(new Date(from).toISOString(), new Date(to).toISOString(), tz).map((dt) => {
      const b = dayBounds(dt, tz);
      const wins = rules.windowsFor(dt);
      const capacity = wins.reduce((n, w) => n + (w.e - w.s) / 60000, 0);
      const meetings = timed.reduce((n, e) => n + wins.reduce((m, w) => m + Math.max(0, Math.min(Date.parse(e.end_utc), w.e) - Math.max(Date.parse(e.start_utc), w.s)) / 60000, 0), 0);
      const dayTasks = unscheduled.filter((t) => { const d = this.dueMs(t, tz); return d !== null && d >= b.s && d < b.e; });
      const load = meetings + dayTasks.reduce((n, t) => n + (t.effort_minutes ?? DEFAULT_EFFORT_MIN), 0);
      return {
        date: dt, weekday: weekdayName(dt),
        events: timed.filter((e) => Date.parse(e.start_utc) >= b.s && Date.parse(e.start_utc) < b.e).length,
        hardDeadlines: open.filter((t) => t.deadline_type === 'hard' && (this.dueMs(t, tz) ?? -1) >= b.s && (this.dueMs(t, tz) ?? -1) < b.e).length,
        capacityMinutes: Math.round(capacity), loadMinutes: Math.round(load), overloaded: load > capacity && (capacity > 0 || dayTasks.length > 0),
      };
    });
    const scan = await this.d.conflicts.scan(Math.min(span, 31));
    const dueSoon = unscheduled.filter((t) => { const d = this.dueMs(t, tz); return d !== null && d <= to && d >= now.getTime(); });
    const unprotected = dueSoon.filter((t) => t.deadline_type === 'hard').map((t) => this.lite(t, tz));
    const proposals: WeeklyPlan['proposals'] = [];
    for (const t of dueSoon.slice(0, MAX_LIST)) {
      const dur = t.effort_minutes ?? DEFAULT_EFFORT_MIN;
      const until = Math.min(to, this.dueMs(t, tz) ?? to);
      const s = await findSlots(rules, this.d.cal, { fromUtc: now.toISOString(), toUtc: new Date(until).toISOString(), durationMin: dur, count: 2, notBeforeUtc: now.toISOString(), energy: t.energy === 'high' ? 'demanding' : t.energy === 'low' ? 'light' : undefined });
      proposals.push({ taskId: t.id, title: t.title, durationMinutes: dur, options: s.slots });
    }
    const triageByDay: WeeklyPlan['triageByDay'] = [];
    for (const d of days.filter((x) => x.overloaded)) {
      const b = dayBounds(d.date, tz);
      const dayTasks = unscheduled.filter((t) => { const dd = this.dueMs(t, tz); return dd !== null && dd >= b.s && dd < b.e; });
      const taskMin = dayTasks.reduce((n, t) => n + (t.effort_minutes ?? DEFAULT_EFFORT_MIN), 0);
      const free = Math.max(0, d.capacityMinutes - (d.loadMinutes - taskMin)); // capacity left after events
      const rolls = Object.fromEntries(dayTasks.map((t) => [t.id, (this.d.db.prepare('SELECT rollover_count AS n FROM tasks WHERE id = ?').get(t.id) as { n: number }).n]));
      triageByDay.push({ date: d.date, triage: triage(dayTasks, free, rolls) });
    }
    const staleCut = now.getTime() - 30 * 24 * HOUR;
    const stale = open.filter((t) => Date.parse((this.d.db.prepare('SELECT COALESCE(last_touched_at, created_at) AS t FROM tasks WHERE id = ?').get(t.id) as { t: string }).t) < staleCut).slice(0, MAX_LIST).map((t) => this.lite(t, tz));
    const questions: string[] = [];
    for (const d of days.filter((x) => x.overloaded)) questions.push(`${d.weekday[0]!.toUpperCase()}${d.weekday.slice(1)} (${d.date}) has more than fits. Which items should slip?`);
    for (const t of open.filter((x) => (this.d.db.prepare('SELECT rollover_count AS n FROM tasks WHERE id = ?').get(x.id) as { n: number }).n >= 3)) questions.push(`"${t.title}" has been pushed back 3+ times: do, delegate, defer or drop?`);
    if (stale.length) questions.push(`${stale.length} task${stale.length === 1 ? ' has' : 's have'} not been touched in 30+ days: keep or drop?`);
    const plan: WeeklyPlan = {
      fromDate: today, toDate: localDates(new Date(from).toISOString(), new Date(to).toISOString(), tz).at(-1)!, tz, generatedAt: now.toISOString(), stale: fresh.stale,
      lastWeek: { completed, created, stillOpenAfterRollover: rolled }, days, away: rules.away.filter((a) => a.to >= today).map((a) => ({ from: a.from, to: a.to, label: a.label })),
      conflicts: scan.conflicts.slice(0, 8).map((c) => ({ severity: c.severity, summary: c.summary })), unprotectedDeadlines: unprotected, proposals, triageByDay, routineNotes: await this.routineNotes(), staleTasks: stale, questions,
    };
    if (opts.record) {
      this.d.db.prepare('INSERT INTO planning_sessions (id, type, range_start, range_end, plan_snapshot, created_at) VALUES (?,?,?,?,?,?)')
        .run(crypto.randomUUID(), 'weekly', new Date(from).toISOString(), new Date(to).toISOString(), JSON.stringify(plan), now.toISOString());
    }
    return plan;
  }
}

// ---------- plain-text rendering (also the fallback when the AI is not available) ----------

const cap = (xs: string[]): string[] => (xs.length > MAX_LIST ? [...xs.slice(0, MAX_LIST), `…and ${xs.length - MAX_LIST} more`] : xs);
const dayWord = (d: string): string => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'short', day: 'numeric' }).format(new Date(`${d}T12:00:00Z`));

export function renderDaily(p: DailyPlan, title = 'Morning brief'): string {
  const L: string[] = [`${title}: ${dayWord(p.date)} (${p.tz})`];
  if (p.stale) L.push(`Note: the calendar could not be reached${p.staleSince ? ` since ${formatLocal(p.staleSince, p.tz)}` : ''}; this may be out of date.`);
  if (p.away) L.push(`You are away (${p.away.from} to ${p.away.to}${p.away.label ? `, ${p.away.label}` : ''}); I am not planning at-home items.`);
  L.push('');
  if (p.agenda.length === 0 && p.allDay.length === 0) L.push('Nothing on the calendar today.');
  for (const a of cap(p.agenda.map((x) => `• ${x.when}  ${x.title}${x.block ? ' (your focus block)' : ''}${x.conflict ? '  ⚠ overlaps another item' : ''}`))) L.push(a);
  if (p.allDay.length) L.push(`All day: ${p.allDay.join(', ')}`);
  if (p.dueToday.length) L.push('', `Due today: ${p.dueToday.map((t) => `${t.title}${t.deadline === 'hard' ? ' (hard deadline)' : ''}`).join('; ')}`);
  if (p.overdue.length) {
    L.push('', `Overdue (${p.overdue.length}): ${cap(p.overdue.map((t) => `${t.title}${t.rolledOver >= 3 ? ` (pushed back ${t.rolledOver} times: do, delegate, defer or drop?)` : ''}`)).join('; ')}. Reschedule or drop?`);
  }
  if (p.conflicts.length) L.push('', 'Needs a decision:', ...p.conflicts.map((c) => `• ${c.summary}`));
  if (p.routineNotes.length) L.push('', 'Routines:', ...p.routineNotes.map((n) => `• ${n}`));
  for (const h of p.headsUp) L.push('', `Heads-up: ${h}`);
  const todo: string[] = [];
  if (p.pendingApprovals) todo.push(`${p.pendingApprovals} waiting for your approval`);
  if (p.pendingProposals) todo.push(`${p.pendingProposals} proposed memory update${p.pendingProposals === 1 ? '' : 's'}`);
  if (p.reviewQueue) todo.push(`${p.reviewQueue} item${p.reviewQueue === 1 ? '' : 's'} in your Review Queue`);
  if (todo.length) L.push('', `To review: ${todo.join(' · ')}`);
  if (p.digest.length) L.push('', 'Since your last brief:', ...cap(p.digest).map((d) => `• ${d}`));
  L.push('', `About ${Math.round(p.freeMinutes / 6) / 10} hours of free planning time left today.`);
  return L.join('\n');
}

export function renderWeekly(p: WeeklyPlan): string {
  const L: string[] = [`Weekly plan: ${p.fromDate} to ${p.toDate} (${p.tz})`];
  if (p.stale) L.push('Note: the calendar could not be reached; this may be out of date.');
  L.push('', `Last week: ${p.lastWeek.completed} task${p.lastWeek.completed === 1 ? '' : 's'} finished, ${p.lastWeek.created} added, ${p.lastWeek.stillOpenAfterRollover} still open after being pushed back.`);
  for (const a of p.away) L.push(`Away: ${a.from} to ${a.to}${a.label ? ` (${a.label})` : ''}`);
  L.push('', 'The days ahead:');
  for (const d of p.days) L.push(`• ${d.weekday[0]!.toUpperCase()}${d.weekday.slice(1)} ${d.date}: ${d.events} event${d.events === 1 ? '' : 's'}, ${d.hardDeadlines} hard deadline${d.hardDeadlines === 1 ? '' : 's'}, ${Math.round(d.loadMinutes / 6) / 10}h of work for ${Math.round(d.capacityMinutes / 6) / 10}h of planning time${d.overloaded ? '  ⚠ overloaded' : ''}`);
  if (p.unprotectedDeadlines.length) L.push('', `Hard deadlines with no time set aside: ${p.unprotectedDeadlines.map((t) => `${t.title} (${t.dueLocal})`).join('; ')}`);
  if (p.proposals.length) {
    L.push('', 'Proposed time blocks (nothing is booked until you say yes):');
    for (const pr of p.proposals) L.push(`• ${pr.title} (${pr.durationMinutes} min): ${pr.options.length ? pr.options.map((o) => o.when.replace(/ \(.*\)$/, '')).join('  or  ') : 'no free slot before it is due; needs your decision'}`);
  }
  for (const t of p.triageByDay) if (t.triage.overloaded) L.push('', `${t.date}: ${t.triage.note}`, `  Do: ${t.triage.do.map((x) => x.title).join(', ') || '—'}`, `  Defer: ${t.triage.defer.map((x) => x.title).join(', ') || '—'}`, `  Drop: ${t.triage.drop.map((x) => x.title).join(', ') || '—'}`);
  if (p.conflicts.length) L.push('', 'Conflicts:', ...p.conflicts.map((c) => `• ${c.summary}`));
  if (p.routineNotes.length) L.push('', 'Routines:', ...p.routineNotes.map((n) => `• ${n}`));
  if (p.questions.length) L.push('', 'Questions for you:', ...p.questions.map((q) => `• ${q}`));
  return L.join('\n');
}
