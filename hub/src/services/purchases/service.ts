import crypto from 'node:crypto';
import type { Clock } from '../../core/clock.ts';
import type { ContextService } from '../../core/context/service.ts';
import type { Db } from '../../core/db/index.ts';
import { recordHandshake } from '../../core/handshake.ts';
import { addDays, localDate } from '../../core/time.ts';
import { stash, unstash } from '../../core/undo-stash.ts';
import type { AdminService } from '../admin/service.ts';
import type { HomeService } from '../home/service.ts';
import { addMonths } from '../home/service.ts';
import { LinkedTasks } from '../linked-tasks.ts';
import type { TaskService } from '../tasks/service.ts';

export const CATEGORIES = ['electronics', 'photography', 'home_tech', 'audio', 'appliance', 'travel', 'vehicle', 'other'] as const;
export type Category = (typeof CATEGORIES)[number];
export const PROJECT_STATUSES = ['researching', 'decided', 'bought', 'dropped', 'someday'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export const CANDIDATE_STATUSES = ['considering', 'preferred', 'rejected', 'chosen'] as const;
export type CandidateStatus = (typeof CANDIDATE_STATUSES)[number];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A price you noted this long ago is flagged as possibly out of date. */
export const STALE_PRICE_DAYS = 30;

export interface ProjectRow { id: string; title: string; category: Category; status: ProjectStatus; budget_cents: number | null; target_date: string | null; notes: string | null; chosen_candidate_id: string | null; decision_reason: string | null; decided_on: string | null; created_by: string; created_at: string; updated_at: string }
export interface CandidateRow { id: string; project_id: string; name: string; brand: string | null; model: string | null; price_cents: number | null; price_seen_on: string | null; dealer: string | null; url: string | null; specs: string; pros: string; cons: string; reviews: string | null; status: CandidateStatus; reject_reason: string | null; notes: string | null; created_by: string; created_at: string; updated_at: string }
export interface PriceRow { id: string; candidate_id: string; price_cents: number; dealer: string | null; seen_on: string; source: string }
export interface PurchaseRow { id: string; project_id: string | null; candidate_id: string | null; name: string; brand: string | null; model: string | null; price_cents: number | null; dealer: string | null; bought_on: string; warranty_months: number | null; return_by: string | null; home_item_id: string | null; admin_record_id: string | null; return_task_ref: string | null; source: string; source_ref: string | null; notes: string | null; created_by: string; created_at: string; updated_at: string }
export type PurchaseTable = 'purchase_projects' | 'purchase_candidates' | 'purchase_prices' | 'purchases';
const TABLES: PurchaseTable[] = ['purchase_projects', 'purchase_candidates', 'purchase_prices', 'purchases'];

interface Deps {
  db: Db;
  clock: Clock;
  context: ContextService;
  tasks: TaskService;
  defaultTz: string;
  home?: () => HomeService | null;
  admin?: () => AdminService | null;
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
/** Dollars (as typed) to cents. */
export function cents(v: unknown, what: string): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw new Error(`${what} must be an amount in dollars from 0 to 10,000,000.`);
  return Math.round(n * 100);
}
const dollars = (c: number | null): number | null => (c === null ? null : c / 100);
const list = (v: unknown, what: string, max = 10, len = 140): string[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > max || v.some((x) => typeof x !== 'string' || !x.trim() || x.length > len)) throw new Error(`${what} must be a list of up to ${max} short items.`);
  return v.map((x: string) => x.trim());
};
const specsOf = (v: unknown): Record<string, string> => {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new Error('specs must be a set of short facts, like {"sensor": "45 MP"}.');
  const e = Object.entries(v as Record<string, unknown>);
  if (e.length > 25 || e.some(([k, x]) => !k.trim() || k.length > 40 || (typeof x !== 'string' && typeof x !== 'number') || String(x).length > 100)) throw new Error('specs can hold up to 25 short facts.');
  return Object.fromEntries(e.map(([k, x]) => [k.trim(), String(x).trim()]));
};

/** What you are deciding to buy, what you considered and why, and what you bought. Records and comparisons only: nothing is bought, ordered or paid. */
export class PurchasesService {
  readonly d: Deps;
  readonly linked: LinkedTasks;
  constructor(deps: Deps) {
    this.d = deps;
    this.linked = new LinkedTasks(deps.tasks, deps.clock, () => this.homeTz());
  }
  private now(): string { return this.d.clock.now().toISOString(); }
  homeTz(): string { return this.d.context.value<string>('profile', 'home_timezone') ?? this.d.defaultTz; }
  today(): string { return localDate(this.now(), this.homeTz()); }
  private id(): string { return crypto.randomUUID(); }
  keep(payload: unknown): string { return stash(this.d.db, this.d.clock, payload); }
  kept<T>(id: string): T { return unstash<T>(this.d.db, id); }
  row<T>(table: PurchaseTable, id: string): T | null { return (this.d.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as T | undefined) ?? null; }
  deleteRows(table: PurchaseTable, ids: string[]): void {
    if (!TABLES.includes(table)) throw new Error('Unknown table.');
    for (const id of ids) this.d.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
  }
  restoreRows(table: PurchaseTable, rows: Record<string, unknown>[]): void {
    if (!TABLES.includes(table)) throw new Error('Unknown table.');
    for (const r of rows) { const cols = Object.keys(r); this.d.db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')}) ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ')}`).run(...(cols.map((c) => r[c]) as never[])); }
  }

  /** Reverse a change, including what a purchase made in Home, Personal Admin and Reminders. */
  async applyUndo(plan: { remove?: { table: PurchaseTable; ids: string[] }[]; restore?: { table: PurchaseTable; rows: Record<string, unknown>[] }[]; home?: Parameters<HomeService['applyUndo']>[0]; admin?: Parameters<AdminService['applyUndo']>[0]; tasks?: string[] }): Promise<void> {
    for (const t of plan.tasks ?? []) await this.linked.remove(t);
    if (plan.home) await this.d.home?.()?.applyUndo(plan.home);
    if (plan.admin) await this.d.admin?.()?.applyUndo(plan.admin);
    for (const r of plan.remove ?? []) this.deleteRows(r.table, r.ids);
    for (const r of plan.restore ?? []) this.restoreRows(r.table, r.rows);
  }

  // ---------- projects ----------
  checkProject(i: Record<string, unknown>, existing?: ProjectRow): { title: string; category: Category; status: ProjectStatus; budgetCents: number | null; targetDate: string | null; notes: string | null } {
    const title = i.title !== undefined ? text(i.title, 120, 'The title', true)! : existing?.title;
    if (!title) throw new Error('Name what you are looking for, for example "Telephoto lens".');
    const category = (i.category ?? existing?.category ?? 'other') as Category;
    if (!CATEGORIES.includes(category)) throw new Error(`category must be one of: ${CATEGORIES.join(', ')}.`);
    const status = (i.status ?? existing?.status ?? 'researching') as ProjectStatus;
    if (!PROJECT_STATUSES.includes(status)) throw new Error(`status must be one of: ${PROJECT_STATUSES.join(', ')}.`);
    if (existing && i.status !== undefined && i.status !== existing.status && (i.status === 'decided' || i.status === 'bought')) throw new Error('Use the decide and bought actions to move a search to decided or bought.');
    if (!existing && (status === 'decided' || status === 'bought')) throw new Error('A new search starts as researching (or someday).');
    return {
      title, category, status, budgetCents: i.budget !== undefined ? cents(i.budget, 'The budget') : existing?.budget_cents ?? null,
      targetDate: i.targetDate !== undefined ? dateOrNull(i.targetDate, 'targetDate') : existing?.target_date ?? null, notes: i.notes !== undefined ? text(i.notes, 600, 'The notes') : existing?.notes ?? null,
    };
  }
  getProject(id: string): ProjectRow { const r = this.row<ProjectRow>('purchase_projects', id); if (!r) throw new Error('No such search.'); return r; }
  listProjects(f: { status?: ProjectStatus; includeClosed?: boolean } = {}): ProjectRow[] {
    const where = f.status ? 'WHERE status = ?' : f.includeClosed ? '' : "WHERE status IN ('researching','decided','someday')";
    return this.d.db.prepare(`SELECT * FROM purchase_projects ${where} ORDER BY (target_date IS NULL), target_date, created_at`).all(...(f.status ? [f.status] : [])) as unknown as ProjectRow[];
  }
  saveProject(i: Record<string, unknown>, by: string, existingId?: string): { project: ProjectRow; before: ProjectRow | null } {
    const before = existingId ? this.getProject(existingId) : null;
    const c = this.checkProject(i, before ?? undefined);
    const now = this.now();
    if (before) {
      this.d.db.prepare('UPDATE purchase_projects SET title=?, category=?, status=?, budget_cents=?, target_date=?, notes=?, updated_at=? WHERE id=?').run(c.title, c.category, c.status, c.budgetCents, c.targetDate, c.notes, now, before.id);
      return { project: this.getProject(before.id), before };
    }
    const id = this.id();
    this.d.db.prepare('INSERT INTO purchase_projects (id, title, category, status, budget_cents, target_date, notes, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(id, c.title, c.category, c.status, c.budgetCents, c.targetDate, c.notes, by, now, now);
    return { project: this.getProject(id), before: null };
  }
  /** A search with everything under it, for deleting with a way back. */
  projectBundle(id: string): { project: ProjectRow; candidates: CandidateRow[]; prices: PriceRow[] } {
    const candidates = this.candidatesOf(id);
    const prices = candidates.flatMap((c) => this.d.db.prepare('SELECT * FROM purchase_prices WHERE candidate_id = ?').all(c.id) as unknown as PriceRow[]);
    return { project: this.getProject(id), candidates, prices };
  }
  deleteProject(id: string): void { this.d.db.prepare('DELETE FROM purchase_projects WHERE id = ?').run(id); }
  restoreBundle(b: { project: ProjectRow; candidates: CandidateRow[]; prices: PriceRow[] }): void {
    this.restoreRows('purchase_projects', [b.project as never]);
    this.restoreRows('purchase_candidates', b.candidates as never);
    this.restoreRows('purchase_prices', b.prices as never);
  }

  // ---------- candidates ----------
  candidatesOf(projectId: string): CandidateRow[] {
    return this.d.db.prepare("SELECT * FROM purchase_candidates WHERE project_id = ? ORDER BY CASE status WHEN 'chosen' THEN 0 WHEN 'preferred' THEN 1 WHEN 'considering' THEN 2 ELSE 3 END, COALESCE(price_cents, 999999999), name").all(projectId) as unknown as CandidateRow[];
  }
  getCandidate(id: string): CandidateRow { const r = this.row<CandidateRow>('purchase_candidates', id); if (!r) throw new Error('No such product.'); return r; }
  checkCandidate(i: Record<string, unknown>, existing?: CandidateRow): { name: string; brand: string | null; model: string | null; priceCents: number | null; priceSeenOn: string | null; dealer: string | null; url: string | null; specs: Record<string, string>; pros: string[]; cons: string[]; reviews: string | null; status: CandidateStatus; rejectReason: string | null; notes: string | null } {
    const name = i.name !== undefined ? text(i.name, 120, 'The name', true)! : existing?.name;
    if (!name) throw new Error('Give the product a name, for example "Sony A7 IV".');
    const status = (i.status ?? existing?.status ?? 'considering') as CandidateStatus;
    if (!CANDIDATE_STATUSES.includes(status)) throw new Error(`status must be one of: ${CANDIDATE_STATUSES.join(', ')}.`);
    if (status === 'chosen' && existing?.status !== 'chosen') throw new Error('Use the decide action to choose a product, so the reason is kept.');
    const rejectReason = i.rejectReason !== undefined ? text(i.rejectReason, 300, 'The reason') : existing?.reject_reason ?? null;
    if (status === 'rejected' && !rejectReason) throw new Error('Say why you are rejecting it (rejectReason), so you do not have to work it out again.');
    const priceCents = i.price !== undefined ? cents(i.price, 'The price') : existing?.price_cents ?? null;
    const priceSeenOn = i.priceSeenOn !== undefined ? dateOrNull(i.priceSeenOn, 'priceSeenOn') : i.price !== undefined ? this.today() : existing?.price_seen_on ?? null;
    if (priceSeenOn && priceSeenOn > this.today()) throw new Error('The price cannot have been seen in the future.');
    const url = i.url !== undefined ? text(i.url, 300, 'The link') : existing?.url ?? null;
    if (url && !/^https?:\/\/[^\s]+$/i.test(url)) throw new Error('The link must start with http:// or https://. It is only kept for you; the Hub never opens it.');
    return {
      name, brand: i.brand !== undefined ? text(i.brand, 60, 'The brand') : existing?.brand ?? null, model: i.model !== undefined ? text(i.model, 80, 'The model') : existing?.model ?? null,
      priceCents, priceSeenOn, dealer: i.dealer !== undefined ? text(i.dealer, 80, 'The dealer') : existing?.dealer ?? null, url,
      specs: i.specs !== undefined ? specsOf(i.specs) : (JSON.parse(existing?.specs ?? '{}') as Record<string, string>),
      pros: i.pros !== undefined ? list(i.pros, 'pros') : (JSON.parse(existing?.pros ?? '[]') as string[]), cons: i.cons !== undefined ? list(i.cons, 'cons') : (JSON.parse(existing?.cons ?? '[]') as string[]),
      reviews: i.reviews !== undefined ? text(i.reviews, 600, 'The reviews note') : existing?.reviews ?? null, status, rejectReason: status === 'rejected' ? rejectReason : null, notes: i.notes !== undefined ? text(i.notes, 400, 'The notes') : existing?.notes ?? null,
    };
  }
  saveCandidate(projectId: string, i: Record<string, unknown>, by: string, existingId?: string): { candidate: CandidateRow; before: CandidateRow | null; price: PriceRow | null } {
    this.getProject(projectId);
    const before = existingId ? this.getCandidate(existingId) : null;
    if (before && before.project_id !== projectId) throw new Error('That product belongs to a different search.');
    const c = this.checkCandidate(i, before ?? undefined);
    const now = this.now();
    let id = before?.id ?? '';
    if (before) {
      this.d.db.prepare('UPDATE purchase_candidates SET name=?, brand=?, model=?, price_cents=?, price_seen_on=?, dealer=?, url=?, specs=?, pros=?, cons=?, reviews=?, status=?, reject_reason=?, notes=?, updated_at=? WHERE id=?')
        .run(c.name, c.brand, c.model, c.priceCents, c.priceSeenOn, c.dealer, c.url, JSON.stringify(c.specs), JSON.stringify(c.pros), JSON.stringify(c.cons), c.reviews, c.status, c.rejectReason, c.notes, now, before.id);
    } else {
      id = this.id();
      this.d.db.prepare('INSERT INTO purchase_candidates (id, project_id, name, brand, model, price_cents, price_seen_on, dealer, url, specs, pros, cons, reviews, status, reject_reason, notes, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, projectId, c.name, c.brand, c.model, c.priceCents, c.priceSeenOn, c.dealer, c.url, JSON.stringify(c.specs), JSON.stringify(c.pros), JSON.stringify(c.cons), c.reviews, c.status, c.rejectReason, c.notes, by, now, now);
    }
    // a new or changed price is also kept in the price history
    let price: PriceRow | null = null;
    if (c.priceCents !== null && (!before || before.price_cents !== c.priceCents)) price = this.addPrice(id, c.priceCents, c.dealer, c.priceSeenOn ?? this.today(), by === 'owner' ? 'owner' : 'assistant');
    return { candidate: this.getCandidate(id), before, price };
  }
  addPrice(candidateId: string, priceCents: number, dealer: string | null, seenOn: string, source: string): PriceRow {
    const id = this.id();
    this.d.db.prepare('INSERT INTO purchase_prices (id, candidate_id, price_cents, dealer, seen_on, source) VALUES (?,?,?,?,?,?)').run(id, candidateId, priceCents, dealer, seenOn, source);
    return this.row<PriceRow>('purchase_prices', id)!;
  }
  priceHistory(candidateId: string): PriceRow[] { return this.d.db.prepare('SELECT * FROM purchase_prices WHERE candidate_id = ? ORDER BY seen_on, rowid').all(candidateId) as unknown as PriceRow[]; }
  /** Note a price seen today (or on a day) without changing anything else about the product. */
  notePrice(candidateId: string, price: unknown, dealer: unknown, seenOn: unknown): { candidate: CandidateRow; before: CandidateRow; priceRow: PriceRow } {
    const before = this.getCandidate(candidateId);
    const pc = cents(price, 'The price');
    if (pc === null) throw new Error('Give the price you saw, in dollars.');
    const on = dateOrNull(seenOn, 'seenOn') ?? this.today();
    if (on > this.today()) throw new Error('The price cannot have been seen in the future.');
    const dl = dealer !== undefined && dealer !== null ? text(dealer, 80, 'The dealer') : before.dealer;
    const row = this.addPrice(candidateId, pc, dl, on, 'owner');
    // the product's "current" price is the most recent one seen
    if (!before.price_seen_on || on >= before.price_seen_on) this.d.db.prepare('UPDATE purchase_candidates SET price_cents=?, price_seen_on=?, dealer=?, updated_at=? WHERE id=?').run(pc, on, dl, this.now(), candidateId);
    return { candidate: this.getCandidate(candidateId), before, priceRow: row };
  }

  /** Choose one product and keep why. */
  decide(projectId: string, candidateId: string, reason: string, by: string): { project: ProjectRow; beforeProject: ProjectRow; candidates: CandidateRow[] } {
    const project = this.getProject(projectId);
    const cand = this.getCandidate(candidateId);
    if (cand.project_id !== projectId) throw new Error('That product is not part of this search.');
    if (cand.status === 'rejected') throw new Error('That product was rejected. Change its status first if you have changed your mind.');
    const why = text(reason, 400, 'The reason', true)!;
    if (['bought', 'dropped'].includes(project.status)) throw new Error(`This search is ${project.status}.`);
    const candidates = this.candidatesOf(projectId);
    const now = this.now();
    for (const c of candidates) if (c.status === 'chosen' && c.id !== candidateId) this.d.db.prepare("UPDATE purchase_candidates SET status='considering', updated_at=? WHERE id=?").run(now, c.id);
    this.d.db.prepare("UPDATE purchase_candidates SET status='chosen', updated_at=? WHERE id=?").run(now, candidateId);
    this.d.db.prepare("UPDATE purchase_projects SET status='decided', chosen_candidate_id=?, decision_reason=?, decided_on=?, updated_at=? WHERE id=?").run(candidateId, why, this.today(), now, projectId);
    void by;
    return { project: this.getProject(projectId), beforeProject: project, candidates };
  }

  // ---------- presenting ----------
  presentCandidate(c: CandidateRow, project?: ProjectRow): Record<string, unknown> {
    const stale = c.price_seen_on ? Math.round((Date.parse(this.today()) - Date.parse(c.price_seen_on)) / 86400_000) : null;
    const budget = project?.budget_cents ?? null;
    return {
      candidateId: c.id, name: c.name, brand: c.brand, model: c.model, status: c.status, price: dollars(c.price_cents), priceSeenOn: c.price_seen_on, priceAgeDays: stale,
      priceMayBeOutOfDate: stale !== null && stale > STALE_PRICE_DAYS, dealer: c.dealer, link: c.url, specs: JSON.parse(c.specs), pros: JSON.parse(c.pros), cons: JSON.parse(c.cons), reviews: c.reviews,
      rejectedBecause: c.reject_reason, notes: c.notes, ...(budget !== null && c.price_cents !== null ? { vsBudget: c.price_cents <= budget ? `$${((budget - c.price_cents) / 100).toFixed(2)} under budget` : `$${((c.price_cents - budget) / 100).toFixed(2)} over budget` } : {}),
    };
  }
  presentProject(p: ProjectRow, full = false): Record<string, unknown> {
    const cands = this.candidatesOf(p.id);
    const live = cands.filter((c) => c.status !== 'rejected');
    const pref = cands.find((c) => c.status === 'chosen') ?? cands.find((c) => c.status === 'preferred') ?? null;
    const days = p.target_date ? Math.round((Date.parse(p.target_date) - Date.parse(this.today())) / 86400_000) : null;
    const out: Record<string, unknown> = {
      projectId: p.id, title: p.title, category: p.category, status: p.status, budget: dollars(p.budget_cents), targetDate: p.target_date, daysToTarget: days, notes: p.notes,
      considering: live.length, rejected: cands.length - live.length, favourite: pref ? { candidateId: pref.id, name: pref.name, price: dollars(pref.price_cents), status: pref.status } : null,
      decision: p.status === 'decided' || p.status === 'bought' ? { candidateId: p.chosen_candidate_id, reason: p.decision_reason, on: p.decided_on } : null,
    };
    if (full) {
      out.candidates = cands.map((c) => this.presentCandidate(c, p));
      out.comparison = this.compare(p.id);
      out.rejectedWithReasons = cands.filter((c) => c.status === 'rejected').map((c) => ({ name: c.name, because: c.reject_reason }));
    }
    return out;
  }
  /** The products side by side: every spec any of them has, and how each stands on price against the budget. */
  compare(projectId: string): { products: string[]; rows: { fact: string; values: (string | null)[] }[]; cheapest: string | null; note: string } {
    const p = this.getProject(projectId);
    const cands = this.candidatesOf(projectId).filter((c) => c.status !== 'rejected');
    const specs = cands.map((c) => JSON.parse(c.specs) as Record<string, string>);
    const keys = [...new Set(specs.flatMap((s) => Object.keys(s)))];
    const priced = cands.filter((c) => c.price_cents !== null);
    const cheapest = priced.length ? priced.reduce((a, b) => (b.price_cents! < a.price_cents! ? b : a)) : null;
    const rows = [
      { fact: 'Price', values: cands.map((c) => (c.price_cents !== null ? `$${(c.price_cents / 100).toFixed(2)}${c.price_seen_on ? ` (seen ${c.price_seen_on})` : ''}` : null)) },
      ...(p.budget_cents !== null ? [{ fact: 'Against budget', values: cands.map((c) => (c.price_cents === null ? null : c.price_cents <= p.budget_cents! ? 'within' : `$${((c.price_cents - p.budget_cents!) / 100).toFixed(2)} over`)) }] : []),
      ...keys.map((k) => ({ fact: k, values: specs.map((s) => s[k] ?? null) })),
      { fact: 'Pros', values: cands.map((c) => (JSON.parse(c.pros) as string[]).join('; ') || null) },
      { fact: 'Cons', values: cands.map((c) => (JSON.parse(c.cons) as string[]).join('; ') || null) },
    ];
    return { products: cands.map((c) => c.name), rows, cheapest: cheapest?.name ?? null, note: 'Prices and specs are what you or the assistant noted; the Hub has no live prices. A blank means nobody noted it.' };
  }

  // ---------- what you bought ----------
  checkPurchase(i: Record<string, unknown>, existing?: PurchaseRow): { name: string; brand: string | null; model: string | null; priceCents: number | null; dealer: string | null; boughtOn: string; warrantyMonths: number | null; returnBy: string | null; notes: string | null } {
    const name = i.name !== undefined ? text(i.name, 120, 'The name', true)! : existing?.name;
    if (!name) throw new Error('Say what you bought.');
    const boughtOn = i.boughtOn !== undefined ? (dateOrNull(i.boughtOn, 'boughtOn') ?? this.today()) : existing?.bought_on ?? this.today();
    if (boughtOn > this.today()) throw new Error('A purchase cannot be in the future. Record it once you have bought it.');
    const wm = i.warrantyMonths !== undefined ? (i.warrantyMonths as number | null) : existing?.warranty_months ?? null;
    if (wm !== null && (!Number.isInteger(wm) || wm < 1 || wm > 600)) throw new Error('warrantyMonths must be a whole number from 1 to 600.');
    let returnBy = i.returnBy !== undefined ? dateOrNull(i.returnBy, 'returnBy') : existing?.return_by ?? null;
    if (i.returnDays !== undefined && i.returnDays !== null) {
      if (!Number.isInteger(i.returnDays) || (i.returnDays as number) < 1 || (i.returnDays as number) > 365) throw new Error('returnDays must be a whole number from 1 to 365.');
      returnBy = addDays(boughtOn, i.returnDays as number);
    }
    return {
      name, brand: i.brand !== undefined ? text(i.brand, 60, 'The brand') : existing?.brand ?? null, model: i.model !== undefined ? text(i.model, 80, 'The model') : existing?.model ?? null,
      priceCents: i.price !== undefined ? cents(i.price, 'The price') : existing?.price_cents ?? null, dealer: i.dealer !== undefined ? text(i.dealer, 80, 'The dealer') : existing?.dealer ?? null,
      boughtOn, warrantyMonths: wm, returnBy, notes: i.notes !== undefined ? text(i.notes, 400, 'The notes') : existing?.notes ?? null,
    };
  }
  getPurchase(id: string): PurchaseRow { const r = this.row<PurchaseRow>('purchases', id); if (!r) throw new Error('No such purchase.'); return r; }
  listPurchases(f: { query?: string; limit?: number } = {}): PurchaseRow[] {
    const q = f.query ? `%${f.query.toLowerCase().replace(/[%_]/g, '')}%` : null;
    return this.d.db.prepare(`SELECT * FROM purchases ${q ? "WHERE LOWER(name) LIKE ? OR LOWER(COALESCE(brand,'')) LIKE ? OR LOWER(COALESCE(model,'')) LIKE ? OR LOWER(COALESCE(dealer,'')) LIKE ?" : ''} ORDER BY bought_on DESC, created_at DESC LIMIT ?`).all(...(q ? [q, q, q, q] : []), f.limit ?? 100) as unknown as PurchaseRow[];
  }
  presentPurchase(p: PurchaseRow): Record<string, unknown> {
    const rd = p.return_by ? Math.round((Date.parse(p.return_by) - Date.parse(this.today())) / 86400_000) : null;
    const home = p.home_item_id && this.d.home?.() ? (this.d.db.prepare('SELECT name FROM home_items WHERE id = ?').get(p.home_item_id) as { name: string } | undefined)?.name ?? null : null;
    const rec = p.admin_record_id ? (this.d.db.prepare('SELECT title, expires_on FROM admin_records WHERE id = ?').get(p.admin_record_id) as { title: string; expires_on: string | null } | undefined) ?? null : null;
    return {
      purchaseId: p.id, name: p.name, brand: p.brand, model: p.model, price: dollars(p.price_cents), dealer: p.dealer, boughtOn: p.bought_on, warrantyMonths: p.warranty_months,
      returnBy: p.return_by, returnWindow: rd === null ? null : rd < 0 ? 'closed' : rd === 0 ? 'closes today' : `${rd} day${rd === 1 ? '' : 's'} left`, atHome: home ? { itemId: p.home_item_id, name: home } : null,
      warrantyRecord: rec ? { recordId: p.admin_record_id, title: rec.title, runsOutOn: rec.expires_on } : null, source: p.source, notes: p.notes,
    };
  }
  /**
   * Record a purchase and, if asked, make the connected things (the handshakes): a thing at home, its warranty in Personal Admin, and a
   * reminder for the return window. Returns everything needed to undo it in one step.
   */
  async recordPurchase(i: Record<string, unknown>, o: { by: string; projectId?: string | null; candidateId?: string | null; addToHome?: { kind?: string; room?: string | null } | boolean; warranty?: boolean; returnReminder?: boolean; sourceRef?: string | null }): Promise<{ purchase: PurchaseRow; undo: Parameters<PurchasesService['applyUndo']>[0]; made: string[] }> {
    const c = this.checkPurchase(i);
    const project = o.projectId ? this.getProject(o.projectId) : null;
    const cand = o.candidateId ? this.getCandidate(o.candidateId) : null;
    if (cand && project && cand.project_id !== project.id) throw new Error('That product is not part of this search.');
    const now = this.now();
    const id = this.id();
    const undo: Parameters<PurchasesService['applyUndo']>[0] = { remove: [{ table: 'purchases', ids: [id] }], restore: [], tasks: [] };
    const made: string[] = [];
    if (project) undo.restore!.push({ table: 'purchase_projects', rows: [project as never] });
    if (cand) undo.restore!.push({ table: 'purchase_candidates', rows: [cand as never] });
    let homeItemId: string | null = null, adminId: string | null = null, taskRef: string | null = null;
    const home = this.d.home?.() ?? null, admin = this.d.admin?.() ?? null;
    if (o.addToHome && home) {
      const spec = typeof o.addToHome === 'object' ? o.addToHome : {};
      const r = home.saveItem({ name: c.name, kind: spec.kind ?? 'appliance', ...(spec.room ? { room: spec.room } : {}), ...(c.brand ? { make: c.brand } : {}), ...(c.model ? { model: c.model } : {}), purchasedOn: c.boughtOn }, 'assistant');
      homeItemId = r.item.id;
      undo.home = { remove: [{ table: 'home_items', ids: [homeItemId] }] };
      made.push(`"${c.name}" added to the things you look after at home`);
      recordHandshake(this.d.db, this.d.clock, 'purchases.home', `A purchase became an item at home: "${c.name}".`);
    }
    if (o.warranty && c.warrantyMonths && admin) {
      const w = admin.save({ kind: 'warranty', title: `${c.name} warranty`, issuer: c.brand ?? c.dealer ?? undefined, subject: c.name, issuedOn: c.boughtOn, expiresOn: addMonths(c.boughtOn, c.warrantyMonths), ...(homeItemId ? { subjectRef: `home_item:${homeItemId}` } : {}) }, 'assistant');
      adminId = w.record.id;
      undo.admin = { remove: [adminId] };
      made.push(`a warranty record for ${c.warrantyMonths} months in Personal Admin`);
      recordHandshake(this.d.db, this.d.clock, 'purchases.admin', `A purchase got a warranty record: "${c.name}".`);
    }
    if (o.returnReminder && c.returnBy) {
      const t = await this.linked.create({ title: `Last day to return: ${c.name}`, dueDate: c.returnBy, hard: false, area: 'purchases', originRef: `purchase:${id}`, key: `purchase:${id}:return` });
      taskRef = t.id;
      undo.tasks!.push(t.id);
      made.push(`a reminder for the last day to return it (${c.returnBy})`);
      recordHandshake(this.d.db, this.d.clock, 'purchases.return', `A purchase got a return-window reminder: "${c.name}".`);
    }
    this.d.db.prepare('INSERT INTO purchases (id, project_id, candidate_id, name, brand, model, price_cents, dealer, bought_on, warranty_months, return_by, home_item_id, admin_record_id, return_task_ref, source, source_ref, notes, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, project?.id ?? null, cand?.id ?? null, c.name, c.brand, c.model, c.priceCents, c.dealer, c.boughtOn, c.warrantyMonths, c.returnBy, homeItemId, adminId, taskRef, o.sourceRef ? 'email' : o.by === 'owner' ? 'owner' : 'assistant', o.sourceRef ?? null, c.notes, o.by, now, now);
    if (project) {
      this.d.db.prepare("UPDATE purchase_projects SET status='bought', chosen_candidate_id=COALESCE(?, chosen_candidate_id), decided_on=COALESCE(decided_on, ?), updated_at=? WHERE id=?").run(cand?.id ?? null, c.boughtOn, now, project.id);
      if (cand) this.d.db.prepare("UPDATE purchase_candidates SET status='chosen', updated_at=? WHERE id=?").run(now, cand.id);
    }
    return { purchase: this.getPurchase(id), undo, made };
  }

  // ---------- views for other agents (the handshakes) and the sweep ----------
  /** What you plan to spend, for Finance: searches still open with a budget or a favourite's price, and when. Titles, dates and amounts only. */
  plannedSpend(): { projectId: string; title: string; amount: number | null; budget: number | null; targetDate: string | null; status: string }[] {
    return this.listProjects().filter((p) => p.status !== 'someday').map((p) => {
      const cands = this.candidatesOf(p.id);
      const fav = cands.find((c) => c.status === 'chosen') ?? cands.find((c) => c.status === 'preferred');
      return { projectId: p.id, title: p.title, amount: fav?.price_cents != null ? fav.price_cents / 100 : null, budget: dollars(p.budget_cents), targetDate: p.target_date, status: p.status };
    }).filter((x) => x.amount !== null || x.budget !== null);
  }
  /** Things you bought, for Finance to offer logging as an expense. */
  boughtSince(sinceDate: string): { purchaseId: string; name: string; price: number | null; boughtOn: string }[] {
    return (this.d.db.prepare('SELECT id, name, price_cents, bought_on FROM purchases WHERE bought_on >= ? AND price_cents IS NOT NULL ORDER BY bought_on DESC').all(sinceDate) as unknown as { id: string; name: string; price_cents: number | null; bought_on: string }[]).map((r) => ({ purchaseId: r.id, name: r.name, price: dollars(r.price_cents), boughtOn: r.bought_on }));
  }
  overview(): Record<string, unknown> {
    const projects = this.listProjects();
    const t = this.today();
    return {
      today: t, searches: projects.map((p) => this.presentProject(p)),
      returnWindows: this.listPurchases({ limit: 200 }).filter((p) => p.return_by && p.return_by >= t && p.return_by <= addDays(t, 30)).map((p) => this.presentPurchase(p)),
      recentPurchases: this.listPurchases({ limit: 5 }).map((p) => this.presentPurchase(p)),
      counts: { open: projects.filter((p) => p.status === 'researching').length, decided: projects.filter((p) => p.status === 'decided').length, bought: (this.d.db.prepare('SELECT COUNT(*) AS n FROM purchases').get() as { n: number }).n },
    };
  }
  summaryLine(): string {
    const o = this.overview() as { counts: { open: number; decided: number; bought: number }; returnWindows: unknown[] };
    return `${o.counts.open} searches under way, ${o.counts.decided} decided and not yet bought, ${o.counts.bought} purchases on record, ${o.returnWindows.length} return windows still open.`;
  }
}
