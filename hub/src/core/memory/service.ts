import crypto from 'node:crypto';
import type { Clock } from '../clock.ts';
import type { Db } from '../db/index.ts';
import { AGENT_POLICIES, type Sensitivity } from '../context/schema.ts';

export type MemoryType = 'profile' | 'historical' | 'agent';
export type Retention = 'routine' | 'decision' | 'agent_review';

export interface MemoryItem {
  id: string;
  type: MemoryType;
  content: string;
  summary: string;
  sensitivity: Sensitivity;
  owner_agent: string;
  readable_by: string[];
  retention_policy: Retention;
  expires_at: string | null;
  status: 'active' | 'proposed' | 'archived' | 'deleted';
  last_used_at: string | null;
  created_at: string;
}

interface Row extends Omit<MemoryItem, 'readable_by'> {
  readable_by: string;
}
const parse = (r: Row): MemoryItem => ({ ...r, readable_by: JSON.parse(r.readable_by) as string[] });

export const ROUTINE_RETENTION_DAYS = 730; // 2 years
export const AGENT_MEMORY_REVIEW_DAYS = 90;

export class MemoryService {
  private db: Db;
  private clock: Clock;
  constructor(db: Db, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  /**
   * Store a memory. Learned (agent) memory starts as 'proposed' and does nothing until approved.
   * Historical routine items expire after 2 years; decisions you flag are kept indefinitely.
   */
  add(i: { type: MemoryType; content: string; summary: string; sensitivity?: Sensitivity; ownerAgent: string; readableBy?: string[]; decision?: boolean }): MemoryItem {
    if (!i.summary.trim() || !i.content.trim()) throw new Error('A memory needs a summary and content.');
    const id = crypto.randomUUID();
    const now = this.clock.now();
    const retention: Retention = i.type === 'agent' ? 'agent_review' : i.decision ? 'decision' : 'routine';
    const expires = retention === 'routine' ? new Date(now.getTime() + ROUTINE_RETENTION_DAYS * 86400_000).toISOString() : null;
    this.db
      .prepare(
        `INSERT INTO memory_items (id, type, content, summary, sensitivity, owner_agent, readable_by, retention_policy, expires_at, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(id, i.type, i.content, i.summary.slice(0, 200), i.sensitivity ?? 'general', i.ownerAgent, JSON.stringify(i.readableBy ?? []), retention, expires, i.type === 'agent' ? 'proposed' : 'active', now.toISOString(), now.toISOString());
    return this.get(id)!;
  }

  get(id: string): MemoryItem | null {
    const r = this.db.prepare('SELECT * FROM memory_items WHERE id = ?').get(id) as Row | undefined;
    return r ? parse(r) : null;
  }

  list(filter: { status?: string; type?: MemoryType } = {}): MemoryItem[] {
    const w = ['1=1'];
    const a: string[] = [];
    if (filter.status) { w.push('status = ?'); a.push(filter.status); }
    if (filter.type) { w.push('type = ?'); a.push(filter.type); }
    return (this.db.prepare(`SELECT * FROM memory_items WHERE ${w.join(' AND ')} ORDER BY created_at`).all(...a) as unknown as Row[]).map(parse);
  }

  /** What an agent may see: its own items, items shared with it, never protected tags it is not cleared for. */
  visibleTo(agent: string): MemoryItem[] {
    const pol = AGENT_POLICIES[agent];
    if (!pol) return [];
    return this.list({ status: 'active' }).filter((m) => pol.sensitivities.includes(m.sensitivity) && (m.owner_agent === agent || m.readable_by.includes(agent)));
  }

  approve(id: string): MemoryItem {
    const r = this.db.prepare("UPDATE memory_items SET status='active', last_used_at=?, updated_at=? WHERE id=? AND status='proposed'").run(this.clock.now().toISOString(), this.clock.now().toISOString(), id);
    if (Number(r.changes) !== 1) throw new Error('That memory is not waiting for approval.');
    return this.get(id)!;
  }

  touch(id: string): void {
    this.db.prepare('UPDATE memory_items SET last_used_at = ? WHERE id = ?').run(this.clock.now().toISOString(), id);
  }

  correct(id: string, content: string, summary?: string): MemoryItem {
    const m = this.get(id);
    if (!m || m.status === 'deleted') throw new Error('No such memory.');
    this.db.prepare('UPDATE memory_items SET content = ?, summary = ?, updated_at = ? WHERE id = ?').run(content, (summary ?? m.summary).slice(0, 200), this.clock.now().toISOString(), id);
    return this.get(id)!;
  }

  /** Remove with a 30-day snapshot. */
  forget(id: string, snapshotDays = 30): string {
    const m = this.get(id);
    if (!m) throw new Error('No such memory.');
    const snap = crypto.randomUUID();
    const now = this.clock.now();
    this.db.prepare('INSERT INTO deleted_snapshots (id, kind, apple_id, payload, deleted_at, expires_at) VALUES (?,?,?,?,?,?)')
      .run(snap, 'memory', m.id, JSON.stringify(m), now.toISOString(), new Date(now.getTime() + snapshotDays * 86400_000).toISOString());
    this.db.prepare('DELETE FROM memory_items WHERE id = ?').run(id);
    return snap;
  }
}
