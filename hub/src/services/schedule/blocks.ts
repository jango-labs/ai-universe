import crypto from 'node:crypto';
import type { Clock } from '../../core/clock.ts';
import type { Db } from '../../core/db/index.ts';
import type { CalendarService, EventRow } from '../calendar/service.ts';
import type { TaskService } from '../tasks/service.ts';

export type BlockPurpose = 'focus' | 'task' | 'routine' | 'buffer' | 'planning' | 'hold';

export interface BlockRow {
  id: string;
  event_id: string;
  apple_event_id: string;
  purpose: BlockPurpose;
  linked_task_id: string | null;
  linked_routine_id: string | null;
  created_by: string;
  status: 'proposed' | 'active' | 'released' | 'completed';
  auto_adjustable: number;
  created_at: string;
}

export interface RoutineLink {
  addInstance(routineId: string, startUtc: string, endUtc: string, eventRowId: string | null): string;
}

export class TimeBlockService {
  private routines: RoutineLink | null = null;
  attachRoutines(r: RoutineLink): void {
    this.routines = r;
  }
  private db: Db;
  private cal: CalendarService;
  private tasks: TaskService;
  private clock: Clock;
  constructor(db: Db, cal: CalendarService, tasks: TaskService, clock: Clock) {
    this.db = db;
    this.cal = cal;
    this.tasks = tasks;
    this.clock = clock;
  }

  get(id: string): BlockRow | null {
    return (this.db.prepare('SELECT * FROM time_blocks WHERE id = ?').get(id) as BlockRow | undefined) ?? null;
  }

  active(): BlockRow[] {
    return this.db.prepare("SELECT * FROM time_blocks WHERE status = 'active' ORDER BY created_at").all() as unknown as BlockRow[];
  }

  forEvent(eventRowId: string): BlockRow | null {
    return (this.db.prepare("SELECT * FROM time_blocks WHERE event_id = ? AND status = 'active'").get(eventRowId) as BlockRow | undefined) ?? null;
  }

  /** Create a block on the Hub calendar, mark it flexible, link it to its task. */
  async create(i: { purpose: BlockPurpose; title: string; startUtc: string; endUtc: string; timezone: string; taskId?: string | null; routineId?: string | null; createdBy: string; key: string; autoAdjustable?: boolean }): Promise<{ block: BlockRow; event: EventRow }> {
    const ev = await this.cal.createEvent({ title: i.title, startUtc: i.startUtc, endUtc: i.endUtc, timezone: i.timezone, allDay: false, key: i.key });
    const existing = this.db.prepare('SELECT * FROM time_blocks WHERE apple_event_id = ? AND status = ?').get(ev.apple_event_id, 'active') as BlockRow | undefined;
    if (existing) return { block: existing, event: ev }; // retry of the same request
    const now = this.clock.now().toISOString();
    const id = crypto.randomUUID();
    this.db.prepare("UPDATE events_index SET flexibility = 'flexible', linked_task_id = ? WHERE id = ?").run(i.taskId ?? null, ev.id);
    this.db
      .prepare(
        `INSERT INTO time_blocks (id, event_id, apple_event_id, purpose, linked_task_id, linked_routine_id, created_by, status, auto_adjustable, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?, 'active', ?,?,?)`,
      )
      .run(id, ev.id, ev.apple_event_id, i.purpose, i.taskId ?? null, i.routineId ?? null, i.createdBy, i.autoAdjustable === false ? 0 : 1, now, now);
    if (i.routineId && this.routines) this.routines.addInstance(i.routineId, i.startUtc, i.endUtc, ev.id);
    if (i.taskId) {
      this.db.prepare("UPDATE tasks SET status = 'scheduled', scheduled_block_event_id = ?, updated_at = ?, last_touched_at = ? WHERE id = ? AND status IN ('open','waiting')").run(ev.id, now, now, i.taskId);
    }
    return { block: this.get(id)!, event: ev };
  }

  async adjust(blockId: string, patch: { startUtc?: string; endUtc?: string }): Promise<{ block: BlockRow; event: EventRow }> {
    const b = this.get(blockId);
    if (!b || b.status !== 'active') throw new Error('That time block is not active.');
    const row = this.cal.eventById(b.event_id);
    if (!row) throw new Error('The calendar event for this block no longer exists.');
    const updated = await this.cal.updateEvent(row, patch, 'this');
    const now = this.clock.now().toISOString();
    this.db.prepare("UPDATE events_index SET flexibility = 'flexible' WHERE id = ?").run(updated.id);
    this.db.prepare('UPDATE time_blocks SET event_id = ?, updated_at = ? WHERE id = ?').run(updated.id, now, blockId);
    if (b.linked_task_id) this.db.prepare('UPDATE tasks SET scheduled_block_event_id = ? WHERE id = ?').run(updated.id, b.linked_task_id);
    return { block: this.get(blockId)!, event: updated };
  }

  /**
   * After a calendar sync: follow blocks that were moved on the phone, release blocks whose event is gone
   * (their task goes back to open), and complete blocks whose task is done.
   */
  reconcile(): { moved: number; released: number; completed: number } {
    const res = { moved: 0, released: 0, completed: 0 };
    const now = this.clock.now().toISOString();
    for (const b of this.active()) {
      const row = this.db.prepare('SELECT * FROM events_index WHERE apple_event_id = ? AND deleted_flag = 0 ORDER BY updated_at DESC').get(b.apple_event_id) as EventRow | undefined;
      if (!row) {
        this.db.prepare("UPDATE time_blocks SET status = 'released', updated_at = ? WHERE id = ?").run(now, b.id);
        if (b.linked_task_id) this.db.prepare("UPDATE tasks SET status = 'open', scheduled_block_event_id = NULL, updated_at = ? WHERE id = ? AND status = 'scheduled'").run(now, b.linked_task_id);
        if (b.linked_routine_id) this.db.prepare("UPDATE routine_instances SET outcome = 'moved', reason = 'calendar event removed', ts = ? WHERE event_id = ? AND outcome IS NULL").run(now, b.event_id);
        res.released++;
        continue;
      }
      if (row.id !== b.event_id) {
        this.db.prepare('UPDATE time_blocks SET event_id = ?, updated_at = ? WHERE id = ?').run(row.id, now, b.id);
        if (b.linked_task_id) this.db.prepare('UPDATE tasks SET scheduled_block_event_id = ? WHERE id = ?').run(row.id, b.linked_task_id);
        if (b.linked_routine_id) this.db.prepare('UPDATE routine_instances SET event_id = ?, planned_start = ?, planned_end = ? WHERE event_id = ? AND outcome IS NULL').run(row.id, row.start_utc, row.end_utc, b.event_id);
        res.moved++;
      }
      this.db.prepare("UPDATE events_index SET flexibility = 'flexible' WHERE id = ?").run(row.id);
      if (b.linked_task_id) {
        const t = this.db.prepare('SELECT status FROM tasks WHERE id = ?').get(b.linked_task_id) as { status: string } | undefined;
        if (t?.status === 'done') {
          this.db.prepare("UPDATE time_blocks SET status = 'completed', updated_at = ? WHERE id = ?").run(now, b.id);
          res.completed++;
        }
      }
    }
    return res;
  }
}
