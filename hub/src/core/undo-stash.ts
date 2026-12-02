import crypto from 'node:crypto';
import type { Clock } from './clock.ts';
import type { Db } from './db/index.ts';

const KEEP_DAYS = 14; // undo only reaches back 24 hours; the extra days are slack

/** Keep an exact copy of something a change is about to replace, and return the id to put in the activity log's undo note. */
export function stash(db: Db, clock: Clock, payload: unknown): string {
  const id = crypto.randomUUID();
  const now = clock.now();
  db.prepare('DELETE FROM undo_snapshots WHERE created_at < ?').run(new Date(now.getTime() - KEEP_DAYS * 86400_000).toISOString());
  db.prepare('INSERT INTO undo_snapshots (id, payload, created_at) VALUES (?,?,?)').run(id, JSON.stringify(payload), now.toISOString());
  return id;
}

export function unstash<T>(db: Db, id: string): T {
  const r = db.prepare('SELECT payload FROM undo_snapshots WHERE id = ?').get(id) as { payload: string } | undefined;
  if (!r) throw new Error('The saved copy needed to undo this is gone, so it cannot be undone automatically.');
  return JSON.parse(r.payload) as T;
}
