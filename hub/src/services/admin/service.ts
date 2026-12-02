import crypto from 'node:crypto';
import type { Clock } from '../../core/clock.ts';
import type { ContextService } from '../../core/context/service.ts';
import type { Db } from '../../core/db/index.ts';
import { recordHandshake } from '../../core/handshake.ts';
import { addDays, localDate } from '../../core/time.ts';
import { stash, unstash } from '../../core/undo-stash.ts';
import type { DocumentService } from '../documents/service.ts';
import { addMonths } from '../home/service.ts';
import { LinkedTasks } from '../linked-tasks.ts';
import type { TaskService } from '../tasks/service.ts';

export const RECORD_KINDS = ['passport', 'drivers_license', 'id_card', 'vehicle_registration', 'insurance', 'warranty', 'subscription', 'membership', 'service_contract', 'license', 'receipt', 'manual', 'other'] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];
export const CYCLES = ['monthly', 'quarterly', 'yearly', 'once'] as const;
export type Cycle = (typeof CYCLES)[number];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Kinds that carry a personal identity number. Their numbers are sealed and never shown to an assistant. */
export const IDENTITY_KINDS: ReadonlySet<string> = new Set(['passport', 'drivers_license', 'id_card']);

/** How long before it runs out to start reminding you, by kind, when you have not chosen. */
export const DEFAULT_LEAD: Record<RecordKind, number> = {
  passport: 180, drivers_license: 60, id_card: 60, vehicle_registration: 45, insurance: 30, warranty: 60, subscription: 14, membership: 30, service_contract: 45, license: 45, receipt: 30, manual: 30, other: 30,
};
/** Kinds whose end date matters (a deadline). Receipts and manuals are kept for reference and do not nag. */
const NAGS: ReadonlySet<string> = new Set(RECORD_KINDS.filter((k) => !['receipt', 'manual'].includes(k)));

export interface RecordRow {
  id: string; kind: RecordKind; title: string; holder: string | null; issuer: string | null; country: string | null; reference_enc: string | null; reference_hint: string | null;
  issued_on: string | null; expires_on: string | null; auto_renews: number; lead_days: number | null; amount_cents: number | null; cycle: Cycle | null; subject: string | null; subject_ref: string | null;
  status: 'active' | 'cancelled' | 'archived'; notes: string | null; source: string; source_ref: string | null; task_ref: string | null; task_for_expiry: string | null; renewed_on: string | null;
  created_by: string; created_at: string; updated_at: string;
}

interface Deps {
  db: Db;
  clock: Clock;
  context: ContextService;
  tasks: TaskService;
  documents: DocumentService;
  defaultTz: string;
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
  if (typeof v !== 'string' || !DATE.test(v) || Number.isNaN(Date.parse(v))) throw new Error(`${what} must be a date like 2027-05-31.`);
  return v;
}
const cyclePeriod = (c: Cycle): number | null => (c === 'monthly' ? 1 : c === 'quarterly' ? 3 : c === 'yearly' ? 12 : null);

/**
 * Personal Admin: the paperwork of life, in one place. A record is a passport, a policy, a warranty, a subscription: something with an end or
 * a renewal date, an issuer and (sometimes) papers. It watches the dates, turns coming renewals into tasks (after you approve) and keeps
 * identity numbers sealed. It never renews, pays, cancels or contacts anyone.
 */
export class AdminService {
  readonly d: Deps;
  readonly linked: LinkedTasks;
  constructor(deps: Deps) {
    this.d = deps;
    this.linked = new LinkedTasks(deps.tasks, deps.clock, () => this.homeTz());
  }

  private now(): string { return this.d.clock.now().toISOString(); }
  homeTz(): string { return this.d.context.value<string>('profile', 'home_timezone') ?? this.d.defaultTz; }
  today(): string { return localDate(this.now(), this.homeTz()); }
  household(): string[] { return (this.d.context.value<{ name: string }[]>('household', 'members') ?? []).map((m) => m.name); }

  keep(payload: unknown): string { return stash(this.d.db, this.d.clock, payload); }
  kept<T>(id: string): T { return unstash<T>(this.d.db, id); }
  deleteRow(id: string): void { this.d.db.prepare('DELETE FROM admin_records WHERE id = ?').run(id); }
  /** Put a record back exactly as it was. */
  restoreRow(r: RecordRow): void {
    const cols = Object.keys(r);
    this.d.db.prepare(`INSERT INTO admin_records (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')}) ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ')}`).run(...(cols.map((c) => (r as unknown as Record<string, unknown>)[c]) as never[]));
  }

  /** Reverse a change: delete what it added, put back what it replaced, untick what it ticked, delete the reminders it made, detach files it attached. */
  async applyUndo(plan: { remove?: string[]; restore?: RecordRow[]; unmake?: { made: { taskId: string }[]; before: RecordRow[] }; reopen?: string[]; relink?: { documentId: string; recordId: string | null }[] }): Promise<void> {
    for (const id of plan.remove ?? []) { this.d.db.prepare('UPDATE documents SET record_id = NULL WHERE record_id = ?').run(id); this.deleteRow(id); }
    if (plan.unmake) await this.unmakeTasks(plan.unmake.made, plan.unmake.before);
    for (const r of plan.restore ?? []) this.restoreRow(r);
    for (const t of plan.reopen ?? []) await this.linked.reopen(t);
    for (const l of plan.relink ?? []) this.d.documents.link(l.documentId, l.recordId);
  }

  // ---------- records ----------
  check(i: Record<string, unknown>, existing?: RecordRow): {
    kind: RecordKind; title: string; holder: string | null; issuer: string | null; country: string | null; issuedOn: string | null; expiresOn: string | null; autoRenews: boolean; leadDays: number | null;
    amountCents: number | null; cycle: Cycle | null; subject: string | null; subjectRef: string | null; status: 'active' | 'cancelled' | 'archived'; notes: string | null;
  } {
    const kind = (i.kind ?? existing?.kind) as RecordKind | undefined;
    if (!kind || !RECORD_KINDS.includes(kind)) throw new Error(`kind must be one of: ${RECORD_KINDS.join(', ')}.`);
    if (existing && i.kind !== undefined && i.kind !== existing.kind) throw new Error('A record\'s kind cannot be changed. Add a new record instead.');
    const title = i.title !== undefined ? text(i.title, 120, 'The title', true)! : existing?.title;
    if (!title) throw new Error('Give the record a name, for example "Passport" or "Home insurance".');
    const holder = i.holder !== undefined ? text(i.holder, 60, 'The holder') : existing?.holder ?? null;
    if (holder) {
      const names = this.household();
      if (names.length && !names.some((n) => n.toLowerCase() === holder.toLowerCase())) throw new Error(`"${holder}" is not in your household (${names.join(', ')}). Add them to the household list (Meals > Settings; every agent shares it) first, or leave the holder empty.`);
    }
    const issuedOn = i.issuedOn !== undefined ? dateOrNull(i.issuedOn, 'issuedOn') : existing?.issued_on ?? null;
    const expiresOn = i.expiresOn !== undefined ? dateOrNull(i.expiresOn, 'expiresOn') : existing?.expires_on ?? null;
    if (issuedOn && expiresOn && expiresOn < issuedOn) throw new Error('It cannot run out before it was issued.');
    const lead = i.leadDays !== undefined ? (i.leadDays as number | null) : existing?.lead_days ?? null;
    if (lead !== null && (!Number.isInteger(lead) || lead < 0 || lead > 730)) throw new Error('leadDays must be a whole number from 0 to 730.');
    const amount = i.amount !== undefined ? (i.amount === null ? null : Math.round(Number(i.amount) * 100)) : existing?.amount_cents ?? null;
    if (amount !== null && (!Number.isFinite(amount) || amount < 0 || amount > 100_000_000)) throw new Error('amount must be a number from 0 to 1,000,000.');
    const cycle = (i.cycle !== undefined ? i.cycle : existing?.cycle ?? null) as Cycle | null;
    if (cycle !== null && !CYCLES.includes(cycle)) throw new Error(`cycle must be one of: ${CYCLES.join(', ')}.`);
    const status = (i.status ?? existing?.status ?? 'active') as 'active' | 'cancelled' | 'archived';
    if (!['active', 'cancelled', 'archived'].includes(status)) throw new Error('status must be active, cancelled or archived.');
    const subjectRef = i.subjectRef !== undefined ? text(i.subjectRef, 80, 'The link') : existing?.subject_ref ?? null;
    if (subjectRef) {
      const m = /^home_item:([0-9a-f-]{36})$/.exec(subjectRef);
      if (!m) throw new Error('subjectRef must look like home_item:<id>.');
      if (!this.d.db.prepare('SELECT 1 FROM home_items WHERE id = ?').get(m[1])) throw new Error('That home item does not exist.');
    }
    const country = i.country !== undefined ? text(i.country, 60, 'The country') : existing?.country ?? null;
    return {
      kind, title, holder, issuer: i.issuer !== undefined ? text(i.issuer, 100, 'The issuer') : existing?.issuer ?? null, country, issuedOn, expiresOn,
      autoRenews: i.autoRenews !== undefined ? Boolean(i.autoRenews) : Boolean(existing?.auto_renews), leadDays: lead, amountCents: amount, cycle,
      subject: i.subject !== undefined ? text(i.subject, 100, 'The subject') : existing?.subject ?? null, subjectRef, status, notes: i.notes !== undefined ? text(i.notes, 600, 'The notes') : existing?.notes ?? null,
    };
  }

  get(id: string): RecordRow { const r = this.d.db.prepare('SELECT * FROM admin_records WHERE id = ?').get(id) as RecordRow | undefined; if (!r) throw new Error('No such record.'); return r; }
  list(f: { kind?: RecordKind; includeInactive?: boolean; query?: string; subjectRef?: string } = {}): RecordRow[] {
    const where: string[] = []; const args: string[] = [];
    if (!f.includeInactive) where.push("status = 'active'");
    if (f.kind) { where.push('kind = ?'); args.push(f.kind); }
    if (f.subjectRef) { where.push('subject_ref = ?'); args.push(f.subjectRef); }
    if (f.query) { where.push("(LOWER(title) LIKE ? OR LOWER(COALESCE(issuer,'')) LIKE ? OR LOWER(COALESCE(subject,'')) LIKE ? OR LOWER(COALESCE(holder,'')) LIKE ?)"); const q = `%${f.query.toLowerCase().replace(/[%_]/g, '')}%`; args.push(q, q, q, q); }
    return this.d.db.prepare(`SELECT * FROM admin_records ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY (expires_on IS NULL), expires_on, title`).all(...args) as unknown as RecordRow[];
  }

  /** Create or change a record. `reference` (a policy, licence or passport number) is sealed; only its last four characters stay readable, and only to you. */
  save(i: Record<string, unknown>, by: string, existingId?: string): { record: RecordRow; before: RecordRow | null } {
    const before = existingId ? this.get(existingId) : null;
    const c = this.check(i, before ?? undefined);
    let enc = before?.reference_enc ?? null, hint = before?.reference_hint ?? null;
    if (i.reference !== undefined) {
      const ref = text(i.reference, 80, 'The number', false);
      if (ref) { enc = this.d.documents.seal(ref); hint = ref.length > 4 ? ref.slice(-4) : null; } else { enc = null; hint = null; }
    }
    const now = this.now();
    if (before) {
      // a changed expiry date starts a fresh renewal cycle
      const reset = c.expiresOn !== before.expires_on;
      this.d.db.prepare('UPDATE admin_records SET title=?, holder=?, issuer=?, country=?, reference_enc=?, reference_hint=?, issued_on=?, expires_on=?, auto_renews=?, lead_days=?, amount_cents=?, cycle=?, subject=?, subject_ref=?, status=?, notes=?, task_ref=?, task_for_expiry=?, updated_at=? WHERE id=?')
        .run(c.title, c.holder, c.issuer, c.country, enc, hint, c.issuedOn, c.expiresOn, c.autoRenews ? 1 : 0, c.leadDays, c.amountCents, c.cycle, c.subject, c.subjectRef, c.status, c.notes, reset ? null : before.task_ref, reset ? null : before.task_for_expiry, now, before.id);
      return { record: this.get(before.id), before };
    }
    const id = crypto.randomUUID();
    this.d.db.prepare('INSERT INTO admin_records (id, kind, title, holder, issuer, country, reference_enc, reference_hint, issued_on, expires_on, auto_renews, lead_days, amount_cents, cycle, subject, subject_ref, status, notes, source, source_ref, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, c.kind, c.title, c.holder, c.issuer, c.country, enc, hint, c.issuedOn, c.expiresOn, c.autoRenews ? 1 : 0, c.leadDays, c.amountCents, c.cycle, c.subject, c.subjectRef, c.status, c.notes, (i.sourceRef ? 'email' : by === 'owner' ? 'owner' : 'assistant'), (i.sourceRef as string | undefined)?.slice(0, 80) ?? null, by, now, now);
    return { record: this.get(id), before: null };
  }

  /** The number, for the owner's "Show" button. Never reachable by an assistant tool. */
  reveal(id: string): string | null {
    const r = this.get(id);
    return r.reference_enc ? this.d.documents.unseal(r.reference_enc) : null;
  }

  leadFor(r: RecordRow): number { return r.lead_days ?? DEFAULT_LEAD[r.kind]; }
  daysLeft(r: RecordRow): number | null { return r.expires_on ? Math.round((Date.parse(r.expires_on) - Date.parse(this.today())) / 86400_000) : null; }
  state(r: RecordRow): 'expired' | 'soon' | 'ok' | 'no_date' | 'inactive' {
    if (r.status !== 'active') return 'inactive';
    const d = this.daysLeft(r);
    return d === null ? 'no_date' : d < 0 ? 'expired' : NAGS.has(r.kind) && d <= this.leadFor(r) ? 'soon' : 'ok';
  }

  /** `forOwner` adds the readable last four characters of a number; an assistant never gets them for identity papers. */
  present(r: RecordRow, o: { forOwner?: boolean } = {}): Record<string, unknown> {
    const files = this.d.documents.list({ recordId: r.id });
    const showHint = o.forOwner || !IDENTITY_KINDS.has(r.kind);
    return {
      recordId: r.id, kind: r.kind, title: r.title, holder: r.holder, issuer: r.issuer, country: r.country, subject: r.subject, subjectRef: r.subject_ref,
      issuedOn: r.issued_on, expiresOn: r.expires_on, daysLeft: this.daysLeft(r), state: this.state(r), autoRenews: Boolean(r.auto_renews), leadDays: this.leadFor(r),
      amount: r.amount_cents != null ? r.amount_cents / 100 : null, cycle: r.cycle, status: r.status, hasNumber: Boolean(r.reference_enc), ...(showHint && r.reference_hint ? { numberEndsIn: r.reference_hint } : {}),
      files: files.map((f) => ({ documentId: f.id, name: f.name, kind: f.kind })), notes: r.notes, renewedOn: r.renewed_on, source: r.source,
      reminderOnYourList: this.linked.state(r.task_ref) === 'open', needsNewDate: this.linked.state(r.task_ref) === 'done' && r.task_for_expiry === r.expires_on,
    };
  }

  // ---------- the views ----------
  expiring(days: number): RecordRow[] {
    const limit = addDays(this.today(), days);
    return this.list().filter((r) => r.expires_on && r.expires_on <= limit && (NAGS.has(r.kind) || r.expires_on < this.today()));
  }

  /** Subscriptions, memberships and policies that renew, with what they cost each year. */
  renewals(days = 90): { items: Record<string, unknown>[]; yearlyTotal: number | null; monthlyTotal: number | null } {
    const limit = addDays(this.today(), days);
    const items = this.list().filter((r) => r.expires_on && r.expires_on <= limit && ['subscription', 'membership', 'insurance', 'service_contract', 'vehicle_registration', 'license'].includes(r.kind)).map((r) => this.present(r));
    return { items, ...this.totals() };
  }
  totals(): { yearlyTotal: number | null; monthlyTotal: number | null } {
    let yearly = 0, any = false;
    for (const r of this.list({ kind: 'subscription' })) {
      const per = r.cycle ? cyclePeriod(r.cycle) : null;
      if (r.amount_cents != null && per) { yearly += (r.amount_cents / 100) * (12 / per); any = true; }
    }
    return { yearlyTotal: any ? Math.round(yearly * 100) / 100 : null, monthlyTotal: any ? Math.round((yearly / 12) * 100) / 100 : null };
  }
  overview(days = 90): Record<string, unknown> {
    const all = this.list();
    const t = this.today();
    return {
      today: t,
      expired: all.filter((r) => r.expires_on && r.expires_on < t && !r.auto_renews && NAGS.has(r.kind)).map((r) => this.present(r)),
      comingUp: this.expiring(days).filter((r) => r.expires_on! >= t).map((r) => this.present(r)),
      needNewDate: all.filter((r) => this.linked.state(r.task_ref) === 'done' && r.task_for_expiry === r.expires_on).map((r) => this.present(r)),
      counts: Object.fromEntries(RECORD_KINDS.map((k) => [k, all.filter((r) => r.kind === k).length]).filter(([, n]) => (n as number) > 0)),
      subscriptions: this.totals(),
      total: all.length,
    };
  }

  /** The paperwork kept for a thing in another agent (the handshake with Home): names and dates only. */
  forSubject(kind: string, id: string): Record<string, unknown>[] {
    return this.list({ subjectRef: `${kind}:${id}`, includeInactive: false }).map((r) => ({ recordId: r.id, kind: r.kind, title: r.title, issuer: r.issuer, expiresOn: r.expires_on, state: this.state(r), files: this.d.documents.list({ recordId: r.id }).map((f) => ({ documentId: f.id, name: f.name, kind: f.kind })) }));
  }

  /** The passport the trips are checked against (the handshake with Travel): country and expiry only, never the number. The earliest expiry wins, to be safe. */
  passport(): { country: string | null; expiry: string; holder: string | null } | null {
    const p = this.list({ kind: 'passport' }).filter((r) => r.expires_on)[0];
    return p ? { country: p.country, expiry: p.expires_on!, holder: p.holder } : null;
  }

  // ---------- renewing ----------
  /** The owner has renewed it: record the new date and close the reminder. */
  async markRenewed(id: string, newExpiry: string, renewedOn?: string | null): Promise<{ record: RecordRow; before: RecordRow; closedTask: string | null }> {
    const before = this.get(id);
    const exp = dateOrNull(newExpiry, 'newExpiry');
    if (!exp) throw new Error('Give the new expiry date, for example 2036-05-31.');
    if (before.expires_on && exp <= before.expires_on) throw new Error(`The new date must be after the old one (${before.expires_on}).`);
    const on = dateOrNull(renewedOn, 'renewedOn') ?? this.today();
    const closedTask = (await this.linked.complete(before.task_ref)) ? before.task_ref : null;
    this.d.db.prepare('UPDATE admin_records SET expires_on=?, issued_on=COALESCE(?, issued_on), renewed_on=?, task_ref=NULL, task_for_expiry=NULL, status=?, updated_at=? WHERE id=?')
      .run(exp, on, on, 'active', this.now(), id);
    return { record: this.get(id), before, closedTask };
  }

  /** A subscription that renews itself: move its date forward by its cycle, as the provider will have. Returns how many moved. */
  rollAutoRenewals(): number {
    let n = 0;
    for (const r of this.list()) {
      if (!r.auto_renews || !r.expires_on || !r.cycle) continue;
      const per = cyclePeriod(r.cycle);
      if (!per) continue;
      let d = r.expires_on;
      while (d < this.today()) d = addMonths(d, per);
      if (d !== r.expires_on) { this.d.db.prepare('UPDATE admin_records SET expires_on=?, renewed_on=?, task_ref=NULL, task_for_expiry=NULL, updated_at=? WHERE id=?').run(d, r.expires_on, this.now(), r.id); n++; }
    }
    return n;
  }

  // ---------- reminders (the handshake with the Schedule agent) ----------
  tasksNeeded(): { id: string; title: string; due: string; hard: boolean }[] {
    const t = this.today();
    const out: { id: string; title: string; due: string; hard: boolean }[] = [];
    for (const r of this.list()) {
      if (!r.expires_on || !NAGS.has(r.kind) || r.status !== 'active') continue;
      if (r.expires_on > addDays(t, this.leadFor(r))) continue;
      if (r.task_for_expiry === r.expires_on) continue; // one reminder per expiry date
      const verb = r.auto_renews ? 'Renews' : 'Runs out';
      out.push({ id: r.id, title: `${r.auto_renews ? 'Decide' : 'Renew'}: ${r.title} (${verb.toLowerCase()} ${r.expires_on})`, due: r.expires_on, hard: !r.auto_renews && ['passport', 'drivers_license', 'vehicle_registration', 'insurance', 'license'].includes(r.kind) });
    }
    return out;
  }
  async makeTasks(): Promise<{ made: { id: string; title: string; due: string; taskId: string }[]; before: RecordRow[] }> {
    const made: { id: string; title: string; due: string; taskId: string }[] = [];
    const before: RecordRow[] = [];
    for (const n of this.tasksNeeded()) {
      const row = this.get(n.id);
      const task = await this.linked.create({ title: n.title, dueDate: n.due, hard: n.hard, area: 'admin', originRef: `admin:${n.id}`, key: `admin:${n.id}:${n.due}` });
      before.push(row);
      this.d.db.prepare('UPDATE admin_records SET task_ref=?, task_for_expiry=?, updated_at=? WHERE id=?').run(task.id, n.due, this.now(), n.id);
      made.push({ ...n, taskId: task.id });
    }
    if (made.length) recordHandshake(this.d.db, this.d.clock, 'admin.tasks', `Made ${made.length} Reminders task${made.length === 1 ? '' : 's'} for renewals coming up.`, { count: made.length });
    return { made, before };
  }
  async unmakeTasks(made: { taskId: string }[], before: RecordRow[]): Promise<void> {
    for (const m of made) await this.linked.remove(m.taskId);
    for (const b of before) this.restoreRow(b);
  }
  /** Reminders that were ticked off: the renewal is probably done, so the record waits for its new date. Returns the records now waiting. */
  settleTasks(): { waiting: RecordRow[] } {
    const waiting = (this.d.db.prepare('SELECT * FROM admin_records WHERE task_ref IS NOT NULL').all() as unknown as RecordRow[]).filter((r) => this.linked.state(r.task_ref) === 'done' && r.task_for_expiry === r.expires_on);
    for (const r of waiting) recordHandshake(this.d.db, this.d.clock, 'tasks.admin_done', `The renewal task for "${r.title}" was ticked off; waiting for its new expiry date.`);
    return { waiting };
  }

  summaryLine(): string {
    const o = this.overview(60) as { expired: unknown[]; comingUp: unknown[]; needNewDate: unknown[]; total: number };
    return `${o.total} records. ${o.expired.length} expired, ${o.comingUp.length} coming up in 60 days, ${o.needNewDate.length} waiting for a new date.`;
  }
}
