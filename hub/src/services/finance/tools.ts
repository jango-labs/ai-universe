import type { ToolContext, ToolDef, ToolEnv, ToolRegistry } from '../../core/permissions/registry.ts';
import { recordHandshake } from '../../core/handshake.ts';
import type { EmailService } from '../email/service.ts';
import { CATEGORIES, CYCLES, FinanceService, money, type BillRow, type CommitmentRow } from './service.ts';

const fn = (e: ToolEnv): FinanceService => e.finance as FinanceService;

/**
 * Money is the most protected thing the Hub holds. Asking a CLOUD assistant about it sends what it reads to Claude to answer; the owner decides that,
 * once, in Money > Privacy (off by default). A LOCAL assistant never sends anything anywhere, so it needs no permission. The dashboard's own pages and the
 * Hub's own timers never come through an assistant, so they always work.
 */
function allowed(ctx: ToolContext, e: ToolEnv): void {
  // the dashboard, the Hub's own timers, and an action the owner already approved (checked when it was proposed) are not assistants
  if (ctx.triggerRef === 'dashboard' || ctx.origin === 'schedule' || ctx.origin === 'confirmation') return;
  if (ctx.engine === 'local') return;
  const on = (e.context as { value<T>(n: string, k: string): T | undefined }).value<boolean>('finance', 'assistant_access');
  if (!on) throw new Error('Money questions are switched off for the cloud AI. Use the local AI on this Mac (Settings > AI engine), which needs no permission because nothing leaves the Mac, or allow Claude to read your money records under Money > Privacy. The Money page works without either.');
}

function unknownFields(a: object, allowed: string[], extra: string[] = []): string | null {
  for (const k of Object.keys(a)) if (!allowed.includes(k) && !extra.includes(k)) return `Unknown field "${k}". (Account, card and routing numbers are never kept here.)`;
  return null;
}
const attempt = (f: () => unknown): string | null => { try { f(); return null; } catch (x) { return (x as Error).message; } };
const undoWith = (e: ToolEnv, plan: Parameters<FinanceService['applyUndo']>[0]): { financeUndo: { stash: string } } => ({ financeUndo: { stash: fn(e).keep(plan) } });
/** What the activity log may say: that something was done, never a name or an amount. */
const idsOnly = (a: Record<string, unknown>): unknown => Object.fromEntries(Object.entries(a).filter(([k]) => /Id$/.test(k)));

const BILL_FIELDS = ['name', 'category', 'amount', 'cycle', 'nextDue', 'autopay', 'status', 'notes', 'adminRecordId'];
const COMMIT_FIELDS = ['name', 'amount', 'cycle', 'nextDue', 'endsOn', 'notes', 'status'];

export function registerFinanceTools(registry: ToolRegistry): void {
  /** Every money tool is refused up front for a cloud assistant that has not been allowed (see allowed), before it can propose, describe or explain anything. */
  const reg = <A>(def: ToolDef<A>): void => registry.register<A>({ ...def, guard: (ctx, e) => { try { allowed(ctx, e); return null; } catch (x) { return (x as Error).message; } } });
  const read = <A>(name: string, description: string, run: (a: A, e: ToolEnv) => unknown, validate?: (a: A, e: ToolEnv) => string | null): void => {
    reg<A>({
      name, description, permClass: 'READ', auditView: (a) => idsOnly(a as Record<string, unknown>), validate,
      handler: (a, ctx, e) => { allowed(ctx, e); return { result: run(a, e), accessed: [{ source: 'money', count: 1 }] }; },
    });
  };

  read<Record<string, never>>('finance_overview', 'Your money at a glance: this month\'s spending against your budgets, what is due in the next two weeks, overdue and soon-due bills, and how many purchases have not been logged as an expense.', (_a, e) => fn(e).overview());
  read<{ includeClosed?: boolean }>('finance_bills_list', 'Your recurring bills with the usual amount, how often, the next due date and whether each is overdue or due soon. Account numbers are never kept.', (a, e) => { const rows = fn(e).listBills({ includeClosed: Boolean(a.includeClosed) }).map((b) => fn(e).presentBill(b)); return { bills: rows, count: rows.length, today: fn(e).today() }; });
  read<{ billId: string }>('finance_bill_get', 'One bill with its payment history (what you recorded as paid, and when).', (a, e) => ({ bill: fn(e).presentBill(fn(e).getBill(a.billId)), payments: fn(e).paymentsOf(a.billId) }), (a, e) => (a.billId ? attempt(() => fn(e).getBill(a.billId)) : 'billId is required.'));
  read<{ days?: number }>('finance_upcoming', 'Known money going out in the next N days (default 30): bills, commitments, renewals and subscriptions kept in Personal Admin, and planned purchases from Purchases, with a total of those that have an amount. It cannot know about spending nobody entered.', (a, e) => fn(e).upcoming(a.days ?? 30), (a) => unknownFields(a, ['days']) ?? (a.days !== undefined && !(Number.isInteger(a.days) && a.days >= 1 && a.days <= 365) ? 'days must be a whole number from 1 to 365.' : null));
  read<{ from?: string; to?: string; category?: string; tripId?: string; limit?: number }>('finance_expenses_list', 'What you recorded as spent, newest first. Filter by dates, category or trip.', (a, e) => { const rows = fn(e).listExpenses({ from: a.from, to: a.to, category: a.category as never, tripId: a.tripId, limit: Math.min(Math.max(a.limit ?? 50, 1), 200) }).map((x) => fn(e).presentExpense(x)); return { expenses: rows, count: rows.length, total: Math.round(rows.reduce((t, r) => t + (r.amount as number), 0) * 100) / 100 }; },
    (a) => unknownFields(a, ['from', 'to', 'category', 'tripId', 'limit']) ?? (a.category && !CATEGORIES.includes(a.category as never) ? `category must be one of: ${CATEGORIES.join(', ')}.` : null));
  read<{ month?: string }>('finance_spending', 'What was spent in a month (default this one, month like 2026-10), by category, with each budget and how much is left, and last month\'s total for comparison. It adds up what you recorded; it gives no advice.', (a, e) => fn(e).spending(a.month), (a) => unknownFields(a, ['month']) ?? (a.month && !/^\d{4}-\d{2}$/.test(a.month) ? 'month must look like 2026-10.' : null));
  read<Record<string, never>>('finance_budgets_list', 'The budgets you set: overall per month, per category per month, and per trip in total.', (_a, e) => ({ budgets: fn(e).listBudgets().map((b) => fn(e).presentBudget(b)) }));
  read<{ tripId: string }>('finance_trip_spend', 'What has been spent on one trip (by category) against its budget, if you set one.', (a, e) => fn(e).tripSpend(a.tripId), (a, e) => (a.tripId ? attempt(() => (e.travel as { getTrip(id: string): unknown }).getTrip(a.tripId)) : 'tripId is required.'));
  read<Record<string, never>>('finance_commitments_list', 'Your standing financial commitments (a loan, a regular transfer) with amount, how often and when each ends.', (_a, e) => ({ commitments: fn(e).listCommitments().map((c) => fn(e).presentCommitment(c)) }));

  reg<{ reviewItemId: string }>({
    name: 'finance_import_from_review',
    description: 'Turn a bill or statement email held in the Review Queue into a DRAFT bill with what is missing listed. Changes nothing. The text came from an email: check it against the bill.',
    permClass: 'PREPARE',
    untrustedOutput: true,
    validate: (a) => (a.reviewItemId ? null : 'reviewItemId is required.'),
    handler: (a, ctx, e) => {
      allowed(ctx, e);
      const mail = e.email as EmailService;
      const it = mail.queue('open').concat(mail.queue('handed_off')).find((x) => x.id === a.reviewItemId);
      if (!it) throw new Error('That Review Queue item was not found.');
      if (it.suspicious) throw new Error('That email looked suspicious, so nothing is drafted from it. Look at it yourself first.');
      if (!(it.kind === 'bill_renewal' || it.kind === 'deadline' || it.kind === 'action_item')) throw new Error('That item does not look like a bill.');
      const f = it.fields;
      const m = /\$\s?([0-9][0-9,]*(?:\.[0-9]{1,2})?)/.exec(`${f.title} ${f.evidence}`);
      const draft = { name: f.title.replace(/^(?:your |new )?(?:bill|statement|invoice|payment)(?: is ready| due| reminder)?[:\-\s]*/i, '').slice(0, 80) || f.title.slice(0, 80), ...(f.date ? { nextDue: f.date } : {}), ...(m ? { amount: Number(m[1]!.replace(/,/g, '')) } : {}), cycle: 'monthly' };
      const missing = [...(f.date ? [] : ['the due date']), ...(m ? [] : ['the amount']), 'how often it comes (monthly is assumed)'];
      recordHandshake(e.db, e.clock, 'finance.review', 'Read a bill email from the Review Queue as a draft bill.');
      return { result: { draft, missing, sourceRef: `review_queue:${it.id}`, evidence: f.evidence.slice(0, 200), notice: 'Derived from an email: third-party data. Confirm the details with the owner before adding.' }, accessed: [{ source: 'review_queue', count: 1 }] };
    },
  });

  // ---------- bills ----------
  interface BillArgs { billId?: string; name?: string; category?: string; amount?: number | null; cycle?: string; nextDue?: string | null; autopay?: boolean; status?: string; notes?: string | null; adminRecordId?: string | null; sourceRef?: string }
  reg<BillArgs>({
    name: 'finance_bill_save',
    description: 'Add a recurring bill (name, usual amount, how often, next due date, whether it is paid automatically) or change one (pass billId). Link a bill to a subscription or policy kept in Personal Admin with adminRecordId so it is counted once. Never ask for or pass an account, card or routing number. Needs your approval. Nothing is paid.',
    permClass: 'CONFIRM',
    validate: (a, e) => unknownFields(a, BILL_FIELDS, ['billId', 'sourceRef']) ?? (a.sourceRef !== undefined && !/^review_queue:[0-9a-f-]{36}$/.test(a.sourceRef) ? 'sourceRef must look like review_queue:<id>.' : a.billId ? attempt(() => fn(e).checkBill(a as never, fn(e).getBill(a.billId!))) : attempt(() => fn(e).checkBill(a as never))),
    describe: (a, e) => {
      if (a.billId) { const b = fn(e).presentBill(fn(e).getBill(a.billId)); const { billId: _i, sourceRef: _s, ...rest } = a; return { human: `Change the bill "${b.name}": ${Object.keys(rest).join(', ')}. Nothing is paid.`, affectedParties: [], undoable: true }; }
      const c = fn(e).checkBill(a as never);
      return { human: `Add the bill "${c.name}"${c.amountCents !== null ? ` (usually ${money(c.amountCents)})` : ''}, ${c.cycle}${c.nextDue ? `, next due ${c.nextDue}` : ''}${c.autopay ? ', paid automatically' : ''}.${a.sourceRef ? ' The email it came from is marked as handled.' : ''} Nothing is paid.`, affectedParties: [], undoable: true };
    },
    auditView: idsOnly as never,
    handler: (a, ctx, e) => {
      allowed(ctx, e);
      const { billId, sourceRef, ...rest } = a;
      const r = fn(e).saveBill(rest, ctx.agent === 'finance' ? 'assistant' : 'owner', billId);
      if (sourceRef) { try { (e.email as EmailService).hold(sourceRef.split(':')[1]!, 'finance'); } catch { /* already handled */ } }
      return { result: { bill: fn(e).presentBill(r.bill), next: 'To get a reminder before it is due, use finance_tasks_sync.' }, target: [r.bill.id], undoInfo: undoWith(e, r.before ? { restore: [{ table: 'bills', rows: [fn(e).freeze(r.before)] }] } : { remove: [{ table: 'bills', ids: [r.bill.id] }] }) };
    },
  });

  reg<{ billId: string; paidOn?: string; amount?: number; note?: string }>({
    name: 'finance_bill_paid',
    description: 'Record that the owner PAID a bill (you cannot pay anything): today unless paidOn is given, at the usual amount unless amount is given. Moves the next due date on by one period and ticks off its reminder. Needs your approval.',
    permClass: 'CONFIRM',
    standingEligible: true,
    validate: (a, e) => unknownFields(a, ['billId', 'paidOn', 'amount', 'note']) ?? (a.billId ? attempt(() => { fn(e).getBill(a.billId); if (a.paidOn && (!/^\d{4}-\d{2}-\d{2}$/.test(a.paidOn) || a.paidOn > fn(e).today())) throw new Error('paidOn must be a date like 2026-10-12, not in the future.'); if (a.amount !== undefined && !(Number.isFinite(a.amount) && a.amount >= 0)) throw new Error('amount must be a number of dollars.'); }) : 'billId is required.'),
    describe: (a, e) => { const b = fn(e).presentBill(fn(e).getBill(a.billId)); return { human: `Record that "${b.name}" was paid${a.paidOn ? ` on ${a.paidOn}` : ' today'}${a.amount !== undefined ? ` (${money(Math.round(a.amount * 100))})` : b.amount !== null ? ` (the usual ${money(Math.round((b.amount as number) * 100))})` : ''} and move its next due date on. Nothing is paid by this.`, affectedParties: [], undoable: true }; },
    scopeFacts: () => ({ action: 'finance_bill_paid' }),
    auditView: idsOnly as never,
    handler: async (a, ctx, e) => {
      allowed(ctx, e);
      const r = await fn(e).markPaid(a.billId, { paidOn: a.paidOn, amount: a.amount, note: a.note, source: ctx.agent === 'finance' ? 'assistant' : 'owner' });
      return { result: { bill: fn(e).presentBill(r.bill) }, target: [r.bill.id], undoInfo: undoWith(e, { remove: [{ table: 'payments', ids: [r.payment.id] }], restore: [{ table: 'bills', rows: [fn(e).freeze(r.before)] }], reopen: r.closedTask ? [r.closedTask] : [] }) };
    },
  });

  reg<{ billId: string }>({
    name: 'finance_bill_delete',
    description: 'Remove a bill and its payment history. Always asks first.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => (a.billId ? attempt(() => fn(e).getBill(a.billId)) : 'billId is required.'),
    describe: (a, e) => { const b = fn(e).billBundle(a.billId); return { human: `Delete the bill "${fn(e).presentBill(b.bill).name}" and its ${b.payments.length} recorded payment${b.payments.length === 1 ? '' : 's'}.`, affectedParties: [], undoable: true }; },
    auditView: idsOnly as never,
    handler: (a, ctx, e) => {
      allowed(ctx, e);
      const b = fn(e).billBundle(a.billId);
      const undo = undoWith(e, { restore: [{ table: 'bills', rows: [fn(e).freeze(b.bill)] }, { table: 'payments', rows: b.payments.map((p) => fn(e).freeze(p)) }] });
      fn(e).deleteRows('bills', [a.billId]);
      return { result: { deleted: true }, target: [a.billId], undoInfo: undo };
    },
  });

  // ---------- expenses ----------
  interface ExpArgs { amount: number; spentOn?: string; category?: string; shop?: string; note?: string; tripId?: string; purchaseId?: string }
  reg<ExpArgs>({
    name: 'finance_expense_add',
    description: 'Record something the owner spent (amount in dollars, the day, a category, optionally the shop and a note). Give tripId to count it toward a trip\'s budget, or purchaseId to log a purchase from Purchases (once). Needs your approval.',
    permClass: 'CONFIRM',
    standingEligible: true,
    validate: (a, e) => unknownFields(a, ['amount', 'spentOn', 'category', 'shop', 'note', 'tripId', 'purchaseId']) ?? attempt(() => fn(e).checkExpense({ ...a, merchant: a.shop })),
    describe: (a, e) => { const c = fn(e).checkExpense({ ...a, merchant: a.shop }); return { human: `Record an expense of ${money(c.amountCents)} on ${c.spentOn}, category ${c.category}${c.merchant ? `, ${c.merchant}` : ''}${c.tripId ? ', counted toward a trip' : ''}. Nothing is paid.`, affectedParties: [], undoable: true }; },
    scopeFacts: (a) => ({ action: 'finance_expense_add', hasTrip: Boolean(a.tripId) }),
    auditView: idsOnly as never,
    handler: (a, ctx, e) => {
      allowed(ctx, e);
      const x = fn(e).addExpense({ ...a, merchant: a.shop }, ctx.agent === 'finance' ? 'assistant' : 'owner');
      if (a.purchaseId) recordHandshake(e.db, e.clock, 'finance.purchases', 'A purchase from Purchases was logged as an expense.');
      return { result: { expense: fn(e).presentExpense(x) }, target: [x.id], undoInfo: undoWith(e, { remove: [{ table: 'expenses', ids: [x.id] }] }) };
    },
  });

  reg<{ expenseId: string }>({
    name: 'finance_expense_delete',
    description: 'Remove a recorded expense. Always asks first.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => (a.expenseId ? attempt(() => fn(e).getExpense(a.expenseId)) : 'expenseId is required.'),
    describe: (a, e) => { const x = fn(e).presentExpense(fn(e).getExpense(a.expenseId)); return { human: `Delete the expense of ${money(Math.round((x.amount as number) * 100))} on ${x.spentOn}.`, affectedParties: [], undoable: true }; },
    auditView: idsOnly as never,
    handler: (a, ctx, e) => {
      allowed(ctx, e);
      const x = fn(e).getExpense(a.expenseId);
      const undo = undoWith(e, { restore: [{ table: 'expenses', rows: [fn(e).freeze(x)] }] });
      fn(e).deleteRows('expenses', [a.expenseId]);
      return { result: { deleted: true }, target: [a.expenseId], undoInfo: undo };
    },
  });

  // ---------- budgets ----------
  reg<{ kind: string; key?: string; amount: number }>({
    name: 'finance_budget_save',
    description: 'Set a budget: kind "total" (everything, per month), "category" with key a category (per month), or "trip" with key a trip id (in total). Setting it again changes it. Needs your approval. A budget is a number the owner chose; never suggest one as advice.',
    permClass: 'CONFIRM',
    validate: (a, e) => unknownFields(a, ['kind', 'key', 'amount']) ?? attempt(() => fn(e).checkBudget(a as never)),
    describe: (a, e) => { const c = fn(e).checkBudget(a as never); return { human: `Set the ${c.kind === 'total' ? 'overall monthly' : c.kind === 'category' ? `${c.key} monthly` : 'trip'} budget to ${money(c.amountCents)}. Nothing else changes.`, affectedParties: [], undoable: true }; },
    auditView: () => ({}),
    handler: (a, ctx, e) => {
      allowed(ctx, e);
      const r = fn(e).saveBudget(a);
      return { result: { budget: fn(e).presentBudget(r.budget) }, target: [r.budget.id], undoInfo: undoWith(e, r.before ? { restore: [{ table: 'budgets', rows: [fn(e).freeze(r.before)] }] } : { remove: [{ table: 'budgets', ids: [r.budget.id] }] }) };
    },
  });

  reg<{ budgetId: string }>({
    name: 'finance_budget_delete',
    description: 'Remove a budget. Always asks first.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => (a.budgetId ? attempt(() => fn(e).getBudget(a.budgetId)) : 'budgetId is required.'),
    describe: (a, e) => ({ human: `Delete the budget "${fn(e).presentBudget(fn(e).getBudget(a.budgetId)).label}".`, affectedParties: [], undoable: true }),
    auditView: idsOnly as never,
    handler: (a, ctx, e) => {
      allowed(ctx, e);
      const b = fn(e).getBudget(a.budgetId);
      const undo = undoWith(e, { restore: [{ table: 'budgets', rows: [fn(e).freeze(b)] }] });
      fn(e).deleteRows('budgets', [a.budgetId]);
      return { result: { deleted: true }, target: [a.budgetId], undoInfo: undo };
    },
  });

  // ---------- commitments ----------
  interface CommitArgs { commitmentId?: string; name?: string; amount?: number; cycle?: string; nextDue?: string | null; endsOn?: string | null; notes?: string | null; status?: string }
  reg<CommitArgs>({
    name: 'finance_commitment_save',
    description: 'Add a standing financial commitment (a loan payment, a regular transfer: name, amount, how often, next date, when it ends) or change one (pass commitmentId). Never ask for an account number. Needs your approval. Nothing is paid.',
    permClass: 'CONFIRM',
    validate: (a, e) => unknownFields(a, COMMIT_FIELDS, ['commitmentId']) ?? (a.commitmentId ? attempt(() => fn(e).checkCommitment(a as never, fn(e).getCommitment(a.commitmentId!))) : attempt(() => fn(e).checkCommitment(a as never))),
    describe: (a, e) => {
      if (a.commitmentId) { const c = fn(e).presentCommitment(fn(e).getCommitment(a.commitmentId)); const { commitmentId: _i, ...rest } = a; return { human: `Change the commitment "${c.name}": ${Object.keys(rest).join(', ')}. Nothing is paid.`, affectedParties: [], undoable: true }; }
      const c = fn(e).checkCommitment(a as never);
      return { human: `Add the commitment "${c.name}": ${money(c.amountCents)} ${c.cycle}${c.nextDue ? `, next ${c.nextDue}` : ''}${c.endsOn ? `, ending ${c.endsOn}` : ''}. Nothing is paid.`, affectedParties: [], undoable: true };
    },
    auditView: idsOnly as never,
    handler: (a, ctx, e) => {
      allowed(ctx, e);
      const { commitmentId, ...rest } = a;
      const r = fn(e).saveCommitment(rest, ctx.agent === 'finance' ? 'assistant' : 'owner', commitmentId);
      return { result: { commitment: fn(e).presentCommitment(r.commitment) }, target: [r.commitment.id], undoInfo: undoWith(e, r.before ? { restore: [{ table: 'commitments', rows: [fn(e).freeze(r.before)] }] } : { remove: [{ table: 'commitments', ids: [r.commitment.id] }] }) };
    },
  });

  reg<{ commitmentId: string }>({
    name: 'finance_commitment_delete',
    description: 'Remove a commitment. Always asks first.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => (a.commitmentId ? attempt(() => fn(e).getCommitment(a.commitmentId)) : 'commitmentId is required.'),
    describe: (a, e) => ({ human: `Delete the commitment "${fn(e).presentCommitment(fn(e).getCommitment(a.commitmentId)).name}".`, affectedParties: [], undoable: true }),
    auditView: idsOnly as never,
    handler: (a, ctx, e) => {
      allowed(ctx, e);
      const c = fn(e).getCommitment(a.commitmentId);
      const undo = undoWith(e, { restore: [{ table: 'commitments', rows: [fn(e).freeze(c)] }] });
      fn(e).deleteRows('commitments', [a.commitmentId]);
      return { result: { deleted: true }, target: [a.commitmentId], undoInfo: undo };
    },
  });

  // ---------- reminders: the handshake with the Schedule agent ----------
  reg<Record<string, never>>({
    name: 'finance_tasks_sync',
    description: 'Put bills that are coming due (and are not paid automatically) on your Reminders list, one reminder per due date, so the Schedule agent can find time for them. A reminder carries the bill\'s name and date, never an amount. Creates nothing twice. Ticking one off records the bill as paid. Needs your approval.',
    permClass: 'CONFIRM',
    standingEligible: true,
    validate: (a) => unknownFields(a, []),
    describe: (_a, e) => {
      const n = fn(e).tasksNeeded();
      return { human: n.length ? `Add ${n.length} reminder${n.length === 1 ? '' : 's'} to your Hub Inbox: ${n.slice(0, 6).map((x) => `"${x.title}" (due ${x.due})`).join('; ')}${n.length > 6 ? ` and ${n.length - 6} more` : ''}. They show the bill's name and date only. Nothing is paid.` : 'No bill needs a reminder right now.', affectedParties: [], undoable: true };
    },
    fingerprint: (_a, e) => fn(e).tasksNeeded().map((x) => `${x.id}:${x.due}`).join(','),
    scopeFacts: () => ({ action: 'finance_tasks_sync' }),
    auditView: () => ({}),
    handler: async (_a, ctx, e) => {
      allowed(ctx, e);
      const r = await fn(e).makeTasks();
      return { result: { made: r.made.length, note: r.made.length ? 'They are on your Reminders list now.' : 'Nothing needed a reminder.' }, target: r.made.map((m) => m.taskId), undoInfo: r.made.length ? undoWith(e, { unmake: { made: r.made, before: r.before } }) : undefined };
    },
  });
}

export type { BillRow, CommitmentRow };
void CYCLES;
