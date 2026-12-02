import crypto from 'node:crypto';
import type { Clock } from '../clock.ts';
import type { Db } from '../db/index.ts';
import type { Logger } from '../log.ts';
import { localToUtc } from '../time.ts';

export type Schedule =
  | { kind: 'daily'; time: () => string | null; graceMin: number }
  | { kind: 'weekly'; day: () => string | null; time: () => string | null; graceMin: number }
  | { kind: 'interval'; everyMs: number };

export interface Job {
  name: string;
  schedule: Schedule;
  run: () => Promise<void>;
}

export interface JobStatus {
  job: string;
  lastRunAt: string | null;
  lastSlot: string | null;
  lastStatus: string | null;
  lastError: string | null;
}

const MAX_ATTEMPTS = 3;
const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/**
 * Time-based wake-ups. Remembers what already ran (so a restart never repeats a brief and a late start still catches up,
 * but only within a grace period: a morning brief is useless at 4 PM).
 */
export class Scheduler {
  private db: Db;
  private clock: Clock;
  private log: Logger;
  private tz: () => string;
  private jobs: Job[] = [];
  private running = new Set<string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(db: Db, clock: Clock, log: Logger, tz: () => string) {
    this.db = db;
    this.clock = clock;
    this.log = log;
    this.tz = tz;
  }

  register(job: Job): void {
    if (this.jobs.some((j) => j.name === job.name)) throw new Error(`Job "${job.name}" already registered.`);
    this.jobs.push(job);
  }

  private state(name: string): { last_run_at: string | null; last_slot: string | null; attempts: number } {
    return (this.db.prepare('SELECT last_run_at, last_slot, attempts FROM scheduler_state WHERE job = ?').get(name) as never) ?? { last_run_at: null, last_slot: null, attempts: 0 };
  }

  private save(name: string, f: { runAt?: string | null; slot?: string | null; status: string; error?: string | null; attempts?: number }): void {
    const cur = this.state(name);
    this.db
      .prepare(
        `INSERT INTO scheduler_state (job, last_run_at, last_slot, last_status, last_error, attempts) VALUES (?,?,?,?,?,?)
         ON CONFLICT(job) DO UPDATE SET last_run_at=excluded.last_run_at, last_slot=excluded.last_slot, last_status=excluded.last_status, last_error=excluded.last_error, attempts=excluded.attempts`,
      )
      .run(name, f.runAt ?? cur.last_run_at, f.slot ?? cur.last_slot, f.status, f.error ?? null, f.attempts ?? cur.attempts);
  }

  /** The slot a daily/weekly job is currently responsible for: its key and the instant it was due. Null if not due today. */
  private slotFor(s: Schedule, now: Date): { key: string; at: number; graceMs: number } | null {
    if (s.kind === 'interval') return null;
    const tz = this.tz();
    const time = s.kind === 'daily' ? s.time() : s.time();
    if (!time) return null;
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now);
    if (s.kind === 'weekly') {
      const [y, m, d] = date.split('-').map(Number) as [number, number, number];
      if (DAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] !== s.day()?.toLowerCase()) return null;
    }
    return { key: `${date}T${time}`, at: Date.parse(localToUtc(`${date}T${time}`, tz)), graceMs: s.graceMin * 60_000 };
  }

  /** Check every job once. Safe to call as often as you like. */
  async tick(): Promise<{ ran: string[]; missed: string[]; failed: string[] }> {
    const now = this.clock.now();
    const out = { ran: [] as string[], missed: [] as string[], failed: [] as string[] };
    for (const job of this.jobs) {
      if (this.running.has(job.name)) continue;
      const st = this.state(job.name);
      let due = false;
      let slotKey: string | null = null;
      if (job.schedule.kind === 'interval') {
        due = !st.last_run_at || now.getTime() - Date.parse(st.last_run_at) >= job.schedule.everyMs;
      } else {
        const slot = this.slotFor(job.schedule, now);
        if (!slot || st.last_slot === slot.key || now.getTime() < slot.at) continue;
        if (now.getTime() - slot.at > slot.graceMs) {
          this.save(job.name, { slot: slot.key, status: 'missed', attempts: 0 });
          this.log.warn('scheduled job was missed (too late to run)', { job: job.name });
          out.missed.push(job.name);
          continue;
        }
        due = st.attempts < MAX_ATTEMPTS;
        slotKey = slot.key;
      }
      if (!due) continue;
      this.running.add(job.name);
      try {
        await job.run();
        this.save(job.name, { runAt: now.toISOString(), slot: slotKey ?? undefined, status: 'ok', attempts: 0 });
        out.ran.push(job.name);
      } catch (e) {
        const attempts = job.schedule.kind === 'interval' ? 0 : st.attempts + 1;
        this.save(job.name, { runAt: now.toISOString(), status: 'failed', error: (e as Error).message.slice(0, 200), attempts });
        this.log.warn('scheduled job failed', { job: job.name, attempts });
        out.failed.push(job.name);
      } finally {
        this.running.delete(job.name);
      }
    }
    return out;
  }

  status(): JobStatus[] {
    return this.jobs.map((j) => {
      const r = this.db.prepare('SELECT * FROM scheduler_state WHERE job = ?').get(j.name) as { last_run_at: string | null; last_slot: string | null; last_status: string | null; last_error: string | null } | undefined;
      return { job: j.name, lastRunAt: r?.last_run_at ?? null, lastSlot: r?.last_slot ?? null, lastStatus: r?.last_status ?? null, lastError: r?.last_error ?? null };
    });
  }

  start(everyMs = 30_000): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), everyMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

type Handler = (payload: unknown) => Promise<void> | void;

/** A tiny internal event bus: events are recorded, and in-process subscribers react. */
export class EventBus {
  private db: Db;
  private clock: Clock;
  private log: Logger;
  private subs = new Map<string, { name: string; fn: Handler }[]>();
  constructor(db: Db, clock: Clock, log: Logger) {
    this.db = db;
    this.clock = clock;
    this.log = log;
  }
  subscribe(type: string, name: string, fn: Handler): void {
    this.subs.set(type, [...(this.subs.get(type) ?? []), { name, fn }]);
  }
  async emit(type: string, payload: unknown = {}): Promise<void> {
    const id = crypto.randomUUID();
    const consumed: string[] = [];
    this.db.prepare('INSERT INTO events_bus (id, event_type, payload, ts, consumed_by) VALUES (?,?,?,?,?)').run(id, type, JSON.stringify(payload).slice(0, 2000), this.clock.now().toISOString(), '[]');
    for (const s of this.subs.get(type) ?? []) {
      try {
        await s.fn(payload);
        consumed.push(s.name);
      } catch (e) {
        this.log.warn('event handler failed', { type, handler: s.name, message: (e as Error).message });
      }
    }
    if (consumed.length) this.db.prepare('UPDATE events_bus SET consumed_by = ? WHERE id = ?').run(JSON.stringify(consumed), id);
  }
  prune(days = 7): number {
    return Number(this.db.prepare('DELETE FROM events_bus WHERE ts < ?').run(new Date(this.clock.now().getTime() - days * 86400_000).toISOString()).changes);
  }
}
