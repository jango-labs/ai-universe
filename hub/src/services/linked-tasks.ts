import type { Clock } from '../core/clock.ts';
import { localToUtc } from '../core/time.ts';
import type { TaskRow, TaskService } from './tasks/service.ts';

export type LinkedState = 'open' | 'done' | 'gone';

/**
 * The shared way an agent turns something of its own (a maintenance job, a renewal) into an ordinary task, and notices when the task is finished.
 * There is one task list: the Schedule agent plans these tasks like any other. The owning agent keeps only the task's id, so nothing is copied.
 */
export class LinkedTasks {
  private tasks: TaskService;
  private clock: Clock;
  private tz: () => string;
  constructor(tasks: TaskService, clock: Clock, tz: () => string) {
    this.tasks = tasks;
    this.clock = clock;
    this.tz = tz;
  }

  /** Create the task (through the same service every other task uses). `key` makes a retry create nothing twice. */
  async create(a: { title: string; dueDate: string | null; hard?: boolean; area: string; effortMin?: number | null; originRef: string; key: string }): Promise<TaskRow> {
    const tz = this.tz();
    return this.tasks.create({
      title: a.title.slice(0, 200), dueUtc: a.dueDate ? localToUtc(`${a.dueDate}T00:00`, tz) : null, dueAllDay: Boolean(a.dueDate), timezone: tz,
      deadlineType: a.hard ? 'hard' : a.dueDate ? 'soft' : 'none', area: a.area, effortMinutes: a.effortMin ?? null, source: 'user', originRef: a.originRef, list: 'inbox', key: a.key,
    });
  }

  /** Change the words and the day of a reminder that is still open. */
  async retime(id: string, title: string, dueDate: string): Promise<void> {
    const t = this.get(id);
    if (t && t.status !== 'done' && t.status !== 'dropped') await this.tasks.update(t.id, { title: title.slice(0, 200), dueUtc: localToUtc(`${dueDate}T00:00`, this.tz()), dueAllDay: true, timezone: this.tz() });
  }

  get(id: string | null): TaskRow | null {
    return id ? this.tasks.get(id) : null;
  }

  /** open: still to do. done: ticked off (here or on the phone). gone: deleted, so the owner chose not to do it this time. */
  state(id: string | null): LinkedState {
    const t = this.get(id);
    if (!t || t.status === 'dropped') return 'gone';
    return t.status === 'done' ? 'done' : 'open';
  }

  /** The date (in the owner's time zone) the task was finished. */
  doneOn(id: string): string {
    const t = this.get(id);
    const iso = t?.completed_at ?? this.clock.now().toISOString();
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.tz(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  }

  /** Tick the task off. Returns true only if this call did it (it was open), so an undo reopens only what it closed. */
  async complete(id: string | null): Promise<boolean> {
    const t = this.get(id);
    if (t && t.status !== 'done' && t.status !== 'dropped') { await this.tasks.complete(t.id); return true; }
    return false;
  }

  /** Undo of "done": the reminder is unticked again. */
  async reopen(id: string | null): Promise<void> {
    const t = id ? this.tasks.get(id) : null;
    if (t && t.status === 'done') await this.tasks.reopen(t.id);
  }

  async remove(id: string | null): Promise<void> {
    const t = this.get(id);
    if (t && t.status !== 'dropped') await this.tasks.delete(t.id);
  }
}
