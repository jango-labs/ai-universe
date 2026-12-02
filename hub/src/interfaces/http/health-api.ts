import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { App } from '../../app.ts';
import { ensureOwnInbox, healthInboxFolders, healthInboxScan, ICLOUD_HEALTH_FOLDER, icloudRoot } from '../../services/health/jobs.ts';
import type { ImportReport } from '../../services/health/importer.ts';
import { BY_KEY } from '../../services/health/metrics.ts';
import type { RecordKind } from '../../services/health/parse-fhir.ts';
import { auditOwner, json, type ApiContext } from './api.ts';
import { createDevice, revokeDevice } from './server.ts';
import { tailscaleBin, tailscaleStatus } from './system-api.ts';

const bad = (c: ApiContext, msg: string, code = 400): boolean => json(c.res, code, { error: msg });
const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.slice(0, max) : '');
const int = (v: string | null, d: number, lo: number, hi: number): number => Math.min(Math.max(Math.round(Number(v ?? d)) || d, lo), hi);
const MAX_UPLOAD = 3 * 1024 * 1024 * 1024;

/** One import at a time, started from the dashboard, with progress the page can poll. */
const job: { state: 'idle' | 'running' | 'done' | 'failed'; file: string; startedAt: string | null; report: ImportReport | null; error: string | null } = { state: 'idle', file: '', startedAt: null, report: null, error: null };

const SETTINGS: Record<string, string> = { units: 'units', assistantAccess: 'assistant_access', notifyChanges: 'notify_changes', sleepGoalHours: 'sleep_goal_hours', stepGoal: 'step_goal', workoutsPerWeekGoal: 'workouts_per_week_goal', staleAfterDays: 'stale_after_days', procedureRemindMonths: 'procedure_remind_months' };

function settings(app: App): Record<string, unknown> {
  const v = (k: string): unknown => app.context.value('health', k) ?? null;
  return { units: v('units'), assistantAccess: Boolean(v('assistant_access')), notifyChanges: Boolean(v('notify_changes')), sleepGoalHours: v('sleep_goal_hours'), stepGoal: v('step_goal'), workoutsPerWeekGoal: v('workouts_per_week_goal'), staleAfterDays: v('stale_after_days'), procedureRemindMonths: v('procedure_remind_months') };
}

function runImport(app: App, c: ApiContext, file: string, display: string, cleanup: boolean): void {
  job.state = 'running'; job.file = display; job.startedAt = app.clock.now().toISOString(); job.report = null; job.error = null;
  void app.health.importer.importPath(file, { waitMs: 60_000 }).then((r) => {
    job.report = r; job.state = r.status === 'failed' ? 'failed' : 'done'; job.error = r.status === 'failed' ? r.note : null;
    auditOwner(app, c, 'health_import', `imported health data (${r.status})`);
  }).catch((e: Error) => { job.state = 'failed'; job.error = e.message; })
    .finally(() => { if (cleanup) fs.rmSync(file, { force: true }); });
}

/** The Health pages. These read the Health compartment directly for the owner; the AI is not involved. */
export async function handleHealthApi(app: App, c: ApiContext): Promise<boolean> {
  const { url, req, res } = c;
  const p = url.pathname;
  const m = req.method ?? 'GET';
  const hs = app.health;
  const q = url.searchParams;

  if (m === 'GET' && p === '/api/health/home') {
    return json(res, 200, { status: hs.status(), overview: hs.overview(), settings: settings(app), fileVaultNote: 'Health data is stored on this Mac. Turning on FileVault (System Settings > Privacy & Security) protects it if the Mac is lost or stolen.' });
  }
  if (m === 'GET' && p === '/api/health/measures') return json(res, 200, { measures: hs.available() });
  if (m === 'GET' && p === '/api/health/series') {
    const metric = q.get('metric') ?? '';
    if (!BY_KEY[metric]) return bad(c, 'Unknown measure.');
    return json(res, 200, hs.series(metric, int(q.get('days'), 30, 1, 3650)));
  }
  if (m === 'GET' && p === '/api/health/sleep') return json(res, 200, hs.sleep(int(q.get('days'), 30, 1, 3650)));
  if (m === 'GET' && p === '/api/health/workouts') return json(res, 200, hs.workouts(int(q.get('days'), 90, 1, 3650), q.get('activity') ?? undefined));
  if (m === 'GET' && p === '/api/health/blood-pressure') return json(res, 200, { readings: hs.bloodPressure(int(q.get('days'), 180, 1, 3650)) });
  if (m === 'GET' && p === '/api/health/records') {
    const kind = (q.get('kind') ?? undefined) as RecordKind | undefined;
    return json(res, 200, { records: hs.records({ kind, query: q.get('q') ?? undefined, limit: int(q.get('limit'), 300, 1, 1000) }), counts: hs.status().counts.records });
  }
  if (m === 'POST' && p === '/api/health/records/manual') {
    try {
      const r = hs.addManualRecord({ kind: str(c.body.kind, 20), name: str(c.body.name, 140), date: str(c.body.date, 10), place: str(c.body.place, 140) || undefined, notes: str(c.body.notes, 600) || undefined, lot: str(c.body.lot, 60) || undefined, directions: str(c.body.directions, 400) || undefined, reactions: str(c.body.reactions, 240) || undefined, value: c.body.value === undefined || c.body.value === '' ? undefined : (c.body.value as number | string), unit: str(c.body.unit, 30) || undefined });
      auditOwner(app, c, 'health_record_added', `added a health record by hand (${str(c.body.kind, 20)})`);
      return json(res, 200, { ok: true, id: r.id });
    } catch (e) { return bad(c, (e as Error).message); }
  }
  const rd = /^\/api\/health\/records\/(manual-[0-9a-f-]{36})\/delete$/.exec(p);
  if (m === 'POST' && rd) {
    try { hs.deleteManualRecord(rd[1]!); auditOwner(app, c, 'health_record_deleted', 'deleted a health record entered by hand'); return json(res, 200, { ok: true }); } catch (e) { return bad(c, (e as Error).message, 404); }
  }
  if (m === 'POST' && /^\/api\/health\/records\/.+\/delete$/.test(p)) return bad(c, 'Only records you entered yourself can be deleted here.', 400);
  const rm = /^\/api\/health\/records\/([\w.-]{1,120})$/.exec(p);
  if (m === 'GET' && rm) { try { return json(res, 200, hs.record(rm[1]!)); } catch (e) { return bad(c, (e as Error).message, 404); } }
  if (m === 'GET' && p === '/api/health/lab-trend') { try { return json(res, 200, hs.labTrend(q.get('name') ?? '')); } catch (e) { return bad(c, (e as Error).message); } }
  if (m === 'GET' && p === '/api/health/visit-summary') return json(res, 200, hs.visitSummary(int(q.get('days'), 90, 7, 365)));
  if (m === 'GET' && p === '/api/health/routine-suggestion') return json(res, 200, hs.routineSuggestion(int(q.get('weeks'), 8, 2, 26)));

  // ---------- connecting the phone ----------
  if (m === 'GET' && p === '/api/health/connect') {
    const dev = app.db.prepare("SELECT id, created_at AS createdAt, last_seen_at AS lastSeenAt FROM devices WHERE name = 'health-sync' AND revoked_at IS NULL").get() as { id: string; createdAt: string; lastSeenAt: string | null } | undefined;
    const ts = tailscaleBin();
    const serve = ts ? tailscaleStatus(ts) : null;
    return json(res, 200, {
      folders: healthInboxFolders(app), icloudAvailable: fs.existsSync(icloudRoot()), icloudFolderName: ICLOUD_HEALTH_FOLDER,
      syncKey: dev ?? null, pushUrl: serve?.url ? `${serve.url.replace(/\/+$/, '')}/ingest/health` : null, tailscaleOn: Boolean(serve?.enabled),
      job, imports: hs.status().imports, lastImportAt: hs.status().lastImportAt,
    });
  }
  if (m === 'GET' && p === '/api/health/import-status') return json(res, 200, job);

  if (m === 'POST' && p === '/api/health/upload') {
    if (job.state === 'running') return bad(c, 'An import is already running. Wait for it to finish.', 409);
    const name = String(req.headers['x-file-name'] ?? 'upload').replace(/[^A-Za-z0-9._ ()-]/g, '_').slice(0, 100) || 'upload';
    if (!/\.(zip|xml|json)$/i.test(name)) return bad(c, 'Choose the Apple Health export (a .zip file), export.xml, or a .json file.');
    const len = Number(req.headers['content-length'] ?? 0);
    if (len > MAX_UPLOAD) return bad(c, 'That file is larger than 3 GB.', 413);
    const dir = ensureOwnInbox(app);
    const tmp = path.join(dir, `.upload-${crypto.randomBytes(4).toString('hex')}-${name}`);
    try {
      let size = 0;
      req.on('data', (b: Buffer) => { size += b.length; if (size > MAX_UPLOAD) req.destroy(new Error('too large')); });
      await pipeline(req, createWriteStream(tmp, { mode: 0o600 }));
    } catch { fs.rmSync(tmp, { force: true }); return bad(c, 'The upload was cut off or too large.', 400); }
    const final = path.join(dir, `upload-${Date.now()}-${name}`);
    fs.renameSync(tmp, final);
    runImport(app, c, final, name, true);
    return json(res, 202, { started: true });
  }
  if (m === 'POST' && p === '/api/health/import-path') {
    if (job.state === 'running') return bad(c, 'An import is already running. Wait for it to finish.', 409);
    const f = typeof c.body.path === 'string' ? c.body.path.trim() : '';
    if (!path.isAbsolute(f) || f.includes('\0') || !fs.existsSync(f)) return bad(c, 'Give the full path of a file or folder on this Mac, for example /Users/you/Downloads/export.zip.');
    runImport(app, c, f, path.basename(f), false);
    return json(res, 202, { started: true });
  }
  if (m === 'POST' && p === '/api/health/scan') {
    if (job.state === 'running') return bad(c, 'An import is already running.', 409);
    const n = await healthInboxScan(app);
    auditOwner(app, c, 'health_scan', 'looked for new health files');
    return json(res, 200, { found: n, imports: hs.status().imports.slice(0, 5) });
  }
  if (m === 'POST' && p === '/api/health/icloud-folder') {
    const dir = path.join(icloudRoot(), ICLOUD_HEALTH_FOLDER);
    if (!fs.existsSync(icloudRoot())) return bad(c, 'iCloud Drive is not turned on for this Mac. Turn it on in System Settings > [your name] > iCloud > Drive first.');
    fs.mkdirSync(dir, { recursive: true });
    const note = path.join(dir, 'READ ME.txt');
    if (!fs.existsSync(note)) fs.writeFileSync(note, 'Personal AI Hub: put your Apple Health export here (the export.zip from the Health app) or the daily file your iPhone saves.\nThe Hub on the Mac Mini looks here every 10 minutes and imports anything new. It never deletes your files.\n');
    auditOwner(app, c, 'health_folder', 'created the Health folder in iCloud Drive');
    return json(res, 200, { ok: true, path: dir });
  }
  if (m === 'POST' && p === '/api/health/folders') {
    const f = typeof c.body.path === 'string' ? c.body.path.trim() : '';
    if (!path.isAbsolute(f) || f.includes('\0')) return bad(c, 'Give a full folder path.');
    const list = (() => { try { return (JSON.parse(hs.store.getMeta('inbox_folders') ?? '[]') as string[]).filter((x) => typeof x === 'string'); } catch { return []; } })();
    if (c.body.action === 'remove') hs.store.setMeta('inbox_folders', JSON.stringify(list.filter((x) => x !== f)));
    else { if (!fs.existsSync(f) || !fs.statSync(f).isDirectory()) return bad(c, 'That folder does not exist on this Mac.'); if (!list.includes(f) && list.length < 5) list.push(f); hs.store.setMeta('inbox_folders', JSON.stringify(list)); }
    auditOwner(app, c, 'health_folder', 'changed the watched health folders');
    return json(res, 200, { folders: healthInboxFolders(app) });
  }
  if (m === 'POST' && p === '/api/health/sync-key') {
    if (c.body.action === 'revoke') { revokeDevice(app, 'health-sync'); auditOwner(app, c, 'health_sync_key', 'turned off the health upload key'); return json(res, 200, { ok: true }); }
    revokeDevice(app, 'health-sync');
    app.db.prepare("DELETE FROM devices WHERE name = 'health-sync'").run();
    const d = createDevice(app, 'health-sync', false);
    auditOwner(app, c, 'health_sync_key', 'created a health upload key');
    return json(res, 200, { ok: true, token: d.token, note: 'Copy this now. It is shown only once. It can only send health data to the Hub.' });
  }

  // ---------- procedure schedules (the owner's own, with reminders) ----------
  const pr = hs.procedures;
  const planBody = (): Record<string, unknown> => {
    const b = c.body;
    const o: Record<string, unknown> = {};
    if (b.name !== undefined) o.name = str(b.name, 120);
    if (b.intervalYears !== undefined && b.intervalYears !== '') o.intervalYears = Number(b.intervalYears);
    if (b.intervalMonths !== undefined && b.intervalMonths !== '') o.intervalMonths = Number(b.intervalMonths);
    if (b.lastDoneOn !== undefined) o.lastDoneOn = str(b.lastDoneOn, 10) || null;
    if (b.nextDueOn !== undefined) o.nextDueOn = str(b.nextDueOn, 10) || null;
    if (b.remindMonthsBefore !== undefined && b.remindMonthsBefore !== '') o.remindMonthsBefore = Number(b.remindMonthsBefore);
    if (b.showNameInReminder !== undefined) o.showNameInReminder = Boolean(b.showNameInReminder);
    if (b.notes !== undefined) o.notes = str(b.notes, 600) || null;
    if (b.status !== undefined) o.status = str(b.status, 10);
    return o;
  };
  if (m === 'GET' && p === '/api/health/procedures') return json(res, 200, { plans: pr.list(), today: pr.today(), defaultRemindMonthsBefore: pr.defaultRemindMonths() });
  if (m === 'POST' && p === '/api/health/procedures') {
    try { const r = await pr.save(planBody()); auditOwner(app, c, 'health_procedure_saved', 'added a procedure schedule'); return json(res, 200, { ok: true, plan: r.plan }); } catch (e) { return bad(c, (e as Error).message); }
  }
  const pm = /^\/api\/health\/procedures\/([0-9a-f-]{36})(?:\/(done|delete))?$/.exec(p);
  if (m === 'POST' && pm) {
    try {
      if (pm[2] === 'done') { const r = await pr.markDone(pm[1]!, str(c.body.doneOn, 10) || null); auditOwner(app, c, 'health_procedure_done', 'recorded a procedure as done'); return json(res, 200, { ok: true, plan: r.plan }); }
      if (pm[2] === 'delete') { await pr.remove(pm[1]!); auditOwner(app, c, 'health_procedure_deleted', 'removed a procedure schedule'); return json(res, 200, { ok: true }); }
      const r = await pr.save(planBody(), pm[1]!); auditOwner(app, c, 'health_procedure_saved', 'changed a procedure schedule'); return json(res, 200, { ok: true, plan: r.plan });
    } catch (e) { return bad(c, (e as Error).message); }
  }

  // ---------- settings and deleting ----------
  if (m === 'POST' && p === '/api/health/settings') {
    try {
      for (const [k, key] of Object.entries(SETTINGS)) {
        if (!(k in c.body)) continue;
        const v = c.body[k];
        const cur = app.context.activeFact('health', key);
        if (v === null || v === '') { if (cur) app.context.forget(cur.id); continue; }
        app.context.setActive({ namespace: 'health', key, value: ['assistantAccess', 'notifyChanges'].includes(k) ? v === true : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v, decidedBy: 'owner' });
      }
    } catch (e) { return bad(c, (e as Error).message.replace(/^health\.[a-z_]+: /, '')); }
    auditOwner(app, c, 'health_settings', 'changed health settings');
    return json(res, 200, { settings: settings(app) });
  }
  if (m === 'POST' && p === '/api/health/delete-all') {
    if (c.body.confirm !== 'DELETE') return bad(c, 'Type DELETE to confirm.');
    hs.eraseAll();
    auditOwner(app, c, 'health_delete_all', 'deleted all health data');
    return json(res, 200, { ok: true });
  }
  void os;
  return false;
}
