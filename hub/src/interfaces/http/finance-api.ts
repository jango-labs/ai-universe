import type { App } from '../../app.ts';
import { CATEGORIES, CYCLES } from '../../services/finance/service.ts';
import { auditOwner, json, type ApiContext } from './api.ts';

const bad = (c: ApiContext, msg: string, code = 400): boolean => json(c.res, code, { error: msg });

/**
 * The Money page: the owner's own view of the Finance compartment. Records are changed through /api/act (the same approval step as everything else);
 * the only direct actions are the owner's own two settings. Nothing here is ever sent to an assistant.
 */
export async function handleFinanceApi(app: App, c: ApiContext): Promise<boolean> {
  const { url, req, res } = c;
  const p = url.pathname;
  const m = req.method ?? 'GET';
  const fn = app.finance;
  const settings = (): Record<string, unknown> => ({ assistantAccess: Boolean(app.context.value<boolean>('finance', 'assistant_access')), billLeadDays: fn.billLead() });

  if (m === 'GET' && p === '/api/finance') {
    const month = url.searchParams.get('month') ?? undefined;
    if (month && !/^\d{4}-\d{2}$/.test(month)) return bad(c, 'The month must look like 2026-10.');
    await fn.settleTasks().catch(() => undefined);
    return json(res, 200, {
      today: fn.today(), settings: settings(), categories: CATEGORIES, cycles: CYCLES, overview: fn.overview(), spending: fn.spending(month), upcoming: fn.upcoming(30),
      bills: fn.listBills({ includeClosed: true }).map((b) => fn.presentBill(b)), budgets: fn.listBudgets().map((b) => fn.presentBudget(b)), commitments: fn.listCommitments().map((x) => fn.presentCommitment(x)),
      expenses: fn.listExpenses({ limit: 60 }).map((x) => fn.presentExpense(x)), unloggedPurchases: fn.unloggedPurchases(),
      trips: app.travel.listTrips({ includeFinished: true }).map((t) => ({ tripId: t.id, name: t.name, dates: t.start_date ? `${t.start_date} to ${t.end_date}` : null })),
      paperwork: (app.admin.list().filter((r) => r.amount_cents !== null).map((r) => ({ recordId: r.id, title: r.title, kind: r.kind }))),
    });
  }
  if (m === 'GET' && p === '/api/finance/trip') {
    const id = url.searchParams.get('tripId') ?? '';
    try { return json(res, 200, fn.tripSpend(id)); } catch (e) { return bad(c, (e as Error).message, 404); }
  }
  if (m === 'POST' && p === '/api/finance/settings') {
    const b = c.body;
    try {
      if ('assistantAccess' in b) app.context.setActive({ namespace: 'finance', key: 'assistant_access', value: Boolean(b.assistantAccess), decidedBy: 'owner' });
      if ('billLeadDays' in b) app.context.setActive({ namespace: 'finance', key: 'bill_lead_days', value: Number(b.billLeadDays), decidedBy: 'owner' });
    } catch (e) { return bad(c, (e as Error).message.replace(/^finance\.bill_lead_days:/, 'Days before a bill is due:')); }
    auditOwner(app, c, 'finance_settings', 'saved money settings');
    return json(res, 200, { ok: true, settings: settings() });
  }
  return false;
}
