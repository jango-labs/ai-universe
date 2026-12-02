import type { App } from '../../app.ts';
import { addDays } from '../../core/time.ts';
import { proposeReminders } from '../home/jobs.ts';

const HOUR = 3600_000;

/**
 * Watching the bills. Runs hourly. It records bill reminders you ticked off as paid, sends quiet notifications, and, when bills are coming due,
 * PROPOSES the reminders for your approval. Notifications are marked sensitive: they never carry a name or an amount (only "a bill is overdue"),
 * never reach Critical, and say each thing once. It never pays anything.
 */
export async function financeSweep(app: App): Promise<{ sent: number; settled: number; proposed: boolean }> {
  const fn = app.finance;
  let sent = 0;
  const tell = async (n: Parameters<App['notify']['request']>[0]): Promise<void> => { const r = await app.notify.request(n); if (r.id && !r.suppressed) sent++; };
  const settled = await fn.settleTasks();
  const today = fn.today();
  for (const b of fn.listBills()) {
    if (b.status !== 'active' || !b.next_due || b.autopay) continue;
    if (b.next_due < today) {
      await tell({ agent: 'finance', level: 'important', eventType: 'finance_bill_overdue', title: 'A bill is overdue', body: 'Open Money to see which one.', dedupeKey: `finance:overdue:${b.id}:${b.next_due}`, stateHash: b.next_due, relatedRef: `finance:bill:${b.id}` });
    } else if (b.next_due <= addDays(today, fn.billLead())) {
      await tell({ agent: 'finance', level: 'routine', eventType: 'finance_bill_due', title: 'A bill is coming due', body: 'Open Money to see which one.', dedupeKey: `finance:due:${b.id}:${b.next_due}`, stateHash: b.next_due, relatedRef: `finance:bill:${b.id}` });
    }
  }
  const month = fn.spending() as { byCategory: { category: string; spent: number; budget?: number }[]; overallBudget?: number; totalSpent: number; month: string };
  for (const c of month.byCategory) {
    if (c.budget !== undefined && c.spent > c.budget) await tell({ agent: 'finance', level: 'routine', eventType: 'finance_budget', title: 'A budget has been passed this month', body: 'Open Money to see which one.', dedupeKey: `finance:budget:${month.month}:${c.category}`, stateHash: 'over', relatedRef: 'finance:budgets' });
  }
  if (month.overallBudget !== undefined && month.totalSpent > month.overallBudget) await tell({ agent: 'finance', level: 'routine', eventType: 'finance_budget', title: 'Your monthly budget has been passed', body: 'Open Money to see the month.', dedupeKey: `finance:budget:${month.month}:total`, stateHash: 'over', relatedRef: 'finance:budgets' });
  const proposed = await proposeReminders(app, 'finance_tasks_sync', fn.tasksNeeded().length > 0, 'finance');
  return { sent, settled, proposed };
}

export function registerFinanceJobs(app: App): void {
  app.scheduler.register({ name: 'finance_sweep', schedule: { kind: 'interval', everyMs: HOUR }, run: async () => void (await financeSweep(app)) });
}
