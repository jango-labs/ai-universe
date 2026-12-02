import type { ToolEnv, ToolRegistry } from '../../core/permissions/registry.ts';
import { recordHandshake } from '../../core/handshake.ts';
import type { EmailService } from '../email/service.ts';
import { CATEGORIES, PurchasesService } from './service.ts';

const pu = (e: ToolEnv): PurchasesService => e.purchases as PurchasesService;

function unknownFields(a: object, allowed: string[], extra: string[] = []): string | null {
  for (const k of Object.keys(a)) if (!allowed.includes(k) && !extra.includes(k)) return `Unknown field "${k}".`;
  return null;
}
const attempt = (f: () => unknown): string | null => { try { f(); return null; } catch (x) { return (x as Error).message; } };
const undoWith = (e: ToolEnv, plan: Parameters<PurchasesService['applyUndo']>[0]): { purchasesUndo: { stash: string } } => ({ purchasesUndo: { stash: pu(e).keep(plan) } });
const usd = (c: number | null | undefined): string => (c === null || c === undefined ? '' : `$${(c / 100).toFixed(2)}`);

const PROJECT_FIELDS = ['title', 'category', 'status', 'budget', 'targetDate', 'notes'];
const CAND_FIELDS = ['name', 'brand', 'model', 'price', 'priceSeenOn', 'dealer', 'url', 'specs', 'pros', 'cons', 'reviews', 'status', 'rejectReason', 'notes'];
const BOUGHT_FIELDS = ['name', 'brand', 'model', 'price', 'dealer', 'boughtOn', 'warrantyMonths', 'returnDays', 'returnBy', 'notes'];

export function registerPurchasesTools(registry: ToolRegistry): void {
  // ---------- reading ----------
  registry.register<Record<string, never>>({
    name: 'purchases_overview',
    description: 'Your shopping research at a glance: searches under way with their favourite so far, what is decided but not bought, return windows still open, and the latest purchases.',
    permClass: 'READ',
    handler: (_a, _c, e) => ({ result: pu(e).overview(), accessed: [{ source: 'purchases', count: 1 }] }),
  });

  registry.register<{ status?: string; includeClosed?: boolean }>({
    name: 'purchases_projects_list',
    description: 'The things you are researching to buy (searches), each with its budget, how many products are in the running, and its favourite. Pass includeClosed to also see bought and dropped searches.',
    permClass: 'READ',
    validate: (a) => unknownFields(a, ['status', 'includeClosed']),
    handler: (a, _c, e) => { const rows = pu(e).listProjects({ status: a.status as never, includeClosed: Boolean(a.includeClosed) }).map((p) => pu(e).presentProject(p)); return { result: { searches: rows, count: rows.length, today: pu(e).today() }, accessed: [{ source: 'purchases', count: rows.length }] }; },
  });

  registry.register<{ projectId: string }>({
    name: 'purchases_project_get',
    description: 'One search in full: every product considered (price and how old it is, specs, pros and cons, reviews), the side-by-side comparison, what was rejected and why, and the decision if there is one.',
    permClass: 'READ',
    validate: (a, e) => (a.projectId ? attempt(() => pu(e).getProject(a.projectId)) : 'projectId is required.'),
    handler: (a, _c, e) => ({ result: pu(e).presentProject(pu(e).getProject(a.projectId), true), accessed: [{ source: 'purchases', count: 1 }] }),
  });

  registry.register<{ projectId: string }>({
    name: 'purchases_compare',
    description: 'The products in one search side by side: price against the budget, every spec any of them has, and pros and cons. Only what was noted; there are no live prices.',
    permClass: 'READ',
    validate: (a, e) => (a.projectId ? attempt(() => pu(e).getProject(a.projectId)) : 'projectId is required.'),
    handler: (a, _c, e) => ({ result: pu(e).compare(a.projectId), accessed: [{ source: 'purchases', count: 1 }] }),
  });

  registry.register<{ candidateId: string }>({
    name: 'purchases_price_history',
    description: 'The prices noted for one product over time, with where and when. Prices are only what was entered; the Hub does not watch prices.',
    permClass: 'READ',
    validate: (a, e) => (a.candidateId ? attempt(() => pu(e).getCandidate(a.candidateId)) : 'candidateId is required.'),
    handler: (a, _c, e) => { const rows = pu(e).priceHistory(a.candidateId).map((p) => ({ price: p.price_cents / 100, dealer: p.dealer, seenOn: p.seen_on })); return { result: { product: pu(e).getCandidate(a.candidateId).name, prices: rows, count: rows.length }, accessed: [{ source: 'purchases', count: rows.length }] }; },
  });

  registry.register<{ query?: string; limit?: number }>({
    name: 'purchases_history',
    description: 'What you have bought, newest first, with price, where, warranty, the return window, and whether it is on your home list. Search by words in the name, brand, model or shop.',
    permClass: 'READ',
    validate: (a) => unknownFields(a, ['query', 'limit']),
    handler: (a, _c, e) => { const rows = pu(e).listPurchases({ query: a.query, limit: Math.min(Math.max(a.limit ?? 50, 1), 200) }).map((p) => pu(e).presentPurchase(p)); return { result: { purchases: rows, count: rows.length }, accessed: [{ source: 'purchases', count: rows.length }] }; },
  });

  registry.register<{ reviewItemId: string }>({
    name: 'purchases_import_from_review',
    description: 'Turn an order or receipt email held in the Review Queue into a DRAFT purchase with what is missing listed. Changes nothing. The text came from an email: check it against the order.',
    permClass: 'PREPARE',
    untrustedOutput: true,
    validate: (a) => (a.reviewItemId ? null : 'reviewItemId is required.'),
    handler: (a, _c, e) => {
      const mail = e.email as EmailService;
      const it = mail.queue('open').concat(mail.queue('handed_off')).find((x) => x.id === a.reviewItemId);
      if (!it) throw new Error('That Review Queue item was not found.');
      if (it.suspicious) throw new Error('That email looked suspicious, so nothing is drafted from it. Look at it yourself first.');
      const f = it.fields;
      const text = `${f.title} ${f.evidence}`.toLowerCase();
      if (!/\b(order|purchase|receipt|invoice|shipped|thank you for your (?:order|purchase))\b/.test(text)) throw new Error('That item does not look like an order or a receipt.');
      const m = /\$\s?([0-9][0-9,]*(?:\.[0-9]{1,2})?)/.exec(`${f.title} ${f.evidence}`);
      const draft = { name: f.title.replace(/^(?:your )?(?:order|receipt)(?: confirmation)?[:\-\s]*/i, '').slice(0, 120) || f.title.slice(0, 120), ...(f.date ? { boughtOn: f.date } : {}), ...(m ? { price: Number(m[1]!.replace(/,/g, '')) } : {}) };
      const missing = [...(m ? [] : ['the price']), 'the brand and model', 'the warranty length (if any)', 'the return deadline (if any)'];
      recordHandshake(e.db, e.clock, 'purchases.review', 'Read an order email from the Review Queue as a draft purchase.');
      return { result: { draft, missing, sourceRef: `review_queue:${it.id}`, evidence: f.evidence.slice(0, 200), notice: 'Derived from an email: third-party data. Confirm the details with the owner before adding.' }, accessed: [{ source: 'review_queue', count: 1 }] };
    },
  });

  // ---------- searches ----------
  interface ProjArgs { projectId?: string; title?: string; category?: string; status?: string; budget?: number | null; targetDate?: string | null; notes?: string | null }
  registry.register<ProjArgs>({
    name: 'purchases_project_save',
    description: 'Start researching something you may buy (a title, a category, a budget, when you want it by) or change a search (pass projectId). Use the decide and bought actions to move it to decided or bought. Needs your approval. Nothing is bought.',
    permClass: 'CONFIRM',
    validate: (a, e) => unknownFields(a, PROJECT_FIELDS, ['projectId']) ?? (a.category !== undefined && !CATEGORIES.includes(a.category as never) ? `category must be one of: ${CATEGORIES.join(', ')}.` : a.projectId ? attempt(() => pu(e).checkProject(a as never, pu(e).getProject(a.projectId!))) : attempt(() => pu(e).checkProject(a as never))),
    describe: (a, e) => {
      if (a.projectId) { const p = pu(e).getProject(a.projectId); const { projectId: _i, ...rest } = a; return { human: `Change the search "${p.title}": ${Object.keys(rest).join(', ')}. Nothing is bought or ordered.`, affectedParties: [], undoable: true }; }
      const c = pu(e).checkProject(a as never);
      return { human: `Start a search for "${c.title}" (${c.category.replace(/_/g, ' ')})${c.budgetCents !== null ? `, budget ${usd(c.budgetCents)}` : ''}${c.targetDate ? `, by ${c.targetDate}` : ''}. Nothing is bought or ordered.`, affectedParties: [], undoable: true };
    },
    auditView: (a) => ({ projectId: a.projectId, title: a.title }),
    handler: (a, ctx, e) => {
      const { projectId, ...rest } = a;
      const r = pu(e).saveProject(rest, ctx.agent === 'purchases' ? 'assistant' : 'owner', projectId);
      return { result: { search: pu(e).presentProject(r.project), next: 'Add the products you are considering with purchases_candidate_save.' }, target: [r.project.id], undoInfo: undoWith(e, r.before ? { restore: [{ table: 'purchase_projects', rows: [r.before as never] }] } : { remove: [{ table: 'purchase_projects', ids: [r.project.id] }] }) };
    },
  });

  registry.register<{ projectId: string }>({
    name: 'purchases_project_delete',
    description: 'Delete a search and everything in it (products, prices). Always asks first.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => (a.projectId ? attempt(() => pu(e).getProject(a.projectId)) : 'projectId is required.'),
    describe: (a, e) => { const b = pu(e).projectBundle(a.projectId); return { human: `Delete the search "${b.project.title}" with its ${b.candidates.length} product${b.candidates.length === 1 ? '' : 's'}, the reasons you rejected some, and ${b.prices.length} noted price${b.prices.length === 1 ? '' : 's'}. Things you already bought stay in your purchase history.`, affectedParties: [], undoable: true }; },
    handler: (a, _c, e) => {
      const b = pu(e).projectBundle(a.projectId);
      const undo = undoWith(e, { restore: [{ table: 'purchase_projects', rows: [b.project as never] }, { table: 'purchase_candidates', rows: b.candidates as never }, { table: 'purchase_prices', rows: b.prices as never }] });
      pu(e).deleteProject(a.projectId);
      return { result: { deleted: b.project.title }, target: [a.projectId], undoInfo: undo };
    },
  });

  // ---------- products ----------
  interface CandArgs { projectId?: string; candidateId?: string; name?: string; brand?: string | null; model?: string | null; price?: number | null; priceSeenOn?: string | null; dealer?: string | null; url?: string | null; specs?: Record<string, string | number>; pros?: string[]; cons?: string[]; reviews?: string | null; status?: string; rejectReason?: string | null; notes?: string | null }
  registry.register<CandArgs>({
    name: 'purchases_candidate_save',
    description: 'Add a product you are considering to a search (name, brand, model, price you saw and where, specs, pros, cons, what reviews said) or change one (pass candidateId). To reject one, set status "rejected" and give rejectReason. To choose one use purchases_decide. Needs your approval. Never invent prices or specs.',
    permClass: 'CONFIRM',
    validate: (a, e) => unknownFields(a, CAND_FIELDS, ['projectId', 'candidateId']) ?? (a.candidateId ? attempt(() => pu(e).checkCandidate(a as never, pu(e).getCandidate(a.candidateId!))) : !a.projectId ? 'projectId is required for a new product.' : attempt(() => { pu(e).getProject(a.projectId!); pu(e).checkCandidate(a as never); })),
    describe: (a, e) => {
      if (a.candidateId) { const c = pu(e).getCandidate(a.candidateId); const { candidateId: _i, projectId: _p, ...rest } = a; return { human: `Change "${c.name}" in your research: ${Object.keys(rest).join(', ')}${a.status === 'rejected' ? `. Rejected because: ${a.rejectReason}` : ''}. Nothing is bought.`, affectedParties: [], undoable: true }; }
      const c = pu(e).checkCandidate(a as never);
      return { human: `Add "${c.name}"${c.priceCents !== null ? ` (${usd(c.priceCents)}${c.dealer ? ` at ${c.dealer}` : ''}${c.priceSeenOn ? `, seen ${c.priceSeenOn}` : ''})` : ''} to the search "${pu(e).getProject(a.projectId!).title}". Nothing is bought.`, affectedParties: [], undoable: true };
    },
    auditView: (a) => ({ projectId: a.projectId, candidateId: a.candidateId, name: a.name }),
    handler: (a, ctx, e) => {
      const { projectId, candidateId, ...rest } = a;
      const pid = candidateId ? pu(e).getCandidate(candidateId).project_id : projectId!;
      const r = pu(e).saveCandidate(pid, rest, ctx.agent === 'purchases' ? 'assistant' : 'owner', candidateId);
      const plan = r.before ? { restore: [{ table: 'purchase_candidates' as const, rows: [r.before as never] }], remove: r.price ? [{ table: 'purchase_prices' as const, ids: [r.price.id] }] : [] } : { remove: [{ table: 'purchase_candidates' as const, ids: [r.candidate.id] }] };
      return { result: { product: pu(e).presentCandidate(r.candidate, pu(e).getProject(pid)) }, target: [r.candidate.id], undoInfo: undoWith(e, plan) };
    },
  });

  registry.register<{ candidateId: string }>({
    name: 'purchases_candidate_delete',
    description: 'Remove a product from a search (rejecting it keeps the reason; deleting does not). Always asks first.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => (a.candidateId ? attempt(() => { if (pu(e).getCandidate(a.candidateId).status === 'chosen') throw new Error('That is the chosen product. Choose another first.'); }) : 'candidateId is required.'),
    describe: (a, e) => ({ human: `Delete "${pu(e).getCandidate(a.candidateId).name}" and its noted prices from your research. (To keep why you ruled it out, reject it instead.)`, affectedParties: [], undoable: true }),
    handler: (a, _c, e) => {
      const c = pu(e).getCandidate(a.candidateId);
      const prices = pu(e).priceHistory(a.candidateId);
      const undo = undoWith(e, { restore: [{ table: 'purchase_candidates', rows: [c as never] }, { table: 'purchase_prices', rows: prices as never }] });
      pu(e).deleteRows('purchase_candidates', [a.candidateId]);
      return { result: { deleted: c.name }, target: [a.candidateId], undoInfo: undo };
    },
  });

  registry.register<{ candidateId: string; price: number; dealer?: string; seenOn?: string }>({
    name: 'purchases_price_note',
    description: 'Note a price you (or the owner) saw for a product, where and on which day. The product\'s current price becomes the latest one. Needs your approval. Never guess a price.',
    permClass: 'CONFIRM',
    validate: (a, e) => unknownFields(a, ['candidateId', 'price', 'dealer', 'seenOn']) ?? (a.candidateId ? attempt(() => { pu(e).getCandidate(a.candidateId); if (a.price === undefined) throw new Error('Give the price you saw, in dollars.'); if (!(Number.isFinite(a.price) && a.price >= 0)) throw new Error('The price must be a number of dollars.'); if (a.seenOn && (!/^\d{4}-\d{2}-\d{2}$/.test(a.seenOn) || a.seenOn > pu(e).today())) throw new Error('seenOn must be a date like 2026-10-12, not in the future.'); }) : 'candidateId is required.'),
    describe: (a, e) => ({ human: `Note that "${pu(e).getCandidate(a.candidateId).name}" was $${Number(a.price).toFixed(2)}${a.dealer ? ` at ${a.dealer}` : ''}${a.seenOn ? ` on ${a.seenOn}` : ' today'}. Nothing is bought.`, affectedParties: [], undoable: true }),
    auditView: (a) => ({ candidateId: a.candidateId }),
    handler: (a, _c, e) => {
      const r = pu(e).notePrice(a.candidateId, a.price, a.dealer, a.seenOn);
      return { result: { product: pu(e).presentCandidate(r.candidate) }, target: [a.candidateId], undoInfo: undoWith(e, { restore: [{ table: 'purchase_candidates', rows: [r.before as never] }], remove: [{ table: 'purchase_prices', ids: [r.priceRow.id] }] }) };
    },
  });

  registry.register<{ projectId: string; candidateId: string; reason: string }>({
    name: 'purchases_decide',
    description: 'Record which product you chose for a search and why. The reason is kept so you remember it later. This does not buy anything; record the purchase with purchases_bought once you have bought it. Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => unknownFields(a, ['projectId', 'candidateId', 'reason']) ?? (!a.projectId || !a.candidateId ? 'projectId and candidateId are required.' : attempt(() => { const p = pu(e).getProject(a.projectId); const c = pu(e).getCandidate(a.candidateId); if (c.project_id !== p.id) throw new Error('That product is not part of this search.'); if (c.status === 'rejected') throw new Error('That product was rejected. Change its status first if you have changed your mind.'); if (!a.reason?.trim()) throw new Error('The reason is required.'); if (['bought', 'dropped'].includes(p.status)) throw new Error(`This search is ${p.status}.`); })),
    describe: (a, e) => ({ human: `Choose "${pu(e).getCandidate(a.candidateId).name}" for "${pu(e).getProject(a.projectId).title}". Reason kept: ${a.reason}. Nothing is bought or ordered.`, affectedParties: [], undoable: true }),
    auditView: (a) => ({ projectId: a.projectId, candidateId: a.candidateId }),
    handler: (a, ctx, e) => {
      const r = pu(e).decide(a.projectId, a.candidateId, a.reason, ctx.agent);
      return { result: { search: pu(e).presentProject(r.project), next: 'When you have bought it, record it with purchases_bought.' }, target: [a.projectId], undoInfo: undoWith(e, { restore: [{ table: 'purchase_projects', rows: [r.beforeProject as never] }, { table: 'purchase_candidates', rows: r.candidates as never }] }) };
    },
  });

  // ---------- bought: the handshakes with Home, Personal Admin and Reminders ----------
  interface BoughtArgs { projectId?: string; candidateId?: string; name?: string; brand?: string | null; model?: string | null; price?: number | null; dealer?: string | null; boughtOn?: string; warrantyMonths?: number | null; returnDays?: number; returnBy?: string | null; notes?: string | null; addToHome?: boolean; homeKind?: string; homeRoom?: string; warranty?: boolean; returnReminder?: boolean; sourceRef?: string }
  const withDefaults = (a: BoughtArgs, e: ToolEnv): Record<string, unknown> => {
    const c = a.candidateId ? pu(e).getCandidate(a.candidateId) : null;
    return { name: a.name ?? c?.name, brand: a.brand !== undefined ? a.brand : c?.brand, model: a.model !== undefined ? a.model : c?.model, price: a.price !== undefined ? a.price : c?.price_cents != null ? c.price_cents / 100 : undefined, dealer: a.dealer !== undefined ? a.dealer : c?.dealer,
      boughtOn: a.boughtOn, warrantyMonths: a.warrantyMonths, returnDays: a.returnDays, returnBy: a.returnBy, notes: a.notes };
  };
  registry.register<BoughtArgs>({
    name: 'purchases_bought',
    description: 'Record that the owner BOUGHT something (you cannot buy anything). Pass candidateId to fill in the name, brand, model, price and shop from the product. Optionally also: addToHome (it becomes something you look after at home), warranty (a warranty record in Personal Admin, needs warrantyMonths), returnReminder (a reminder for the last day to return it, needs returnDays or returnBy). All of it is shown in one approval. Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => {
      const bad = unknownFields(a, [...BOUGHT_FIELDS, 'addToHome', 'homeKind', 'homeRoom', 'warranty', 'returnReminder'], ['projectId', 'candidateId', 'sourceRef']);
      if (bad) return bad;
      if (a.sourceRef !== undefined && !/^review_queue:[0-9a-f-]{36}$/.test(a.sourceRef)) return 'sourceRef must look like review_queue:<id>.';
      return attempt(() => {
        if (a.projectId) pu(e).getProject(a.projectId);
        const c = pu(e).checkPurchase(withDefaults(a, e));
        if (a.warranty && !c.warrantyMonths) throw new Error('For a warranty record, give warrantyMonths.');
        if (a.returnReminder && !c.returnBy) throw new Error('For a return reminder, give returnDays or returnBy.');
        if (a.returnReminder && c.returnBy && c.returnBy < pu(e).today()) throw new Error('The return window has already closed.');
      });
    },
    describe: (a, e) => {
      const c = pu(e).checkPurchase(withDefaults(a, e));
      const extra = [a.addToHome ? `add it to the things you look after at home` : null, a.warranty ? `add a ${c.warrantyMonths}-month warranty record in Personal Admin` : null, a.returnReminder ? `remind you on ${c.returnBy}, the last day to return it` : null].filter(Boolean);
      return { human: `Record that you bought "${c.name}"${c.priceCents !== null ? ` for ${usd(c.priceCents)}` : ''}${c.dealer ? ` from ${c.dealer}` : ''} on ${c.boughtOn}${a.projectId ? ' and mark the search as bought' : ''}.${extra.length ? ` Also: ${extra.join('; ')}.` : ''}${a.sourceRef ? ' The email it came from is marked as handled.' : ''} Nothing is bought, ordered or paid by this.`, affectedParties: [], undoable: true };
    },
    auditView: (a) => ({ projectId: a.projectId, candidateId: a.candidateId, name: a.name }),
    handler: async (a, ctx, e) => {
      const r = await pu(e).recordPurchase(withDefaults(a, e), { by: ctx.agent === 'purchases' ? 'assistant' : 'owner', projectId: a.projectId ?? (a.candidateId ? pu(e).getCandidate(a.candidateId).project_id : null), candidateId: a.candidateId ?? null,
        addToHome: a.addToHome ? { kind: a.homeKind, room: a.homeRoom } : false, warranty: a.warranty, returnReminder: a.returnReminder, sourceRef: a.sourceRef ?? null });
      if (a.sourceRef) { try { (e.email as EmailService).hold(a.sourceRef.split(':')[1]!, 'purchases'); } catch { /* already handled */ } }
      return { result: { purchase: pu(e).presentPurchase(r.purchase), alsoDone: r.made }, target: [r.purchase.id], undoInfo: undoWith(e, r.undo) };
    },
  });

  registry.register<{ purchaseId: string }>({
    name: 'purchases_delete',
    description: 'Remove a purchase from your history (what it created at home or in Personal Admin stays; remove those there). Always asks first.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => (a.purchaseId ? attempt(() => pu(e).getPurchase(a.purchaseId)) : 'purchaseId is required.'),
    describe: (a, e) => ({ human: `Delete "${pu(e).getPurchase(a.purchaseId).name}" from your purchase history. Anything it made at home or in Personal Admin is not touched.`, affectedParties: [], undoable: true }),
    handler: (a, _c, e) => {
      const p = pu(e).getPurchase(a.purchaseId);
      const undo = undoWith(e, { restore: [{ table: 'purchases', rows: [p as never] }] });
      pu(e).deleteRows('purchases', [a.purchaseId]);
      return { result: { deleted: p.name }, target: [a.purchaseId], undoInfo: undo };
    },
  });
}
