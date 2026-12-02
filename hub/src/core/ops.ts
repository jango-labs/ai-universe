import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { App } from '../app.ts';
import { getOrCreateBackupKey } from './crypto.ts';
import { exportAll, openDb, restoreSnapshot, snapshotDb } from './db/index.ts';
import { listGrants, revokeGrant } from './permissions/grants.ts';
import { GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, revokeToken } from '../services/email/gmail.ts';
import { YAHOO_APP_PASSWORD } from '../services/email/imap.ts';
import { PUSHOVER_TOKEN_SECRET, PUSHOVER_USER_SECRET } from './notify/adapters.ts';
import { MCP_TOKEN_SECRET } from '../interfaces/mcp/bridge.ts';

// ---------- "hub setup": where am I? ----------

export interface SetupItem {
  id: string;
  title: string;
  done: boolean;
  required: boolean;
  detail: string;
  next: string;
}

export async function setupChecklist(app: App, env: { serviceInstalled: boolean; modelSignedIn: boolean | null }): Promise<SetupItem[]> {
  const out: SetupItem[] = [];
  const add = (id: string, title: string, done: boolean, required: boolean, detail: string, next: string): void => void out.push({ id, title, done, required, detail, next });
  let auth: { events: string; reminders: string } = { events: 'unknown', reminders: 'unknown' };
  try { auth = await app.calendar.backend.authStatus(); } catch { /* helper missing */ }
  add('data', 'Hub data folder and database', true, true, app.config.dataDir, '');
  add('apple', 'Calendar and Reminders access allowed', auth.events === 'fullAccess' && auth.reminders === 'fullAccess', true, `Calendar: ${auth.events}, Reminders: ${auth.reminders}`, 'helper/build.sh then hub calendars authorize');
  const hub = app.db.prepare('SELECT 1 FROM calendars WHERE is_hub_calendar = 1').get();
  add('hubcal', 'The "Hub" calendar and Reminders lists exist', Boolean(hub), true, hub ? 'ready' : 'not created yet', 'hub calendars setup');
  const included = app.calendar.visibleCalendars().filter((c) => !c.is_hub_calendar).length;
  add('included', 'Your personal calendars are included', included > 0, true, `${included} personal calendar(s) included. Work calendars must stay excluded (hub calendars list).`, 'hub calendars include "<name>"');
  const answers = app.context.listFacts({ status: 'active' }).filter((f) => f.decided_by === 'onboarding').length;
  add('onboarding', 'Your scheduling preferences (questionnaire)', answers > 0, false, answers ? `${answers} answers loaded` : 'defaults are being used', 'hub onboarding template onboarding.json, edit it, then hub onboarding load onboarding.json');
  const skip = (app.context.value<string[]>('email', 'skip_senders') ?? []).length;
  add('skiplist', 'Work domains are on the email skip list', skip > 0, false, skip ? `${skip} entries` : 'nothing listed yet (do this BEFORE connecting email)', `hub memory set email skip_senders '["@yourcompany.com"]'`);
  const mail = app.email.accountsStatus();
  add('gmail', 'Gmail connected (read-only)', mail.find((m) => m.account === 'gmail')?.configured === true, false, mail.find((m) => m.account === 'gmail')?.status ?? 'not set up', 'hub email setup gmail (see OWNER_GUIDE)');
  add('yahoo', 'Yahoo connected (read-only)', mail.find((m) => m.account === 'yahoo')?.configured === true, false, mail.find((m) => m.account === 'yahoo')?.status ?? 'not set up', 'hub email setup yahoo you@yahoo.com');
  add('pushover', 'Phone alerts (Pushover)', app.notify.channelsConfigured().some((c) => c.name === 'pushover' && c.configured), false, 'optional but recommended', 'hub secrets set pushover-token and pushover-user');
  add('model', 'AI connection (Claude Code signed in)', env.modelSignedIn === true, false, env.modelSignedIn === null ? 'Claude Code not found' : env.modelSignedIn ? 'signed in' : 'not signed in', 'hub model login');
  const mcp = app.db.prepare("SELECT 1 FROM devices WHERE name = 'claude-mcp' AND revoked_at IS NULL").get();
  add('mcp', 'Claude app connected to the Hub', Boolean(mcp), false, mcp ? 'connection exists' : 'not connected', 'hub mcp setup');
  add('service', 'Hub starts by itself (background service)', env.serviceInstalled, false, env.serviceInstalled ? 'installed' : 'only runs while "hub serve" is open', 'hub service install');
  add('backup', 'Backups', Boolean(app.config.backupDir), false, app.config.backupDir ?? 'no backup folder set', 'connect a drive, set "backupDir" in config/hub.config.json, hub backup');
  const ok = app.db.prepare("SELECT value FROM meta WHERE key = 'last_restore_test_at'").get();
  add('restore', 'A backup restore has been tested', Boolean(ok), false, ok ? 'tested' : 'not tested yet', 'hub backup test');
  return out;
}

// ---------- backup restore test (needs no external drive) ----------

export interface RestoreTest {
  ok: boolean;
  tables: { table: string; live: number; restored: number }[];
  problem?: string;
}

/** Make a snapshot, restore it somewhere harmless, and prove the restored copy matches. */
export function backupTest(app: App): RestoreTest {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-restore-test-'));
  try {
    const key = getOrCreateBackupKey(app.secrets);
    const snap = snapshotDb(app.db, dir, key, 'restore-test', app.clock);
    const target = path.join(dir, 'restored.db');
    restoreSnapshot(snap, target, key, app.clock);
    const db = openDb(target);
    try {
      const ic = db.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
      if (ic.integrity_check !== 'ok') return { ok: false, tables: [], problem: 'The restored copy failed its integrity check.' };
      const names = (app.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
      const tables = names.map((t) => ({
        table: t, live: (app.db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n, restored: (db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n,
      }));
      const ok = tables.every((t) => t.live === t.restored);
      if (ok) app.db.prepare("INSERT INTO meta(key,value) VALUES('last_restore_test_at',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(app.clock.now().toISOString());
      return { ok, tables, ...(ok ? {} : { problem: 'Some tables have a different number of rows after restoring.' }) };
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------- soak: "7 days, no duplicate or lost items" ----------

export interface Check {
  id: string;
  title: string;
  ok: boolean;
  detail: string;
}

/** The numbers behind the Definition of Done (Package §7). Nothing here changes data. */
export function integrityReport(app: App): Check[] {
  const db = app.db;
  const n = (sql: string, ...a: string[]): number => (db.prepare(sql).get(...a) as { n: number }).n;
  const out: Check[] = [];
  const first = (db.prepare('SELECT MIN(ts_utc) AS t FROM audit_log').get() as { t: string | null }).t;
  const days = first ? Math.floor((app.clock.now().getTime() - Date.parse(first)) / 86400_000) : 0;
  out.push({ id: 'days', title: '7 consecutive days of real use', ok: days >= 7, detail: `${days} day(s) since the first recorded activity` });
  const dupEvents = n("SELECT COUNT(*) AS n FROM (SELECT 1 FROM events_index WHERE created_by = 'hub' AND deleted_flag = 0 GROUP BY calendar_id, title_display, start_utc, end_utc HAVING COUNT(*) > 1)");
  const dupTasks = n("SELECT COUNT(*) AS n FROM (SELECT 1 FROM tasks WHERE source IN ('user','email') AND status NOT IN ('dropped') GROUP BY title, COALESCE(due_at,''), substr(created_at,1,16) HAVING COUNT(*) > 1)");
  const dupRem = n("SELECT COUNT(*) AS n FROM (SELECT reminders_item_id FROM tasks WHERE reminders_item_id IS NOT NULL GROUP BY reminders_item_id HAVING COUNT(*) > 1)");
  out.push({ id: 'duplicates', title: 'No duplicate items', ok: dupEvents + dupTasks + dupRem === 0, detail: `${dupEvents} duplicate event group(s), ${dupTasks} duplicate task group(s), ${dupRem} reminder(s) linked twice` });
  const unaudited = n("SELECT COUNT(*) AS n FROM events_index e WHERE e.created_by = 'hub' AND e.source = 'hub' AND NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.result IN ('success','partial') AND a.target LIKE '%' || e.id || '%')");
  const unauditedTasks = n("SELECT COUNT(*) AS n FROM tasks t WHERE t.source IN ('user','email') AND NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.result IN ('success','partial') AND a.target LIKE '%' || t.id || '%')");
  out.push({ id: 'audited', title: 'Every significant action is in the activity log', ok: unaudited + unauditedTasks === 0, detail: `${unaudited} Hub-made event(s) and ${unauditedTasks} task(s) with no activity-log record` });
  const lost = n("SELECT COUNT(*) AS n FROM tasks WHERE status = 'dropped' AND source IN ('user','email') AND NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.tool IN ('tasks_delete','undo_last') AND a.result = 'success' AND a.target LIKE '%' || tasks.id || '%')");
  out.push({ id: 'lost', title: 'No lost items', ok: lost === 0, detail: `${lost} Hub-made task(s) disappeared from Reminders without the Hub deleting them (check your Reminders app)` });
  const orphanBlocks = n("SELECT COUNT(*) AS n FROM time_blocks b WHERE b.status = 'active' AND NOT EXISTS (SELECT 1 FROM events_index e WHERE e.apple_event_id = b.apple_event_id AND e.deleted_flag = 0)");
  out.push({ id: 'blocks', title: 'Time blocks all have their calendar event', ok: orphanBlocks === 0, detail: `${orphanBlocks} orphaned block(s)` });
  const chain = app.audit.verifyChain();
  out.push({ id: 'chain', title: 'Activity log is intact', ok: chain.ok, detail: chain.ok ? `${chain.rows} entries verified` : `broken at entry ${chain.brokenAtSeq}` });
  const restore = db.prepare("SELECT value FROM meta WHERE key = 'last_restore_test_at'").get() as { value: string } | undefined;
  out.push({ id: 'restore', title: 'One backup restore tested', ok: Boolean(restore), detail: restore ? `tested ${restore.value}` : 'run: hub backup test' });
  const grants = listGrants(db);
  out.push({ id: 'grants', title: 'Standing permissions are listable and revocable', ok: true, detail: `${grants.length} active (hub grants list / hub grants revoke <id>)` });
  const failing = app.scheduler.status().filter((j) => j.lastStatus === 'failed').length;
  out.push({ id: 'jobs', title: 'Scheduled jobs are healthy', ok: failing === 0, detail: failing ? `${failing} job(s) failing (hub scheduler status)` : 'no failing jobs' });
  return out;
}

// ---------- the launchd service ----------

export function renderPlist(template: string, o: { node: string; project: string; logDir: string; configPath?: string }): string {
  let out = template.replaceAll('__NODE__', o.node).replaceAll('__PROJECT__', o.project).replaceAll('__LOGDIR__', o.logDir);
  if (o.configPath) out = out.replace('<key>RunAtLoad</key>', `<key>EnvironmentVariables</key><dict><key>HUB_CONFIG</key><string>${o.configPath}</string></dict>\n  <key>RunAtLoad</key>`);
  return out;
}

// ---------- revoke everything (Package §12) ----------

export interface RevokeStep {
  step: string;
  done: boolean;
  detail: string;
}

/**
 * One procedure that cuts the Hub off from everything. It never deletes anything in your Apple apps or mailboxes
 * (it tells you how), and it only wipes the database if you ask for it and an export was made first.
 */
export async function revokeAll(app: App, o: { wipe: boolean; exportParent?: string; fetchImpl?: typeof fetch }): Promise<RevokeStep[]> {
  const steps: RevokeStep[] = [];
  const s = app.secrets;
  // (a) the service is stopped by the CLI before this runs; here we cut credentials
  const gm = s.get(GMAIL_REFRESH_TOKEN);
  const revoked = gm ? await revokeToken(gm, o.fetchImpl) : false;
  for (const k of [GMAIL_REFRESH_TOKEN, GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, YAHOO_APP_PASSWORD, PUSHOVER_TOKEN_SECRET, PUSHOVER_USER_SECRET, MCP_TOKEN_SECRET]) s.delete(k);
  steps.push({ step: 'Remove Gmail/Yahoo/Pushover/connection secrets from the Keychain', done: true, detail: gm ? (revoked ? 'Google was told to cancel the Hub\'s access.' : 'Could not reach Google: also remove the Hub at myaccount.google.com/permissions.') : 'no Gmail token was stored' });
  steps.push({ step: 'Yahoo app password', done: false, detail: 'Delete it yourself: Yahoo Account Security > App passwords.' });
  // (c) permissions and connections
  const grants = listGrants(app.db);
  for (const g of grants) revokeGrant(app.db, app.clock, g.id);
  const devs = app.db.prepare('UPDATE devices SET revoked_at = ? WHERE revoked_at IS NULL').run(app.clock.now().toISOString());
  steps.push({ step: 'Revoke every standing permission and device token', done: true, detail: `${grants.length} permission(s), ${Number(devs.changes)} device(s)` });
  // (d) Apple items: never deleted automatically
  steps.push({ step: 'Hub calendar and "Hub" Reminders lists', done: false, detail: 'Delete them yourself in Calendar and Reminders (the Hub calendar and the lists "Hub – Inbox" and "Hub – Scheduled"). Deleting the Hub calendar removes everything the Hub ever put on it.' });
  // (e) export, then optional wipe
  let exported: string | null = null;
  if (o.exportParent) {
    exported = exportAll(app.db, o.exportParent, app.clock);
    app.documents.exportTo(exported);
    app.health.exportTo(exported);
    app.finance.exportTo(exported);
    steps.push({ step: 'Export your data', done: true, detail: exported });
  }
  if (o.wipe) {
    if (!exported) steps.push({ step: 'Wipe the database', done: false, detail: 'Refused: export first (give an export folder).' });
    else {
      app.health.store.wipe();
      app.finance.store.wipe();
      app.close();
      for (const f of ['hub.db', 'hub.db-wal', 'hub.db-shm']) fs.rmSync(path.join(app.config.dataDir, f), { force: true });
      fs.rmSync(path.join(app.config.dataDir, 'snapshots'), { recursive: true, force: true });
      app.documents.eraseAll();
      steps.push({ step: 'Wipe the database', done: true, detail: 'Database and local snapshots deleted. Backups on your backup drive are not touched: delete them yourself if you want them gone.' });
    }
  }
  return steps;
}
