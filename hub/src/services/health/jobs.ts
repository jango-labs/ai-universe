import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { App } from '../../app.ts';

export const ICLOUD_HEALTH_FOLDER = 'Personal AI Hub Health';

export function icloudRoot(): string {
  return path.join(os.homedir(), 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
}

/** Folders the Hub watches for health files. Nothing outside these is ever read. */
export function healthInboxFolders(app: App): { path: string; kind: 'hub' | 'icloud' | 'custom'; exists: boolean }[] {
  const out: { path: string; kind: 'hub' | 'icloud' | 'custom'; exists: boolean }[] = [];
  const own = path.join(app.config.dataDir, 'health-inbox');
  out.push({ path: own, kind: 'hub', exists: fs.existsSync(own) });
  const ic = path.join(icloudRoot(), ICLOUD_HEALTH_FOLDER);
  out.push({ path: ic, kind: 'icloud', exists: fs.existsSync(ic) });
  try {
    const extra = JSON.parse(app.health.store.getMeta('inbox_folders') ?? '[]') as string[];
    for (const f of extra) if (typeof f === 'string' && path.isAbsolute(f)) out.push({ path: f, kind: 'custom', exists: fs.existsSync(f) });
  } catch { /* an unreadable list means no extra folders */ }
  return out;
}

export function ensureOwnInbox(app: App): string {
  const own = path.join(app.config.dataDir, 'health-inbox');
  fs.mkdirSync(own, { recursive: true, mode: 0o700 });
  return own;
}

/** Look for new files, and tell the owner (in generic words) if the data has gone quiet. Never changes anything but the Health database. */
export async function healthInboxScan(app: App): Promise<number> {
  ensureOwnInbox(app);
  const folders = healthInboxFolders(app).filter((f) => f.exists).map((f) => f.path);
  const reports = await app.health.importer.scan(folders);
  if (reports.length) app.log.info('health inbox', { imported: reports.filter((r) => r.status === 'done').length, partial: reports.filter((r) => r.status === 'partial').length, failed: reports.filter((r) => r.status === 'failed').length });
  return reports.length;
}

export async function healthSweep(app: App): Promise<void> {
  const st = app.health.status();
  const limit = app.context.value<number>('health', 'stale_after_days') ?? 3;
  if (st.hasData && st.daysSinceData !== null && st.daysSinceData > limit) {
    await app.notify.request({ agent: 'health', level: 'routine', eventType: 'health_sync_stale', title: 'Health data has not updated', body: 'Open Health in the dashboard to see when your phone last sent data.', dedupeKey: 'health:stale', stateHash: st.latestDataDate ?? 'none' });
  }
  if (app.context.value<boolean>('health', 'notify_changes')) {
    const ov = app.health.overview();
    if (ov.changes.length) await app.notify.request({ agent: 'health', level: 'routine', eventType: 'health_change', title: 'Something in your health data changed', body: 'Open Health in the dashboard to look.', dedupeKey: 'health:change', stateHash: ov.changes.join('|').slice(0, 200) });
  }
  await procedureSweep(app);
}

/**
 * The owner's procedure schedules: say once, in generic words, when a reminder time has come and when a date has passed.
 * The reminder itself is already on the Reminders list. This never books anything and never names the procedure.
 */
export async function procedureSweep(app: App): Promise<number> {
  let sent = 0;
  for (const p of app.health.procedures.attention()) {
    const overdue = p.state === 'overdue';
    const r = await app.notify.request({
      agent: 'health', level: 'routine', eventType: overdue ? 'health_procedure_overdue' : 'health_procedure',
      title: overdue ? 'A health appointment date has passed' : 'Time to book a health appointment',
      body: overdue ? 'Open Health > Check-ups to record that it was done, or to move the date.' : 'Open Health > Check-ups to see which one.',
      dedupeKey: `health:proc:${overdue ? 'overdue' : 'remind'}:${p.planId}:${p.nextDue}`, stateHash: p.nextDue, relatedRef: `health:procedure:${p.planId}`,
    });
    if (r.id && !r.suppressed) sent++;
  }
  return sent;
}

export function registerHealthJobs(app: App): void {
  app.scheduler.register({ name: 'health_data_inbox', schedule: { kind: 'interval', everyMs: 10 * 60_000 }, run: async () => void (await healthInboxScan(app)) });
  app.scheduler.register({ name: 'health_data_check', schedule: { kind: 'daily', time: () => '09:15', graceMin: 600 }, run: async () => void (await healthSweep(app)) });
}
