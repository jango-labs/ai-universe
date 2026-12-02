import type { App } from '../../app.ts';
import { addDays } from '../../core/time.ts';

const HOUR = 3600_000;

/**
 * Watching your shopping research. Runs hourly and only sends quiet notifications (which respect your quiet hours and daily limits): a return window
 * about to close, and a search whose date is near with no favourite yet. It never changes anything and never proposes a purchase.
 */
export async function purchasesSweep(app: App): Promise<{ sent: number }> {
  const pu = app.purchases;
  let sent = 0;
  const tell = async (n: Parameters<App['notify']['request']>[0]): Promise<void> => { const r = await app.notify.request(n); if (r.id && !r.suppressed) sent++; };
  const today = pu.today();
  for (const p of pu.listPurchases({ limit: 200 })) {
    if (!p.return_by || p.return_by < today) continue;
    const days = Math.round((Date.parse(p.return_by) - Date.parse(today)) / 86400_000);
    if (days > 7) continue;
    await tell({ agent: 'purchases', level: days <= 2 ? 'important' : 'routine', eventType: 'purchases_return', title: `Return window closing: ${p.name}`, body: `The last day to return it is ${p.return_by}${days === 0 ? ' (today)' : ` (${days} day${days === 1 ? '' : 's'})`}.`, dedupeKey: `purchases:return:${p.id}:${days <= 2 ? 'soon' : 'week'}`, stateHash: p.return_by, relatedRef: `purchase:${p.id}` });
  }
  for (const proj of pu.listProjects({ status: 'researching' })) {
    if (!proj.target_date || proj.target_date < today || proj.target_date > addDays(today, 7)) continue;
    const fav = pu.candidatesOf(proj.id).find((c) => c.status === 'preferred' || c.status === 'chosen');
    await tell({ agent: 'purchases', level: 'routine', eventType: 'purchases_target', title: `Decision date near: ${proj.title}`, body: fav ? `You wanted to decide by ${proj.target_date}. Your favourite so far is ${fav.name}.` : `You wanted to decide by ${proj.target_date} and no product is marked as your favourite yet.`, dedupeKey: `purchases:target:${proj.id}`, stateHash: `${proj.target_date}:${fav?.id ?? ''}`, relatedRef: `purchases:${proj.id}` });
  }
  return { sent };
}

export function registerPurchasesJobs(app: App): void {
  app.scheduler.register({ name: 'purchases_sweep', schedule: { kind: 'interval', everyMs: HOUR }, run: async () => void (await purchasesSweep(app)) });
}
