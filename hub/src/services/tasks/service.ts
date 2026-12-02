import crypto from 'node:crypto';
import type { Clock } from '../../core/clock.ts';
import type { Db } from '../../core/db/index.ts';
import type { Logger } from '../../core/log.ts';
import type { BackendReminder } from '../calendar/backend.ts';
import { DELETED_SNAPSHOT_DAYS, type CalendarService } from '../calendar/service.ts';

export interface TaskRow {
  id: string;
  reminders_item_id: string | null;
  reminder_list_id: string | null;
  title: string;
  notes_summary: string | null;
  status: 'open' | 'scheduled' | 'waiting' | 'done' | 'dropped';
  priority: number | null;
  effort_minutes: number | null;
  energy: string | null;
  due_at: string | null;
  due_all_day: number;
  deadline_type: 'none' | 'soft' | 'hard';
  area: string | null;
  context: string | null;
  source: string;
  origin_ref: string | null;
  completed_at: string | null;
  updated_at: string;
  created_at: string;
}

export interface TaskCreate {
  title: string;
  dueUtc?: string | null;
  dueAllDay?: boolean;
  timezone?: string;
  deadlineType?: 'none' | 'soft' | 'hard';
  priority?: number | null;
  effortMinutes?: number | null;
  energy?: string | null;
  area?: string | null;
  context?: string | null;
  notesSummary?: string | null;
  source?: string;
  originRef?: string | null;
  list?: 'inbox' | 'scheduled';
  key: string;
}

export interface TaskPatch {
  title?: string;
  dueUtc?: string | null;
  dueAllDay?: boolean;
  timezone?: string;
  deadlineType?: 'none' | 'soft' | 'hard';
  priority?: number | null;
  effortMinutes?: number | null;
  energy?: string | null;
  area?: string | null;
  context?: string | null;
  notesSummary?: string | null;
  status?: 'open' | 'scheduled' | 'waiting';
}

const COMPLETED_LOOKBACK_DAYS = 30;

export class TaskService {
  private db: Db;
  private cal: CalendarService;
  private clock: Clock;
  private log: Logger;
  private syncing: Promise<unknown> = Promise.resolve();

  constructor(db: Db, cal: CalendarService, clock: Clock, log: Logger) {
    this.db = db;
    this.cal = cal;
    this.clock = clock;
    this.log = log;
  }

  private now(): string {
    return this.clock.now().toISOString();
  }

  private hubList(role: 'inbox' | 'scheduled'): { id: string; apple_list_id: string } {
    const r = this.db.prepare('SELECT id, apple_list_id FROM reminder_lists WHERE is_hub_list = 1 AND role = ?').get(role) as { id: string; apple_list_id: string } | undefined;
    if (!r) throw new Error('The Hub Reminders lists are not set up yet. Run: hub calendars setup');
    return r;
  }

  includedLists(): { id: string; apple_list_id: string; name: string; is_hub_list: number }[] {
    return this.db.prepare('SELECT id, apple_list_id, name, is_hub_list FROM reminder_lists WHERE included = 1').all() as never;
  }

  /** Owner decision: let the Hub see/map an existing Reminders list. */
  async includeList(nameOrId: string, included: boolean): Promise<void> {
    await this.discoverLists();
    const r = this.db.prepare('SELECT id, is_hub_list FROM reminder_lists WHERE id = ? OR apple_list_id = ? OR name = ?').get(nameOrId, nameOrId, nameOrId) as { id: string; is_hub_list: number } | undefined;
    if (!r) throw new Error(`No Reminders list "${nameOrId}".`);
    if (r.is_hub_list && !included) throw new Error('The Hub lists cannot be excluded.');
    this.db.prepare('UPDATE reminder_lists SET included = ?, updated_at = ? WHERE id = ?').run(included ? 1 : 0, this.now(), r.id);
    if (!included) this.db.prepare("DELETE FROM tasks WHERE reminder_list_id = ? AND source = 'import'").run(r.id);
  }

  async discoverLists(): Promise<void> {
    const found = await this.cal.backend.listReminderLists();
    const now = this.now();
    for (const l of found) {
      const ex = this.db.prepare('SELECT id FROM reminder_lists WHERE apple_list_id = ?').get(l.id);
      if (!ex) this.db.prepare('INSERT INTO reminder_lists (id, apple_list_id, name, account, included, first_seen_at, updated_at) VALUES (?,?,?,?,0,?,?)').run(crypto.randomUUID(), l.id, l.title, l.account, now, now);
    }
    // A list that no longer exists (for example after iCloud was turned on and Apple re-created the lists) must stop being read,
    // or every sync fails on it.
    const here = new Set(found.map((l) => l.id));
    for (const r of this.db.prepare('SELECT id, apple_list_id FROM reminder_lists WHERE included = 1 OR is_hub_list = 1').all() as { id: string; apple_list_id: string }[]) {
      if (!here.has(r.apple_list_id)) this.db.prepare('UPDATE reminder_lists SET included = 0, is_hub_list = 0, updated_at = ? WHERE id = ?').run(now, r.id);
    }
  }

  allLists(): unknown[] {
    return this.db.prepare('SELECT id, name, account, included, is_hub_list, role FROM reminder_lists ORDER BY name').all();
  }

  // ---------- reads ----------

  list(filter: { status?: string; dueBefore?: string; includeDone?: boolean } = {}): TaskRow[] {
    const where: string[] = ['(l.included = 1 OR t.reminder_list_id IS NULL)'];
    const args: (string | number)[] = [];
    if (filter.status) { where.push('t.status = ?'); args.push(filter.status); }
    else if (!filter.includeDone) where.push("t.status NOT IN ('done','dropped')");
    if (filter.dueBefore) { where.push('t.due_at IS NOT NULL AND t.due_at <= ?'); args.push(filter.dueBefore); }
    return this.db
      .prepare(`SELECT t.* FROM tasks t LEFT JOIN reminder_lists l ON l.id = t.reminder_list_id WHERE ${where.join(' AND ')} ORDER BY (t.due_at IS NULL), t.due_at, t.created_at`)
      .all(...args) as unknown as TaskRow[];
  }

  get(id: string): TaskRow | null {
    return (this.db.prepare('SELECT t.* FROM tasks t LEFT JOIN reminder_lists l ON l.id = t.reminder_list_id WHERE t.id = ? AND (l.included = 1 OR t.reminder_list_id IS NULL)').get(id) as TaskRow | undefined) ?? null;
  }

  // ---------- writes (called by Gateway-approved handlers) ----------

  async create(input: TaskCreate): Promise<TaskRow> {
    const list = this.hubList(input.list ?? 'inbox');
    const rem = await this.cal.backend.createReminder({
      listId: list.apple_list_id, title: input.title, dueUtc: input.dueUtc ?? null, dueAllDay: input.dueAllDay ?? false,
      timezone: input.timezone, idempotencyKey: input.key,
    });
    const existing = this.db.prepare('SELECT id FROM tasks WHERE reminders_item_id = ?').get(rem.id) as { id: string } | undefined;
    if (existing) return this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(existing.id) as unknown as TaskRow;
    const id = crypto.randomUUID();
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO tasks (id, reminders_item_id, reminder_list_id, title, notes_summary, status, priority, effort_minutes, energy, due_at, due_all_day,
           deadline_type, context, area, source, origin_ref, last_touched_at, created_at, updated_at)
         VALUES (?,?,?,?,?, 'open', ?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(id, rem.id, list.id, rem.title, input.notesSummary ?? null, input.priority ?? null, input.effortMinutes ?? null, input.energy ?? null, rem.dueUtc, rem.dueAllDay ? 1 : 0,
        input.deadlineType ?? 'none', input.context ?? null, input.area ?? null, input.source ?? 'user', input.originRef ?? null, now, now, now);
    return this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as TaskRow;
  }

  async update(id: string, p: TaskPatch): Promise<TaskRow> {
    const t = this.requireTask(id);
    if (t.reminders_item_id && (p.title !== undefined || p.dueUtc !== undefined || p.dueAllDay !== undefined)) {
      await this.cal.backend.updateReminder({ id: t.reminders_item_id, title: p.title, dueUtc: p.dueUtc, dueAllDay: p.dueAllDay, timezone: p.timezone });
    }
    const sets: string[] = [];
    const args: (string | number | null)[] = [];
    const add = (col: string, v: string | number | null | undefined): void => { if (v !== undefined) { sets.push(`${col} = ?`); args.push(v); } };
    add('title', p.title); add('due_at', p.dueUtc); add('due_all_day', p.dueAllDay === undefined ? undefined : p.dueAllDay ? 1 : 0);
    add('deadline_type', p.deadlineType); add('priority', p.priority); add('effort_minutes', p.effortMinutes); add('energy', p.energy);
    add('area', p.area); add('context', p.context); add('notes_summary', p.notesSummary); add('status', p.status);
    sets.push('updated_at = ?', 'last_touched_at = ?');
    args.push(this.now(), this.now(), id);
    this.db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...args);
    return this.requireTask(id);
  }

  async complete(id: string): Promise<TaskRow> {
    const t = this.requireTask(id);
    if (t.reminders_item_id) await this.cal.backend.setReminderCompleted(t.reminders_item_id, true);
    const now = this.now();
    this.db.prepare("UPDATE tasks SET status = 'done', completed_at = ?, updated_at = ?, last_touched_at = ? WHERE id = ?").run(now, now, now, id);
    return this.requireTask(id);
  }

  /** Undo of "mark done": the reminder is unticked and the task is open again. */
  async reopen(id: string): Promise<TaskRow> {
    const t = this.requireTask(id);
    if (t.reminders_item_id) await this.cal.backend.setReminderCompleted(t.reminders_item_id, false);
    const now = this.now();
    this.db.prepare("UPDATE tasks SET status = 'open', completed_at = NULL, updated_at = ?, last_touched_at = ? WHERE id = ?").run(now, now, id);
    return this.requireTask(id);
  }

  async delete(id: string): Promise<string> {
    const t = this.requireTask(id);
    const snap = crypto.randomUUID();
    const now = this.clock.now();
    this.db
      .prepare('INSERT INTO deleted_snapshots (id, kind, apple_id, payload, deleted_at, expires_at) VALUES (?,?,?,?,?,?)')
      .run(snap, 'task', t.reminders_item_id, JSON.stringify({ title: t.title, due: t.due_at, status: t.status, deadlineType: t.deadline_type }), now.toISOString(), new Date(now.getTime() + DELETED_SNAPSHOT_DAYS * 86400_000).toISOString());
    if (t.reminders_item_id) await this.cal.backend.deleteReminder(t.reminders_item_id);
    this.db.prepare("UPDATE tasks SET status = 'dropped', reminders_item_id = NULL, updated_at = ? WHERE id = ?").run(now.toISOString(), id);
    return snap;
  }

  private requireTask(id: string): TaskRow {
    const t = this.get(id);
    if (!t) throw new Error('No such task.');
    return t;
  }

  // ---------- sync with Reminders (Apple is the source of truth) ----------

  async sync(): Promise<{ imported: number; updated: number; completedOnPhone: number; vanished: number }> {
    const run = this.syncing.then(() => this.doSync());
    this.syncing = run.catch(() => undefined);
    return run;
  }

  private async doSync(): Promise<{ imported: number; updated: number; completedOnPhone: number; vanished: number }> {
    await this.discoverLists(); // notices lists that were removed or re-created, so we never ask Apple for one that is gone
    const lists = this.includedLists();
    const res = { imported: 0, updated: 0, completedOnPhone: 0, vanished: 0 };
    if (!lists.length) return res;
    const since = new Date(this.clock.now().getTime() - COMPLETED_LOOKBACK_DAYS * 86400_000).toISOString();
    const rems = await this.cal.backend.listReminders(lists.map((l) => l.apple_list_id), since);
    const listByApple = new Map(lists.map((l) => [l.apple_list_id, l]));
    const now = this.now();
    const seen = new Set<string>();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const r of rems) {
        const l = listByApple.get(r.listId);
        if (!l) continue;
        seen.add(r.id);
        const t = this.db.prepare('SELECT * FROM tasks WHERE reminders_item_id = ?').get(r.id) as unknown as TaskRow | undefined;
        if (!t) {
          this.db
            .prepare(
              `INSERT INTO tasks (id, reminders_item_id, reminder_list_id, title, status, due_at, due_all_day, source, completed_at, last_touched_at, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?, 'import', ?, ?, ?, ?)`,
            )
            .run(crypto.randomUUID(), r.id, l.id, r.title, r.completed ? 'done' : 'open', r.dueUtc, r.dueAllDay ? 1 : 0, r.completedAtUtc, now, now, now);
          res.imported++;
          continue;
        }
        this.applyReminder(t, r, now, res);
      }
      // Open tasks whose reminder disappeared (deleted on the phone) are marked dropped, never silently erased.
      const open = this.db.prepare("SELECT t.id, t.reminders_item_id, l.apple_list_id FROM tasks t JOIN reminder_lists l ON l.id = t.reminder_list_id WHERE l.included = 1 AND t.reminders_item_id IS NOT NULL AND t.status NOT IN ('done','dropped')").all() as { id: string; reminders_item_id: string }[];
      for (const o of open) {
        if (!seen.has(o.reminders_item_id)) {
          this.db.prepare("UPDATE tasks SET status = 'dropped', updated_at = ? WHERE id = ?").run(now, o.id);
          res.vanished++;
        }
      }
      this.db.prepare("INSERT INTO sync_state(key,value,updated_at) VALUES ('tasks_last_ok',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").run(now, now);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return res;
  }

  private applyReminder(t: TaskRow, r: BackendReminder, now: string, res: { updated: number; completedOnPhone: number }): void {
    let changed = false;
    if (t.title !== r.title || t.due_at !== r.dueUtc || Boolean(t.due_all_day) !== r.dueAllDay) {
      this.db.prepare('UPDATE tasks SET title = ?, due_at = ?, due_all_day = ?, updated_at = ? WHERE id = ?').run(r.title, r.dueUtc, r.dueAllDay ? 1 : 0, now, t.id);
      changed = true;
    }
    if (r.completed && t.status !== 'done') {
      this.db.prepare("UPDATE tasks SET status = 'done', completed_at = ?, updated_at = ? WHERE id = ?").run(r.completedAtUtc ?? now, now, t.id);
      res.completedOnPhone++;
      changed = true;
    } else if (!r.completed && (t.status === 'done' || t.status === 'dropped')) {
      this.db.prepare("UPDATE tasks SET status = 'open', completed_at = NULL, updated_at = ? WHERE id = ?").run(now, t.id);
      changed = true;
    }
    if (changed) res.updated++;
  }
}
