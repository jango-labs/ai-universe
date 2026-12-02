import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Clock } from '../../core/clock.ts';
import type { ContextService } from '../../core/context/service.ts';
import { snapshotDb, type Db } from '../../core/db/index.ts';
import { recordHandshake } from '../../core/handshake.ts';
import { addDays, localDate } from '../../core/time.ts';
import { stash, unstash } from '../../core/undo-stash.ts';
import type { AdminService } from '../admin/service.ts';
import { addMonths } from '../home/service.ts';
import { LinkedTasks } from '../linked-tasks.ts';
import type { PurchasesService } from '../purchases/service.ts';
import type { TaskService } from '../tasks/service.ts';
import type { TravelService } from '../travel/service.ts';
import type { FinanceStore } from './store.ts';

export const CATEGORIES = ['housing', 'utilities', 'groceries', 'dining', 'transport', 'travel', 'health', 'insurance', 'subscriptions', 'shopping', 'gifts', 'entertainment', 'education', 'taxes', 'other'] as const;
export type Category = (typeof CATEGORIES)[number];
export const CYCLES = ['weekly', 'monthly', 'quarterly', 'yearly', 'once'] as const;
export type Cycle = (typeof CYCLES)[number];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;

export interface BillRow { id: string; name_enc: Uint8Array; category: Category; amount_cents: number | null; cycle: Cycle; next_due: string | null; autopay: number; status: 'active' | 'paused' | 'closed'; notes_enc: Uint8Array | null; admin_record_id: string | null; last_paid_on: string | null; task_ref: string | null; task_for_due: string | null; created_by: string; created_at: string; updated_at: string }
export interface PaymentRow { id: string; bill_id: string; paid_on: string; amount_cents: number | null; source: string; note_enc: Uint8Array | null; created_at: string }
export interface ExpenseRow { id: string; spent_on: string; amount_cents: number; category: Category; merchant_enc: Uint8Array | null; note_enc: Uint8Array | null; trip_id: string | null; purchase_id: string | null; created_by: string; created_at: string }
export interface BudgetRow { id: string; kind: 'category' | 'trip' | 'total'; key: string; period: 'month' | 'total'; amount_cents: number; created_at: string; updated_at: string }
export interface CommitmentRow { id: string; name_enc: Uint8Array; amount_cents: number; cycle: Cycle; next_due: string | null; ends_on: string | null; notes_enc: Uint8Array | null; status: 'active' | 'ended'; created_by: string; created_at: string; updated_at: string }
export type FinanceTable = 'bills' | 'payments' | 'expenses' | 'budgets' | 'commitments';
const TABLES: FinanceTable[] = ['bills', 'payments', 'expenses', 'budgets', 'commitments'];

interface Deps {
  /** The Hub's main database, used only for the undo store and the hand-over log. Money itself is in the store. */
  db: Db;
  store: FinanceStore;
  clock: Clock;
  context: ContextService;
  tasks: TaskService;
  defaultTz: string;
  admin?: () => AdminService | null;
  purchases?: () => PurchasesService | null;
  travel?: () => TravelService | null;
}

function text(v: unknown, max: number, what: string, required = false): string | null {
  if (v === undefined || v === null || v === '') { if (required) throw new Error(`${what} is required.`); return null; }
  if (typeof v !== 'string' || v.length > max) throw new Error(`${what} must be text up to ${max} characters.`);
  const t = v.trim();
  if (!t && required) throw new Error(`${what} is required.`);
  return t || null;
}
function dateOrNull(v: unknown, what: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !DATE.test(v) || Number.isNaN(Date.parse(v))) throw new Error(`${what} must be a date like 2026-11-01.`);
  return v;
}
export function toCents(v: unknown, what: string, required = false): number | null {
  if (v === undefined || v === null || v === '') { if (required) throw new Error(`${what} is required.`); return null; }
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100_000_000) throw new Error(`${what} must be an amount in dollars from 0 to 100,000,000.`);
  return Math.round(n * 100);
}
export const money = (c: number | null | undefined): string => (c === null || c === undefined ? '' : `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const dollars = (c: number | null): number | null => (c === null ? null : c / 100);

/** The next date a repeating thing falls due after `from`. */
export function nextCycle(cycle: Cycle, from: string): string | null {
  return cycle === 'once' ? null : cycle === 'weekly' ? addDays(from, 7) : addMonths(from, cycle === 'monthly' ? 1 : cycle === 'quarterly' ? 3 : 12);
}

/**
 * Personal Finance & Household Money. It records what you tell it (bills, what you spent, budgets, commitments), watches the dates and adds things up.
 * It never moves money, pays, files or advises. It lives in its own encrypted compartment (finance.db) that no other agent's tools can reach.
 */
export class FinanceService {
  readonly store: FinanceStore;
  readonly d: Deps;
  readonly linked: LinkedTasks;
  constructor(deps: Deps) {
    this.d = deps;
    this.store = deps.store;
    this.linked = new LinkedTasks(deps.tasks, deps.clock, () => this.homeTz());
  }
  private now(): string { return this.d.clock.now().toISOString(); }
  homeTz(): string { return this.d.context.value<string>('profile', 'home_timezone') ?? this.d.defaultTz; }
  today(): string { return localDate(this.now(), this.homeTz()); }
  private id(): string { return crypto.randomUUID(); }
  private q<T>(sql: string, ...args: unknown[]): T[] { return this.store.db.prepare(sql).all(...(args as never[])) as unknown as T[]; }
  private one<T>(sql: string, ...args: unknown[]): T | null { return (this.store.db.prepare(sql).get(...(args as never[])) as T | undefined) ?? null; }
  private enc(s: string | null): Uint8Array | null { return s === null ? null : this.store.encrypt(s); }
  private dec(b: Uint8Array | null): string | null { return this.store.decrypt(b); }
  keep(payload: unknown): string { return stash(this.d.db, this.d.clock, payload); }
  kept<T>(id: string): T { return unstash<T>(this.d.db, id); }
  billLead(): number { return this.d.context.value<number>('finance', 'bill_lead_days') ?? 5; }

  // ---------- generic undo ----------
  deleteRows(table: FinanceTable, ids: string[]): void {
    if (!TABLES.includes(table)) throw new Error('Unknown table.');
    for (const id of ids) this.store.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
  }
  /** Put saved rows back exactly as they were. Encrypted fields are kept as the stored bytes (hex), so nothing readable sits in the undo store. */
  restoreRows(table: FinanceTable, rows: Record<string, unknown>[]): void {
    if (!TABLES.includes(table)) throw new Error('Unknown table.');
    for (const r of rows) {
      const cols = Object.keys(r);
      const vals = cols.map((c) => { const v = r[c]; return v && typeof v === 'object' && '__hex' in (v as object) ? Buffer.from((v as { __hex: string }).__hex, 'hex') : v; });
      this.store.db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')}) ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ')}`).run(...(vals as never[]));
    }
  }
  /** A row as it can be kept in the undo store: byte columns become hex, still encrypted. */
  freeze<T extends object>(row: T): Record<string, unknown> {
    return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Uint8Array ? { __hex: Buffer.from(v).toString('hex') } : v]));
  }
  async applyUndo(plan: { remove?: { table: FinanceTable; ids: string[] }[]; restore?: { table: FinanceTable; rows: Record<string, unknown>[] }[]; unmake?: { made: { taskId: string }[]; before: Record<string, unknown>[] }; reopen?: string[] }): Promise<void> {
    for (const r of plan.remove ?? []) this.deleteRows(r.table, r.ids);
    if (plan.unmake) { for (const m of plan.unmake.made) await this.linked.remove(m.taskId); this.restoreRows('bills', plan.unmake.before); }
    for (const r of plan.restore ?? []) this.restoreRows(r.table, r.rows);
    for (const t of plan.reopen ?? []) await this.linked.reopen(t);
  }

  // ---------- bills ----------
  checkBill(i: Record<string, unknown>, existing?: BillRow): { name: string; category: Category; amountCents: number | null; cycle: Cycle; nextDue: string | null; autopay: boolean; status: BillRow['status']; notes: string | null; adminRecordId: string | null } {
    const name = i.name !== undefined ? text(i.name, 80, 'The name', true)! : existing ? this.dec(existing.name_enc)! : null;
    if (!name) throw new Error('Give the bill a name, for example "Electricity".');
    const category = (i.category ?? existing?.category ?? 'other') as Category;
    if (!CATEGORIES.includes(category)) throw new Error(`category must be one of: ${CATEGORIES.join(', ')}.`);
    const cycle = (i.cycle ?? existing?.cycle ?? 'monthly') as Cycle;
    if (!CYCLES.includes(cycle)) throw new Error(`cycle must be one of: ${CYCLES.join(', ')}.`);
    const status = (i.status ?? existing?.status ?? 'active') as BillRow['status'];
    if (!['active', 'paused', 'closed'].includes(status)) throw new Error('status must be active, paused or closed.');
    const adminRecordId = i.adminRecordId !== undefined ? (i.adminRecordId as string | null) : existing?.admin_record_id ?? null;
    if (adminRecordId) { const ad = this.d.admin?.(); if (!ad) throw new Error('Personal Admin is not available.'); ad.get(adminRecordId); }
    return {
      name, category, amountCents: i.amount !== undefined ? toCents(i.amount, 'The amount') : existing?.amount_cents ?? null, cycle, nextDue: i.nextDue !== undefined ? dateOrNull(i.nextDue, 'nextDue') : existing?.next_due ?? null,
      autopay: i.autopay !== undefined ? Boolean(i.autopay) : Boolean(existing?.autopay), status, notes: i.notes !== undefined ? text(i.notes, 300, 'The notes') : existing ? this.dec(existing.notes_enc) : null, adminRecordId,
    };
  }
  getBill(id: string): BillRow { const r = this.one<BillRow>('SELECT * FROM bills WHERE id = ?', id); if (!r) throw new Error('No such bill.'); return r; }
  listBills(f: { includeClosed?: boolean } = {}): BillRow[] { return this.q<BillRow>(`SELECT * FROM bills ${f.includeClosed ? '' : "WHERE status != 'closed'"} ORDER BY (next_due IS NULL), next_due, created_at`); }
  saveBill(i: Record<string, unknown>, by: string, existingId?: string): { bill: BillRow; before: BillRow | null } {
    const before = existingId ? this.getBill(existingId) : null;
    const c = this.checkBill(i, before ?? undefined);
    const now = this.now();
    if (before) {
      const reset = c.nextDue !== before.next_due;
      this.store.db.prepare('UPDATE bills SET name_enc=?, category=?, amount_cents=?, cycle=?, next_due=?, autopay=?, status=?, notes_enc=?, admin_record_id=?, task_ref=?, task_for_due=?, updated_at=? WHERE id=?')
        .run(this.enc(c.name), c.category, c.amountCents, c.cycle, c.nextDue, c.autopay ? 1 : 0, c.status, this.enc(c.notes), c.adminRecordId, reset ? null : before.task_ref, reset ? null : before.task_for_due, now, before.id);
      return { bill: this.getBill(before.id), before };
    }
    const id = this.id();
    this.store.db.prepare('INSERT INTO bills (id, name_enc, category, amount_cents, cycle, next_due, autopay, status, notes_enc, admin_record_id, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, this.enc(c.name), c.category, c.amountCents, c.cycle, c.nextDue, c.autopay ? 1 : 0, c.status, this.enc(c.notes), c.adminRecordId, by, now, now);
    return { bill: this.getBill(id), before: null };
  }
  billBundle(id: string): { bill: BillRow; payments: PaymentRow[] } { return { bill: this.getBill(id), payments: this.q<PaymentRow>('SELECT * FROM payments WHERE bill_id = ?', id) }; }
  billState(b: BillRow): 'overdue' | 'soon' | 'later' | 'none' | 'inactive' {
    if (b.status !== 'active') return 'inactive';
    if (!b.next_due) return 'none';
    const t = this.today();
    return b.next_due < t ? 'overdue' : b.next_due <= addDays(t, this.billLead()) ? 'soon' : 'later';
  }
  presentBill(b: BillRow): Record<string, unknown> {
    const days = b.next_due ? Math.round((Date.parse(b.next_due) - Date.parse(this.today())) / 86400_000) : null;
    return { billId: b.id, name: this.dec(b.name_enc), category: b.category, amount: dollars(b.amount_cents), cycle: b.cycle, nextDue: b.next_due, daysUntilDue: days, state: this.billState(b), autopay: Boolean(b.autopay), status: b.status, lastPaidOn: b.last_paid_on, notes: this.dec(b.notes_enc), forPaperwork: b.admin_record_id, reminderOnYourList: this.linked.state(b.task_ref) === 'open' };
  }
  /** You paid it. Records the payment and moves the due date on by one cycle. The Hub pays nothing. */
  async markPaid(id: string, a: { paidOn?: string | null; amount?: unknown; source: 'owner' | 'assistant' | 'task'; note?: string | null }): Promise<{ bill: BillRow; payment: PaymentRow; before: BillRow; closedTask: string | null }> {
    const before = this.getBill(id);
    const paidOn = dateOrNull(a.paidOn, 'paidOn') ?? this.today();
    if (paidOn > this.today()) throw new Error('A payment cannot be in the future. Record it once you have paid.');
    const amount = a.amount !== undefined && a.amount !== null ? toCents(a.amount, 'The amount') : before.amount_cents;
    const pid = this.id();
    const closedTask = a.source !== 'task' && (await this.linked.complete(before.task_ref)) ? before.task_ref : null;
    this.store.db.prepare('INSERT INTO payments (id, bill_id, paid_on, amount_cents, source, note_enc, created_at) VALUES (?,?,?,?,?,?,?)').run(pid, id, paidOn, amount, a.source, this.enc(text(a.note, 200, 'The note')), this.now());
    const next = before.next_due ? nextCycle(before.cycle, before.next_due) : nextCycle(before.cycle, paidOn);
    this.store.db.prepare('UPDATE bills SET last_paid_on=?, next_due=?, status=?, task_ref=NULL, task_for_due=NULL, updated_at=? WHERE id=?').run(paidOn, next, before.cycle === 'once' ? 'closed' : before.status, this.now(), id);
    return { bill: this.getBill(id), payment: this.one<PaymentRow>('SELECT * FROM payments WHERE id = ?', pid)!, before, closedTask };
  }
  paymentsOf(billId: string, limit = 12): Record<string, unknown>[] {
    return this.q<PaymentRow>('SELECT * FROM payments WHERE bill_id = ? ORDER BY paid_on DESC, created_at DESC LIMIT ?', billId, limit).map((p) => ({ paidOn: p.paid_on, amount: dollars(p.amount_cents), source: p.source, note: this.dec(p.note_enc) }));
  }

  // ---------- reminders (the handshake with the Schedule agent) ----------
  tasksNeeded(): { id: string; title: string; due: string }[] {
    const t = this.today();
    const lead = this.billLead();
    return this.listBills().filter((b) => b.status === 'active' && !b.autopay && b.next_due && b.next_due <= addDays(t, lead) && b.task_for_due !== b.next_due).map((b) => ({ id: b.id, title: `Bill due: ${this.dec(b.name_enc)}`, due: b.next_due! }));
  }
  async makeTasks(): Promise<{ made: { id: string; title: string; due: string; taskId: string }[]; before: Record<string, unknown>[] }> {
    const made: { id: string; title: string; due: string; taskId: string }[] = [];
    const before: Record<string, unknown>[] = [];
    for (const n of this.tasksNeeded()) {
      const row = this.getBill(n.id);
      // the reminder carries a name and a date only: never an amount
      const task = await this.linked.create({ title: n.title, dueDate: n.due, hard: false, area: 'money', originRef: `finance:${n.id}`, key: `finance:${n.id}:${n.due}` });
      before.push(this.freeze(row));
      this.store.db.prepare('UPDATE bills SET task_ref=?, task_for_due=?, updated_at=? WHERE id=?').run(task.id, n.due, this.now(), n.id);
      made.push({ ...n, taskId: task.id });
    }
    if (made.length) recordHandshake(this.d.db, this.d.clock, 'finance.tasks', `Made ${made.length} Reminders task${made.length === 1 ? '' : 's'} for bills coming due.`, { count: made.length });
    return { made, before };
  }
  /** A bill reminder you ticked off means you paid it: record the payment at the usual amount and move the date on. */
  async settleTasks(): Promise<number> {
    let n = 0;
    for (const b of this.q<BillRow>('SELECT * FROM bills WHERE task_ref IS NOT NULL')) {
      if (this.linked.state(b.task_ref) !== 'done') continue;
      const done = this.linked.doneOn(b.task_ref!);
      await this.markPaid(b.id, { paidOn: done > this.today() ? this.today() : done, source: 'task', note: 'from the ticked reminder' });
      recordHandshake(this.d.db, this.d.clock, 'tasks.finance_done', 'A bill reminder was ticked off in Reminders; recorded it as paid and set the next date.');
      n++;
    }
    return n;
  }

  // ---------- expenses ----------
  checkExpense(i: Record<string, unknown>): { spentOn: string; amountCents: number; category: Category; merchant: string | null; note: string | null; tripId: string | null; purchaseId: string | null } {
    const spentOn = dateOrNull(i.spentOn, 'spentOn') ?? this.today();
    if (spentOn > this.today()) throw new Error('An expense cannot be in the future.');
    const amount = toCents(i.amount, 'The amount', true)!;
    const category = (i.category ?? 'other') as Category;
    if (!CATEGORIES.includes(category)) throw new Error(`category must be one of: ${CATEGORIES.join(', ')}.`);
    const tripId = (i.tripId as string | null | undefined) ?? null;
    if (tripId) { const tv = this.d.travel?.(); if (!tv) throw new Error('Travel is not available.'); tv.getTrip(tripId); }
    const purchaseId = (i.purchaseId as string | null | undefined) ?? null;
    if (purchaseId) {
      const pu = this.d.purchases?.(); if (!pu) throw new Error('Purchases is not available.'); pu.getPurchase(purchaseId);
      if (this.one('SELECT 1 FROM expenses WHERE purchase_id = ?', purchaseId)) throw new Error('That purchase is already logged as an expense.');
    }
    return { spentOn, amountCents: amount, category, merchant: text(i.merchant, 80, 'The shop'), note: text(i.note, 200, 'The note'), tripId, purchaseId };
  }
  addExpense(i: Record<string, unknown>, by: string): ExpenseRow {
    const c = this.checkExpense(i);
    const id = this.id();
    this.store.db.prepare('INSERT INTO expenses (id, spent_on, amount_cents, category, merchant_enc, note_enc, trip_id, purchase_id, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(id, c.spentOn, c.amountCents, c.category, this.enc(c.merchant), this.enc(c.note), c.tripId, c.purchaseId, by, this.now());
    return this.getExpense(id);
  }
  getExpense(id: string): ExpenseRow { const r = this.one<ExpenseRow>('SELECT * FROM expenses WHERE id = ?', id); if (!r) throw new Error('No such expense.'); return r; }
  listExpenses(f: { from?: string; to?: string; category?: Category; tripId?: string; limit?: number } = {}): ExpenseRow[] {
    const where: string[] = []; const args: unknown[] = [];
    if (f.from) { where.push('spent_on >= ?'); args.push(f.from); }
    if (f.to) { where.push('spent_on <= ?'); args.push(f.to); }
    if (f.category) { where.push('category = ?'); args.push(f.category); }
    if (f.tripId) { where.push('trip_id = ?'); args.push(f.tripId); }
    return this.q<ExpenseRow>(`SELECT * FROM expenses ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY spent_on DESC, created_at DESC LIMIT ?`, ...args, f.limit ?? 200);
  }
  presentExpense(e: ExpenseRow): Record<string, unknown> {
    return { expenseId: e.id, spentOn: e.spent_on, amount: e.amount_cents / 100, category: e.category, shop: this.dec(e.merchant_enc), note: this.dec(e.note_enc), tripId: e.trip_id, purchaseId: e.purchase_id };
  }
  /** What was spent in a month (YYYY-MM, default this one), by category, against the budgets you set. Adds up what you recorded; nothing more. */
  spending(month?: string): Record<string, unknown> {
    const m = month && MONTH.test(month) ? month : this.today().slice(0, 7);
    const from = `${m}-01`, to = addDays(addMonths(from, 1), -1);
    const rows = this.q<{ category: Category; total: number; n: number }>('SELECT category, SUM(amount_cents) AS total, COUNT(*) AS n FROM expenses WHERE spent_on >= ? AND spent_on <= ? GROUP BY category ORDER BY total DESC', from, to);
    const total = rows.reduce((a, r) => a + r.total, 0);
    const budgets = this.q<BudgetRow>("SELECT * FROM budgets WHERE period = 'month'");
    const totalBudget = budgets.find((b) => b.kind === 'total');
    const spentOf = (c: string): number => rows.find((r) => r.category === c)?.total ?? 0;
    const prev = this.q<{ total: number }>('SELECT SUM(amount_cents) AS total FROM expenses WHERE spent_on >= ? AND spent_on <= ?', addMonths(from, -1), addDays(from, -1))[0]?.total ?? 0;
    return {
      month: m, from, to, totalSpent: total / 100, entries: rows.reduce((a, r) => a + r.n, 0), byCategory: rows.map((r) => ({ category: r.category, spent: r.total / 100, entries: r.n, ...(budgets.find((b) => b.kind === 'category' && b.key === r.category) ? { budget: budgets.find((b) => b.kind === 'category' && b.key === r.category)!.amount_cents / 100, left: (budgets.find((b) => b.kind === 'category' && b.key === r.category)!.amount_cents - r.total) / 100 } : {}) })),
      categoryBudgetsWithNoSpend: budgets.filter((b) => b.kind === 'category' && spentOf(b.key) === 0).map((b) => ({ category: b.key, budget: b.amount_cents / 100, spent: 0 })),
      ...(totalBudget ? { overallBudget: totalBudget.amount_cents / 100, overallLeft: (totalBudget.amount_cents - total) / 100 } : {}),
      previousMonthTotal: prev / 100, note: 'Adds up only what has been recorded. It cannot know about spending nobody entered.',
    };
  }
  tripSpend(tripId: string): Record<string, unknown> {
    const tv = this.d.travel?.();
    const trip = tv?.getTrip(tripId) ?? null;
    if (trip) recordHandshake(this.d.db, this.d.clock, 'finance.trips', 'Read a trip to match its spending with its budget.');
    const rows = this.q<{ category: Category; total: number }>('SELECT category, SUM(amount_cents) AS total FROM expenses WHERE trip_id = ? GROUP BY category ORDER BY total DESC', tripId);
    const total = rows.reduce((a, r) => a + r.total, 0);
    const b = this.one<BudgetRow>("SELECT * FROM budgets WHERE kind = 'trip' AND key = ? AND period = 'total'", tripId);
    return { trip: trip ? { tripId, name: trip.name, dates: trip.start_date ? `${trip.start_date} to ${trip.end_date}` : null } : { tripId }, spent: total / 100, byCategory: rows.map((r) => ({ category: r.category, spent: r.total / 100 })), ...(b ? { budget: b.amount_cents / 100, left: (b.amount_cents - total) / 100 } : { budget: null }) };
  }

  // ---------- budgets ----------
  checkBudget(i: Record<string, unknown>): { kind: BudgetRow['kind']; key: string; period: BudgetRow['period']; amountCents: number } {
    const kind = i.kind as BudgetRow['kind'];
    if (!['category', 'trip', 'total'].includes(kind)) throw new Error('kind must be category, trip or total.');
    let key = '';
    if (kind === 'category') { key = String(i.key ?? ''); if (!CATEGORIES.includes(key as never)) throw new Error(`For a category budget, key must be one of: ${CATEGORIES.join(', ')}.`); }
    if (kind === 'trip') { key = String(i.key ?? ''); const tv = this.d.travel?.(); if (!key || !tv) throw new Error('For a trip budget, key is the trip.'); tv.getTrip(key); }
    const amount = toCents(i.amount, 'The budget', true)!;
    return { kind, key, period: kind === 'trip' ? 'total' : 'month', amountCents: amount };
  }
  getBudget(id: string): BudgetRow { const r = this.one<BudgetRow>('SELECT * FROM budgets WHERE id = ?', id); if (!r) throw new Error('No such budget.'); return r; }
  listBudgets(): BudgetRow[] { return this.q<BudgetRow>('SELECT * FROM budgets ORDER BY kind, key'); }
  saveBudget(i: Record<string, unknown>): { budget: BudgetRow; before: BudgetRow | null } {
    const c = this.checkBudget(i);
    const before = this.one<BudgetRow>('SELECT * FROM budgets WHERE kind = ? AND key = ? AND period = ?', c.kind, c.key, c.period);
    const now = this.now();
    if (before) { this.store.db.prepare('UPDATE budgets SET amount_cents=?, updated_at=? WHERE id=?').run(c.amountCents, now, before.id); return { budget: this.getBudget(before.id), before }; }
    const id = this.id();
    this.store.db.prepare('INSERT INTO budgets (id, kind, key, period, amount_cents, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(id, c.kind, c.key, c.period, c.amountCents, now, now);
    return { budget: this.getBudget(id), before: null };
  }
  presentBudget(b: BudgetRow): Record<string, unknown> {
    const label = b.kind === 'total' ? 'Everything, per month' : b.kind === 'category' ? `${b.key}, per month` : `Trip ${this.d.travel?.()?.getTrip(b.key).name ?? b.key}, in total`;
    return { budgetId: b.id, kind: b.kind, key: b.key, period: b.period, amount: b.amount_cents / 100, label };
  }

  // ---------- commitments ----------
  checkCommitment(i: Record<string, unknown>, existing?: CommitmentRow): { name: string; amountCents: number; cycle: Cycle; nextDue: string | null; endsOn: string | null; notes: string | null; status: 'active' | 'ended' } {
    const name = i.name !== undefined ? text(i.name, 80, 'The name', true)! : existing ? this.dec(existing.name_enc)! : null;
    if (!name) throw new Error('Give the commitment a name, for example "Car loan".');
    const cycle = (i.cycle ?? existing?.cycle) as Cycle | undefined;
    if (!cycle || !CYCLES.includes(cycle)) throw new Error(`cycle must be one of: ${CYCLES.join(', ')}.`);
    const amountCents = i.amount !== undefined ? toCents(i.amount, 'The amount', true)! : existing?.amount_cents;
    if (amountCents === undefined || amountCents === null) throw new Error('The amount is required.');
    const status = (i.status ?? existing?.status ?? 'active') as 'active' | 'ended';
    if (!['active', 'ended'].includes(status)) throw new Error('status must be active or ended.');
    const endsOn = i.endsOn !== undefined ? dateOrNull(i.endsOn, 'endsOn') : existing?.ends_on ?? null;
    return { name, amountCents, cycle, nextDue: i.nextDue !== undefined ? dateOrNull(i.nextDue, 'nextDue') : existing?.next_due ?? null, endsOn, notes: i.notes !== undefined ? text(i.notes, 300, 'The notes') : existing ? this.dec(existing.notes_enc) : null, status };
  }
  getCommitment(id: string): CommitmentRow { const r = this.one<CommitmentRow>('SELECT * FROM commitments WHERE id = ?', id); if (!r) throw new Error('No such commitment.'); return r; }
  listCommitments(): CommitmentRow[] { return this.q<CommitmentRow>('SELECT * FROM commitments ORDER BY status, name_enc'); }
  saveCommitment(i: Record<string, unknown>, by: string, existingId?: string): { commitment: CommitmentRow; before: CommitmentRow | null } {
    const before = existingId ? this.getCommitment(existingId) : null;
    const c = this.checkCommitment(i, before ?? undefined);
    const now = this.now();
    if (before) {
      this.store.db.prepare('UPDATE commitments SET name_enc=?, amount_cents=?, cycle=?, next_due=?, ends_on=?, notes_enc=?, status=?, updated_at=? WHERE id=?').run(this.enc(c.name), c.amountCents, c.cycle, c.nextDue, c.endsOn, this.enc(c.notes), c.status, now, before.id);
      return { commitment: this.getCommitment(before.id), before };
    }
    const id = this.id();
    this.store.db.prepare('INSERT INTO commitments (id, name_enc, amount_cents, cycle, next_due, ends_on, notes_enc, status, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(id, this.enc(c.name), c.amountCents, c.cycle, c.nextDue, c.endsOn, this.enc(c.notes), c.status, by, now, now);
    return { commitment: this.getCommitment(id), before: null };
  }
  presentCommitment(c: CommitmentRow): Record<string, unknown> { return { commitmentId: c.id, name: this.dec(c.name_enc), amount: c.amount_cents / 100, cycle: c.cycle, nextDue: c.next_due, endsOn: c.ends_on, status: c.status, notes: this.dec(c.notes_enc) }; }

  // ---------- what is coming, from everywhere ----------
  /**
   * Known outflows in the next `days`: bills (each occurrence in the window), commitments, renewals from Personal Admin that have an amount (but not ones a bill
   * already covers), and planned purchases from Purchases. Only things that have a date and an amount are added up; the rest are listed without one.
   */
  upcoming(days = 30): { from: string; to: string; items: { date: string; what: string; amount: number | null; source: 'bill' | 'commitment' | 'paperwork' | 'planned purchase'; autopay?: boolean }[]; knownTotal: number; unpriced: number; note: string } {
    const from = this.today(), to = addDays(from, days);
    const items: { date: string; what: string; amount: number | null; source: 'bill' | 'commitment' | 'paperwork' | 'planned purchase'; autopay?: boolean }[] = [];
    const occurrences = (cycle: Cycle, start: string | null, end: string | null): string[] => {
      const out: string[] = []; let d = start; let guard = 0;
      while (d && d <= to && guard++ < 60) { if (d >= from && (!end || d <= end)) out.push(d); d = nextCycle(cycle, d); }
      return out;
    };
    const covered = new Set<string>();
    for (const b of this.listBills()) {
      if (b.status !== 'active') continue;
      if (b.admin_record_id) covered.add(b.admin_record_id);
      // an overdue bill is still owed: show it on today's date, then its later occurrences
      let first = b.next_due;
      const dates: string[] = [];
      if (first && first < from) { dates.push(from); while (first && first < from) first = nextCycle(b.cycle, first); }
      dates.push(...occurrences(b.cycle, first, null));
      for (const d of dates) items.push({ date: d, what: this.dec(b.name_enc)!, amount: dollars(b.amount_cents), source: 'bill', autopay: Boolean(b.autopay) });
    }
    for (const c of this.listCommitments()) {
      if (c.status !== 'active') continue;
      for (const d of occurrences(c.cycle, c.next_due, c.ends_on)) items.push({ date: d, what: this.dec(c.name_enc)!, amount: c.amount_cents / 100, source: 'commitment' });
    }
    const ad = this.d.admin?.();
    if (ad) {
      let used = false;
      for (const r of ad.renewals(days).items as { recordId: string; title: string; expiresOn: string | null; amount: number | null }[]) {
        if (covered.has(r.recordId) || !r.expiresOn || r.expiresOn < from) continue;
        used = true;
        items.push({ date: r.expiresOn, what: r.title, amount: r.amount, source: 'paperwork' });
      }
      if (used) recordHandshake(this.d.db, this.d.clock, 'finance.admin', 'Read the renewals and subscription amounts kept in Personal Admin.');
    }
    const pu = this.d.purchases?.();
    if (pu) {
      let used = false;
      for (const p of pu.plannedSpend()) { if (p.targetDate && p.targetDate >= from && p.targetDate <= to) { used = true; items.push({ date: p.targetDate, what: p.title, amount: p.amount ?? p.budget, source: 'planned purchase' }); } }
      if (used) recordHandshake(this.d.db, this.d.clock, 'finance.purchases', 'Read the planned purchases and their budgets from Purchases.');
    }
    items.sort((a, b) => a.date.localeCompare(b.date) || a.what.localeCompare(b.what));
    return { from, to, items, knownTotal: Math.round(items.reduce((a, i) => a + (i.amount ?? 0), 0) * 100) / 100, unpriced: items.filter((i) => i.amount === null).length, note: 'Only things with a date are listed, and only those with an amount are added up. Autopay items are still counted: they leave your account all the same.' };
  }
  /** Purchases from the last 60 days that have not been logged as an expense yet (the handshake with Purchases). The owner presses a button to log one. */
  unloggedPurchases(): { purchaseId: string; name: string; price: number | null; boughtOn: string }[] {
    const pu = this.d.purchases?.();
    if (!pu) return [];
    const logged = new Set(this.q<{ purchase_id: string }>('SELECT purchase_id FROM expenses WHERE purchase_id IS NOT NULL').map((r) => r.purchase_id));
    return pu.boughtSince(addDays(this.today(), -60)).filter((p) => !logged.has(p.purchaseId));
  }
  overview(): Record<string, unknown> {
    const t = this.today();
    const bills = this.listBills();
    return {
      today: t, thisMonth: this.spending(), upcoming14: (() => { const u = this.upcoming(14); return { total: u.knownTotal, items: u.items.slice(0, 12), unpriced: u.unpriced }; })(),
      bills: { overdue: bills.filter((b) => this.billState(b) === 'overdue').map((b) => this.presentBill(b)), soon: bills.filter((b) => this.billState(b) === 'soon').map((b) => this.presentBill(b)), active: bills.filter((b) => b.status === 'active').length },
      commitments: this.listCommitments().filter((c) => c.status === 'active').length, unloggedPurchases: this.unloggedPurchases().length, tasksWaiting: this.tasksNeeded().length,
    };
  }
  /** A line for the assistant's prompt: counts only, never an amount. */
  summaryLine(): string {
    const bills = this.listBills();
    return `${bills.filter((b) => b.status === 'active').length} active bills (${bills.filter((b) => this.billState(b) === 'overdue').length} overdue, ${bills.filter((b) => this.billState(b) === 'soon').length} due soon), ${this.listCommitments().filter((c) => c.status === 'active').length} commitments, ${this.listBudgets().length} budgets, ${(this.one<{ n: number }>('SELECT COUNT(*) AS n FROM expenses'))?.n ?? 0} expenses recorded.`;
  }
  hasData(): boolean { return Boolean(this.one('SELECT 1 FROM bills LIMIT 1') || this.one('SELECT 1 FROM expenses LIMIT 1') || this.one('SELECT 1 FROM budgets LIMIT 1') || this.one('SELECT 1 FROM commitments LIMIT 1')); }

  // ---------- backup, export ----------
  backupTo(backupDir: string, key: Buffer): string { return snapshotDb(this.store.db, backupDir, key, 'finance', this.d.clock); }
  /** Readable copies for "export my data" (an export is for you, so it is not encrypted). Names and notes are decrypted. */
  exportTo(dir: string): { files: number } {
    if (!this.hasData()) return { files: 0 };
    const out = path.join(dir, 'money');
    fs.mkdirSync(out, { recursive: true, mode: 0o700 });
    const write = (name: string, rows: unknown): void => { fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(rows, null, 2), { mode: 0o600 }); };
    write('bills', this.listBills({ includeClosed: true }).map((b) => this.presentBill(b)));
    write('payments', this.q<PaymentRow>('SELECT * FROM payments ORDER BY paid_on').map((p) => ({ billId: p.bill_id, paidOn: p.paid_on, amount: dollars(p.amount_cents), source: p.source, note: this.dec(p.note_enc) })));
    write('expenses', this.q<ExpenseRow>('SELECT * FROM expenses ORDER BY spent_on').map((x) => this.presentExpense(x)));
    write('budgets', this.listBudgets().map((b) => this.presentBudget(b)));
    write('commitments', this.listCommitments().map((c) => this.presentCommitment(c)));
    return { files: 5 };
  }
}
