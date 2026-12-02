import type { App } from '../app.ts';
import { EventKitBackend } from './calendar/eventkit-backend.ts';

export const SYNC_PAST_DAYS = 1;
export const SYNC_FUTURE_DAYS = 30;
export const SYNC_INTERVAL_MS = 60_000;

export interface SyncReport {
  events: { seen: number; removed: number; changed: boolean } | { error: string };
  tasks: { imported: number; updated: number; completedOnPhone: number; vanished: number } | { error: string };
}

/** One pass: calendars + events + tasks. A failure in one part never blocks the other. */
export async function syncAll(app: App): Promise<SyncReport> {
  const now = app.clock.now().getTime();
  const start = new Date(now - SYNC_PAST_DAYS * 86400_000).toISOString();
  const end = new Date(now + SYNC_FUTURE_DAYS * 86400_000).toISOString();
  const report: SyncReport = { events: { error: 'not run' }, tasks: { error: 'not run' } };
  try {
    await app.calendar.discover();
    report.events = await app.calendar.syncRange(start, end);
    if (report.events.changed) await app.bus.emit('calendar.changed', { seen: report.events.seen });
  } catch (e) {
    report.events = { error: (e as Error).message };
    app.log.warn('event sync failed', { message: (e as Error).message });
  }
  try {
    report.tasks = await app.tasks.sync();
  } catch (e) {
    report.tasks = { error: (e as Error).message };
    app.log.warn('task sync failed', { message: (e as Error).message });
  }
  try { app.blocks.reconcile(); } catch (e) { app.log.warn('block reconcile failed', { message: (e as Error).message }); }
  app.calendar.pruneSnapshots();
  return report;
}

/** Keeps the Hub within about a minute of the iPhone: polls every minute and also reacts to Apple's change signal. */
export function startSyncLoop(app: App, intervalMs = SYNC_INTERVAL_MS): () => void {
  let stopped = false;
  let pending = false;
  let running = false;
  const run = async (): Promise<void> => {
    if (stopped) return;
    if (running) { pending = true; return; }
    running = true;
    try { await syncAll(app); } finally { running = false; }
    if (pending) { pending = false; void run(); }
  };
  void run();
  const timer = setInterval(() => void run(), intervalMs);
  let debounce: NodeJS.Timeout | null = null;
  const child = app.calendar.backend instanceof EventKitBackend
    ? app.calendar.backend.watch(
        () => { if (debounce) clearTimeout(debounce); debounce = setTimeout(() => void run(), 2000); },
        (why) => app.log.warn('calendar change watcher stopped; falling back to polling', { why }),
      )
    : null;
  return () => {
    stopped = true;
    clearInterval(timer);
    if (debounce) clearTimeout(debounce);
    child?.kill();
  };
}
