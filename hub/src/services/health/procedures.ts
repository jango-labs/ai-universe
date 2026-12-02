import crypto from 'node:crypto';
import type { Clock } from '../../core/clock.ts';
import type { ContextService } from '../../core/context/service.ts';
import type { Db } from '../../core/db/index.ts';
import { recordHandshake } from '../../core/handshake.ts';
import { localDate } from '../../core/time.ts';
import { stash, unstash } from '../../core/undo-stash.ts';
import { addMonths } from '../home/service.ts';
import { LinkedTasks } from '../linked-tasks.ts';
import type { TaskService } from '../tasks/service.ts';
import type { HealthStore } from './store.ts';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const DEFAULT_REMIND_MONTHS = 6;

interface PlanRow {
  id: string; display: Uint8Array | string; notes: Uint8Array | string | null; interval_months: number; last_done: string | null; next_due: string; remind_months: number; name_in_reminder: number;
  status: 'active' | 'paused'; task_ref: string | null; task_for_due: string | null; created_at: string; updated_at: string;
}
/** A plan as the owner sees it, with the name and notes opened. */
export interface Plan {
  planId: string; name: string; notes: string | null; intervalMonths: number; every: string; lastDone: string | null; nextDue: string; remindOn: string; remindMonthsBefore: number;
  showNameInReminder: boolean; status: 'active' | 'paused'; daysUntilDue: number; daysUntilReminder: number; state: 'ok' | 'reminder_time' | 'overdue' | 'paused'; reminderOnYourList: boolean;
}
/** What is kept so a change can be taken back. The rows are copied as stored (still encrypted). */
export interface PlanUndo { remove?: string[]; restore?: PlanRow[]; reopen?: string[]; dropTasks?: string[] }

interface Deps { store: HealthStore; db: Db; clock: Clock; context: ContextService; tasks: TaskService; defaultTz: string }

/** Stored rows hold the encrypted bytes; a kept copy holds them as base64 text (bytes do not survive being saved as JSON). */
const bytesOf = (v: Uint8Array | string | null): Uint8Array | null => (typeof v === 'string' ? Buffer.from(v, 'base64') : v);
function text(v: unknown, max: number, what: string, required = false): string | null {
  if (v === undefined || v === null || v === '') { if (required) throw new Error(`${what} is required.`); return null; }
  if (typeof v !== 'string' || v.length > max) throw new Error(`${what} must be text up to ${max} characters.`);
  const t = v.trim();
  if (!t && required) throw new Error(`${what} is required.`);
  return t || null;
}
function date(v: unknown, what: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !DATE.test(v) || Number.isNaN(Date.parse(v))) throw new Error(`${what} must be a date like 2031-03-15.`);
  return v;
}
function whole(v: unknown, lo: number, hi: number, what: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${what} must be a whole number from ${lo} to ${hi}.`);
  return n;
}
/** "5 years", "18 months", "1 year 6 months". */
export function everyText(months: number): string {
  const y = Math.floor(months / 12), m = months % 12;
  const parts = [y ? `${y} year${y === 1 ? '' : 's'}` : '', m ? `${m} month${m === 1 ? '' : 's'}` : ''].filter(Boolean);
  return parts.join(' ');
}
const monthYear = (d: string): string => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;

/**
 * The owner's own repeat schedule for procedures and screenings ("a colonoscopy every 5 years, remind me 6 months before").
 * The interval and the dates are what the owner enters (from their doctor); the Hub does not decide when anything is due, it keeps the dates,
 * puts ONE reminder on the shared Reminders list, and moves the date on when the owner records that it was done.
 * The names are medical information: they stay in the encrypted Health file, and the reminder says only "health appointment" unless the owner
 * chooses to show the name for that one.
 */
export class ProcedurePlans {
  readonly d: Deps;
  readonly linked: LinkedTasks;
  constructor(deps: Deps) {
    this.d = deps;
    this.linked = new LinkedTasks(deps.tasks, deps.clock, () => this.homeTz());
  }

  private now(): string { return this.d.clock.now().toISOString(); }
  homeTz(): string { return this.d.context.value<string>('profile', 'home_timezone') ?? this.d.defaultTz; }
  today(): string { return localDate(this.now(), this.homeTz()); }
  defaultRemindMonths(): number { return this.d.context.value<number>('health', 'procedure_remind_months') ?? DEFAULT_REMIND_MONTHS; }
  private h(): Db { return this.d.store.db; }

  keep(payload: unknown): string { return stash(this.d.db, this.d.clock, payload); }
  kept<T>(id: string): T { return unstash<T>(this.d.db, id); }

  // ---------- reading ----------
  private row(id: string): PlanRow {
    const r = this.h().prepare('SELECT * FROM procedure_plans WHERE id = ?').get(id) as PlanRow | undefined;
    if (!r) throw new Error('No such procedure schedule.');
    return r;
  }
  private rows(): PlanRow[] { return this.h().prepare('SELECT * FROM procedure_plans ORDER BY next_due, created_at').all() as unknown as PlanRow[]; }
  private open(r: PlanRow): Plan {
    const t = this.today();
    const remindOn = addMonths(r.next_due, -r.remind_months);
    const days = (a: string): number => Math.round((Date.parse(a) - Date.parse(t)) / 86400_000);
    const due = days(r.next_due);
    return {
      planId: r.id, name: this.d.store.decrypt(bytesOf(r.display)!), notes: r.notes ? this.d.store.decrypt(bytesOf(r.notes)!) : null, intervalMonths: r.interval_months, every: everyText(r.interval_months),
      lastDone: r.last_done, nextDue: r.next_due, remindOn, remindMonthsBefore: r.remind_months, showNameInReminder: Boolean(r.name_in_reminder), status: r.status,
      daysUntilDue: due, daysUntilReminder: days(remindOn), state: r.status === 'paused' ? 'paused' : due < 0 ? 'overdue' : remindOn <= t ? 'reminder_time' : 'ok',
      reminderOnYourList: this.linked.state(r.task_ref) === 'open',
    };
  }
  get(id: string): Plan { return this.open(this.row(id)); }
  list(): Plan[] { return this.rows().map((r) => this.open(r)); }
  reminderOn(nextDue: string, remindMonths: number): string { return addMonths(nextDue, -remindMonths); }
  nextAfter(doneOn: string, intervalMonths: number): string { return addMonths(doneOn, intervalMonths); }
  /** The words of the reminder. Generic unless the owner chose to show the name. */
  reminderTitle(p: Plan): string {
    return p.showNameInReminder ? `Book: ${p.name} (due ${monthYear(p.nextDue)})` : `Book a health appointment (due ${monthYear(p.nextDue)})`;
  }

  // ---------- checking what was asked ----------
  check(i: Record<string, unknown>, existing?: Plan): { name: string; notes: string | null; intervalMonths: number; lastDone: string | null; nextDue: string; remindMonths: number; showName: boolean; status: 'active' | 'paused' } {
    const name = i.name !== undefined ? text(i.name, 120, 'The name', true)! : existing?.name;
    if (!name) throw new Error('Give the procedure a name, for example "Colonoscopy".');
    if (i.intervalMonths !== undefined && i.intervalYears !== undefined) throw new Error('Give how often as intervalYears or intervalMonths, not both.');
    const interval = i.intervalYears !== undefined ? whole(i.intervalYears, 1, 50, 'intervalYears') * 12 : i.intervalMonths !== undefined ? whole(i.intervalMonths, 1, 600, 'intervalMonths') : existing?.intervalMonths;
    if (!interval) throw new Error('Say how often it repeats (for example every 5 years). That comes from the doctor; the Hub does not suggest it.');
    const lastDone = i.lastDoneOn !== undefined ? date(i.lastDoneOn, 'lastDoneOn') : existing?.lastDone ?? null;
    if (lastDone && lastDone > this.today()) throw new Error('lastDoneOn cannot be in the future.');
    let nextDue = i.nextDueOn !== undefined ? date(i.nextDueOn, 'nextDueOn') : null;
    if (!nextDue) {
      const intervalChanged = Boolean(existing) && interval !== existing!.intervalMonths;
      if (lastDone && (i.lastDoneOn !== undefined || intervalChanged)) nextDue = addMonths(lastDone, interval);
      else if (existing) nextDue = existing.nextDue;
      else throw new Error('Tell me either when you last had it (lastDoneOn) or when it is next due (nextDueOn).');
    }
    const remind = i.remindMonthsBefore !== undefined ? whole(i.remindMonthsBefore, 0, 60, 'remindMonthsBefore') : existing?.remindMonthsBefore ?? this.defaultRemindMonths();
    const status = (i.status ?? existing?.status ?? 'active') as 'active' | 'paused';
    if (!['active', 'paused'].includes(status)) throw new Error('status must be active or paused.');
    return { name, notes: i.notes !== undefined ? text(i.notes, 600, 'The notes') : existing?.notes ?? null, intervalMonths: interval, lastDone, nextDue, remindMonths: remind, showName: i.showNameInReminder !== undefined ? Boolean(i.showNameInReminder) : existing?.showNameInReminder ?? false, status };
  }

  // ---------- changing ----------
  private put(r: PlanRow): void {
    // a kept copy holds the encrypted bytes as base64 text (bytes do not survive being saved as JSON)
    r = { ...r, display: bytesOf(r.display)!, notes: bytesOf(r.notes) };
    const cols = Object.keys(r);
    this.h().prepare(`INSERT INTO procedure_plans (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')}) ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ')}`)
      .run(...(cols.map((c) => (r as unknown as Record<string, unknown>)[c]) as never[]));
  }
  /** The row exactly as stored (still encrypted), kept so a change can be taken back. */
  freeze(id: string): PlanRow {
    const r = this.row(id);
    return { ...r, display: Buffer.from(r.display as Uint8Array).toString('base64'), notes: r.notes ? Buffer.from(r.notes as Uint8Array).toString('base64') : null };
  }

  /**
   * Make sure the shared task list holds the right ONE reminder for this schedule: a reminder still open is re-worded and re-dated in place, one the owner
   * already ticked off for this due date is left alone (no nagging), and one that is gone or was made for an older date is made again. A paused schedule has none.
   * Returns the id of a reminder it newly made (so an undo can delete it).
   */
  async sync(id: string, o: { retime?: boolean } = {}): Promise<{ made: string | null }> {
    const r = this.row(id);
    const p = this.open(r);
    const state = this.linked.state(r.task_ref);
    if (r.status !== 'active') { if (state === 'open') await this.linked.remove(r.task_ref); this.h().prepare('UPDATE procedure_plans SET task_ref=NULL, task_for_due=NULL WHERE id=?').run(id); return { made: null }; }
    const dueDate = p.remindOn > this.today() ? p.remindOn : this.today();
    if (state === 'open') {
      if (o.retime || r.task_for_due !== r.next_due) await this.linked.retime(r.task_ref!, this.reminderTitle(p), dueDate);
      this.h().prepare('UPDATE procedure_plans SET task_for_due=? WHERE id=?').run(r.next_due, id);
      return { made: null };
    }
    if (state === 'done' && r.task_for_due === r.next_due) return { made: null };
    const t = await this.linked.create({ title: this.reminderTitle(p), dueDate, area: 'health', originRef: `health:procedure:${id}`, key: `health:proc:${id}:${r.next_due}:${r.updated_at}` });
    this.h().prepare('UPDATE procedure_plans SET task_ref=?, task_for_due=? WHERE id=?').run(t.id, r.next_due, id);
    recordHandshake(this.d.db, this.d.clock, 'health.procedures', 'Put a reminder for a health appointment on the shared Reminders list (no health details in it).');
    return { made: t.id };
  }

  /** Add a schedule, or change one. The reminder is made or moved in the same step. */
  async save(i: Record<string, unknown>, existingId?: string): Promise<{ plan: Plan; before: PlanRow | null; made: string | null }> {
    const before = existingId ? this.freeze(existingId) : null;
    const c = this.check(i, before ? this.open(before) : undefined);
    const now = this.now();
    const display = this.d.store.encrypt(c.name);
    const notes = c.notes ? this.d.store.encrypt(c.notes) : null;
    const id = before?.id ?? crypto.randomUUID();
    const changedWhen = !before || before.next_due !== c.nextDue || before.remind_months !== c.remindMonths || Boolean(before.name_in_reminder) !== c.showName || before.status !== c.status || this.d.store.decrypt(bytesOf(before.display)!) !== c.name;
    this.put({ id, display, notes, interval_months: c.intervalMonths, last_done: c.lastDone, next_due: c.nextDue, remind_months: c.remindMonths, name_in_reminder: c.showName ? 1 : 0, status: c.status, task_ref: before?.task_ref ?? null, task_for_due: before?.task_for_due ?? null, created_at: before?.created_at ?? now, updated_at: now } as PlanRow);
    const { made } = await this.sync(id, { retime: changedWhen });
    return { plan: this.get(id), before, made };
  }

  /** The owner had it done: remember when, move the next date on by the interval, close the open reminder and make the next one. */
  async markDone(id: string, doneOn?: string | null): Promise<{ plan: Plan; before: PlanRow; made: string | null; closedTask: string | null }> {
    const before = this.freeze(id);
    const on = date(doneOn, 'doneOn') ?? this.today();
    if (on > this.today()) throw new Error('doneOn cannot be in the future.');
    if (before.last_done && on < before.last_done) throw new Error(`That is earlier than the last time you recorded (${before.last_done}).`);
    const closedTask = (await this.linked.complete(before.task_ref)) ? before.task_ref : null;
    this.h().prepare('UPDATE procedure_plans SET last_done=?, next_due=?, updated_at=? WHERE id=?').run(on, addMonths(on, before.interval_months), this.now(), id);
    const { made } = await this.sync(id);
    return { plan: this.get(id), before, made, closedTask };
  }

  async remove(id: string): Promise<{ before: PlanRow }> {
    const before = this.freeze(id);
    if (this.linked.state(before.task_ref) === 'open') await this.linked.remove(before.task_ref);
    this.h().prepare('DELETE FROM procedure_plans WHERE id = ?').run(id);
    return { before };
  }

  /** Reverse a change: delete what it added, put rows back as they were, untick what it ticked, delete reminders it made, then make the reminders right again. */
  async applyUndo(plan: PlanUndo): Promise<void> {
    for (const t of plan.dropTasks ?? []) await this.linked.remove(t);
    for (const id of plan.remove ?? []) this.h().prepare('DELETE FROM procedure_plans WHERE id = ?').run(id);
    for (const r of plan.restore ?? []) this.put(r);
    for (const t of plan.reopen ?? []) await this.linked.reopen(t);
    for (const r of plan.restore ?? []) await this.sync(r.id, { retime: true });
  }

  // ---------- watching ----------
  /** Plans whose reminder time has come or whose date has passed, for the daily check. */
  attention(): Plan[] { return this.list().filter((p) => p.state === 'reminder_time' || p.state === 'overdue'); }

  summaryLine(): string {
    const all = this.list().filter((p) => p.status === 'active');
    return `${all.length} procedure schedule${all.length === 1 ? '' : 's'}, ${all.filter((p) => p.state === 'overdue').length} past their date, ${all.filter((p) => p.state === 'reminder_time').length} in reminder time.`;
  }
}
