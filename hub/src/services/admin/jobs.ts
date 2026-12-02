import type { App } from '../../app.ts';
import { addDays } from '../../core/time.ts';
import { proposeReminders } from '../home/jobs.ts';

const HOUR = 3600_000;

/**
 * Watching the paperwork. Runs hourly. It moves self-renewing subscriptions on, notices renewal reminders you finished (the record then waits
 * for its new date), sends quiet notifications (never Critical, so quiet hours and daily limits always apply), and, when a renewal is inside its
 * lead time, PROPOSES the reminder for your approval. It never renews, pays or contacts anyone.
 */
export async function adminSweep(app: App): Promise<{ sent: number; proposed: boolean }> {
  const ad = app.admin;
  let sent = 0;
  const tell = async (n: Parameters<App['notify']['request']>[0]): Promise<void> => { const r = await app.notify.request(n); if (r.id && !r.suppressed) sent++; };
  ad.rollAutoRenewals();
  const today = ad.today();

  for (const r of ad.settleTasks().waiting) {
    await tell({ agent: 'admin', level: 'important', eventType: 'admin_new_date', title: `Renewed? ${r.title}`, body: 'You ticked off the renewal. Open Paperwork and enter the new expiry date so it is tracked.', dedupeKey: `admin:newdate:${r.id}:${r.expires_on}`, stateHash: r.expires_on ?? '', relatedRef: `admin:${r.id}` });
  }
  for (const r of ad.list()) {
    if (!r.expires_on || ['receipt', 'manual'].includes(r.kind)) continue;
    const days = Math.round((Date.parse(r.expires_on) - Date.parse(today)) / 86400_000);
    const what = r.auto_renews ? 'renews' : 'runs out';
    if (days < 0 && !r.auto_renews) {
      await tell({ agent: 'admin', level: 'important', eventType: 'admin_expired', title: `Expired: ${r.title}`, body: `It ${what === 'renews' ? 'renewed' : 'ran out'} on ${r.expires_on}. Open Paperwork to renew it or archive it.`, dedupeKey: `admin:expired:${r.id}:${r.expires_on}`, stateHash: 'expired', relatedRef: `admin:${r.id}` });
    } else if (days >= 0 && days <= 7) {
      await tell({ agent: 'admin', level: 'important', eventType: 'admin_week', title: `${r.title} ${what} ${days === 0 ? 'today' : `in ${days} day${days === 1 ? '' : 's'}`}`, body: `Date: ${r.expires_on}.`, dedupeKey: `admin:week:${r.id}:${r.expires_on}`, stateHash: '7', relatedRef: `admin:${r.id}` });
    } else if (days > 7 && days <= ad.leadFor(r)) {
      await tell({ agent: 'admin', level: 'routine', eventType: 'admin_lead', title: `Coming up: ${r.title}`, body: `${r.auto_renews ? 'Renews' : 'Runs out'} ${r.expires_on} (${days} days).`, dedupeKey: `admin:lead:${r.id}:${r.expires_on}`, stateHash: 'lead', relatedRef: `admin:${r.id}` });
    }
  }
  void addDays;
  const want = app.context.value<boolean>('admin', 'propose_reminders') ?? true;
  const proposed = await proposeReminders(app, 'admin_tasks_sync', want && ad.tasksNeeded().length > 0, 'admin');
  return { sent, proposed };
}

export function registerAdminJobs(app: App): void {
  app.scheduler.register({ name: 'admin_sweep', schedule: { kind: 'interval', everyMs: HOUR }, run: async () => void (await adminSweep(app)) });
}
