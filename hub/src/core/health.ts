import fs from 'node:fs';
import type { App } from '../app.ts';

export interface Problem {
  /** Stable id for de-duplication. */
  key: string;
  severity: 'important' | 'routine';
  what: string;
  /** Plain steps to fix it. */
  fix: string;
}

/**
 * W14: one place that checks every connection and says what is wrong in plain words, with the exact fix.
 * Nothing here changes anything; notifications about problems go through the normal notification rules.
 */
export async function checkHealth(app: App): Promise<Problem[]> {
  const age = (app.db.prepare('SELECT MIN(ts_utc) AS t FROM audit_log').get() as { t: string | null }).t;
  const hubDays = age ? (app.clock.now().getTime() - Date.parse(age)) / 86400_000 : 0;
  const out: Problem[] = [];
  const now = app.clock.now().getTime();
  const row = <T>(sql: string, ...a: string[]): T | undefined => app.db.prepare(sql).get(...a) as T | undefined;

  // Apple Calendar & Reminders
  try {
    const auth = await app.calendar.backend.authStatus();
    if (auth.events !== 'fullAccess' || auth.reminders !== 'fullAccess') {
      out.push({ key: 'apple:permission', severity: 'important', what: `macOS has not given the Hub full access to ${auth.events !== 'fullAccess' ? 'Calendar' : ''}${auth.events !== 'fullAccess' && auth.reminders !== 'fullAccess' ? ' and ' : ''}${auth.reminders !== 'fullAccess' ? 'Reminders' : ''}.`, fix: 'Run: hub calendars authorize (and allow it), or System Settings > Privacy & Security > Calendars/Reminders.' });
    }
  } catch (e) {
    out.push({ key: 'apple:helper', severity: 'important', what: `The Apple Calendar helper is not working (${(e as Error).message.slice(0, 120)}).`, fix: 'Run: helper/build.sh, then hub calendars authorize.' });
  }
  const evOk = row<{ value: string }>("SELECT value FROM sync_state WHERE key = 'events_last_ok'");
  if (evOk && now - Date.parse(evOk.value) > 30 * 60_000) out.push({ key: 'sync:calendar', severity: 'important', what: `The calendar has not synced since ${evOk.value}.`, fix: 'Your iPhone and Apple Calendar are unaffected. Make sure "hub serve" is running and Calendar access is allowed (hub status).' });
  const tkOk = row<{ value: string }>("SELECT value FROM sync_state WHERE key = 'tasks_last_ok'");
  if (tkOk && now - Date.parse(tkOk.value) > 30 * 60_000) out.push({ key: 'sync:reminders', severity: 'important', what: `Reminders have not synced since ${tkOk.value}.`, fix: 'Your Reminders app is unaffected. Make sure "hub serve" is running and Reminders access is allowed.' });

  // email
  for (const a of app.email.accountsStatus()) {
    if (a.status === 'needs_attention') out.push({ key: `email:${a.account}`, severity: 'important', what: `${a.account === 'gmail' ? 'Gmail' : 'Yahoo'} needs attention: ${a.error ?? 'sign-in problem'}`, fix: a.account === 'gmail' ? 'Run: hub email setup gmail' : 'Create a new Yahoo app password, then: hub secrets set yahoo-app-password' });
  }

  // ways to reach you
  const ch = app.notify.channelsConfigured();
  if (!ch.some((c) => c.configured)) out.push({ key: 'notify:none', severity: 'important', what: 'No notification channel is set up, so nothing can reach you except your brief.', fix: 'Set up Pushover (hub secrets set pushover-token / pushover-user) or enable Mac notifications.' });
  const failed = row<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE state = 'failed' AND created_at >= ?", new Date(now - 24 * 3600_000).toISOString());
  if ((failed?.n ?? 0) > 0) out.push({ key: 'notify:failed', severity: 'important', what: `${failed!.n} notification(s) could not be delivered in the last 24 hours.`, fix: 'Run: hub notify test, and check hub notify status.' });

  // backups
  const cfg = app.config;
  const lastBackup = row<{ value: string }>("SELECT value FROM meta WHERE key = 'last_backup_at'");
  if (!cfg.backupDir) out.push({ key: 'backup:none', severity: 'routine', what: 'No backup folder is set, so there are no backups yet.', fix: 'Connect a backup drive, set "backupDir" in config/hub.config.json, then run: hub backup' });
  else if (lastBackup && !fs.existsSync(cfg.backupDir)) out.push({ key: 'backup:missing', severity: 'important', what: `The backup folder ${cfg.backupDir} is not there (is the drive connected?).`, fix: 'Reconnect the drive and run: hub backup' });
  else if (lastBackup ? now - Date.parse(lastBackup.value) > 3 * 86400_000 : hubDays > 3) out.push({ key: 'backup:old', severity: 'important', what: `The last backup was ${lastBackup ? lastBackup.value : 'never'}.`, fix: 'Check the backup drive is connected, then run: hub backup' });

  // the Hub's own records
  const chain = app.audit.verifyChain();
  if (!chain.ok) out.push({ key: 'audit:chain', severity: 'important', what: `The activity log failed its integrity check at entry ${chain.brokenAtSeq}.`, fix: 'Run: hub audit verify, then restore from a backup if it keeps failing.' });
  for (const j of app.scheduler.status()) {
    if (j.lastStatus === 'failed') out.push({ key: `job:${j.job}`, severity: 'routine', what: `The scheduled job "${j.job}" failed: ${j.lastError ?? 'unknown error'}`, fix: 'Run: hub scheduler status. If it keeps failing, tell me.' });
  }
  return out;
}

/** Tell the owner about problems (once each, through the normal rules). Returns how many were reported. */
export async function reportHealth(app: App, skip: string[] = ['sync:calendar']): Promise<number> {
  let n = 0;
  for (const p of await checkHealth(app)) {
    if (skip.includes(p.key)) continue; // reported by the sweep that owns it
    const r = await app.notify.request({ agent: 'schedule', level: p.severity, eventType: 'integration_problem', title: p.what.slice(0, 120), body: `${p.what} ${p.fix}`, dedupeKey: `health:${p.key}`, stateHash: '' });
    if (!r.suppressed) n++;
  }
  return n;
}
