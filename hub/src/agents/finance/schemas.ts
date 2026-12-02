import { bool, int, num, obj, str, type Schema } from '../../core/permissions/schemas.ts';
import { CATEGORIES, CYCLES } from '../../services/finance/service.ts';

const DATE = 'a date like 2026-11-01';
const CATEGORY: Schema = { type: 'string', enum: [...CATEGORIES] };
const CYCLE: Schema = { type: 'string', enum: [...CYCLES], description: 'How often' };

/** Argument descriptions for the Finance tools. There is deliberately no field for an account, card or routing number. */
export const FINANCE_SCHEMAS: Record<string, Schema> = {
  finance_overview: obj({}),
  finance_bills_list: obj({ includeClosed: bool('Also show closed bills') }),
  finance_bill_get: obj({ billId: str('Bill id') }, ['billId']),
  finance_upcoming: obj({ days: int('How many days ahead (default 30)', 1, 365) }),
  finance_expenses_list: obj({ from: str(`First day, ${DATE}`), to: str(`Last day, ${DATE}`), category: CATEGORY, tripId: str('Only this trip'), limit: int('How many (default 50)', 1, 200) }),
  finance_spending: obj({ month: str('The month, like 2026-10 (default this month)') }),
  finance_budgets_list: obj({}),
  finance_trip_spend: obj({ tripId: str('Trip id') }, ['tripId']),
  finance_commitments_list: obj({}),
  finance_import_from_review: obj({ reviewItemId: str('Review Queue item id') }, ['reviewItemId']),
  finance_bill_save: obj({
    billId: str('Pass to change an existing bill'), name: str('e.g. "Electricity"'), category: CATEGORY, amount: num('The usual amount, in dollars (leave out if it varies)', 0, 100_000_000), cycle: CYCLE, nextDue: str(`Next due date, ${DATE}`),
    autopay: bool('Paid automatically'), status: { type: 'string', enum: ['active', 'paused', 'closed'] }, notes: str('Short note (no account numbers)'), adminRecordId: str('The subscription or policy in Personal Admin this bill is for, so it is counted once'),
    sourceRef: str('From finance_import_from_review, so the email is marked handled'),
  }),
  finance_bill_paid: obj({ billId: str('Bill id'), paidOn: str(`The day it was paid (default today), ${DATE}`), amount: num('What was paid, if different from usual, in dollars', 0, 100_000_000), note: str('Short note') }, ['billId']),
  finance_bill_delete: obj({ billId: str('Bill id') }, ['billId']),
  finance_expense_add: obj({ amount: num('What was spent, in dollars', 0, 100_000_000), spentOn: str(`The day (default today), ${DATE}`), category: CATEGORY, shop: str('Where'), note: str('Short note'), tripId: str('Count it toward this trip'), purchaseId: str('Log this purchase from Purchases (once)') }, ['amount']),
  finance_expense_delete: obj({ expenseId: str('Expense id') }, ['expenseId']),
  finance_budget_save: obj({ kind: { type: 'string', enum: ['total', 'category', 'trip'], description: 'total = everything per month; category = one category per month; trip = one trip in total' }, key: str('The category, or the trip id (leave out for total)'), amount: num('The budget in dollars', 0, 100_000_000) }, ['kind', 'amount']),
  finance_budget_delete: obj({ budgetId: str('Budget id') }, ['budgetId']),
  finance_commitment_save: obj({ commitmentId: str('Pass to change an existing commitment'), name: str('e.g. "Car loan"'), amount: num('The amount each time, in dollars', 0, 100_000_000), cycle: CYCLE, nextDue: str(`Next date, ${DATE}`), endsOn: str(`When it ends, ${DATE}`), notes: str('Short note (no account numbers)'), status: { type: 'string', enum: ['active', 'ended'] } }),
  finance_commitment_delete: obj({ commitmentId: str('Commitment id') }, ['commitmentId']),
  finance_tasks_sync: obj({}),
};
