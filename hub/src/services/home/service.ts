import crypto from 'node:crypto';
import type { Clock } from '../../core/clock.ts';
import type { ContextService } from '../../core/context/service.ts';
import type { Db } from '../../core/db/index.ts';
import { recordHandshake } from '../../core/handshake.ts';
import { addDays, localDate } from '../../core/time.ts';
import { stash, unstash } from '../../core/undo-stash.ts';
import { LinkedTasks } from '../linked-tasks.ts';
import type { TaskService } from '../tasks/service.ts';

export const ITEM_KINDS = ['appliance', 'system', 'structure', 'outdoor', 'electronics', 'other'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];
export const WHO = ['me', 'contractor', 'either'] as const;
export const DELIVERY_STATUSES = ['expected', 'arrived', 'missed', 'cancelled'] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UNITS = ['days', 'weeks', 'months', 'years'] as const;
const WEEKDAY_WORDS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_WORDS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export type Cadence = { every: number; unit: (typeof UNITS)[number] } | { months: number[] } | { weekdays: number[] };

export interface ItemRow { id: string; name: string; kind: ItemKind; room: string | null; make: string | null; model: string | null; serial: string | null; purchased_on: string | null; installed_on: string | null; status: 'active' | 'retired'; knowledge_ref: string | null; notes: string | null; created_by: string; created_at: string; updated_at: string }
export interface MaintRow { id: string; item_id: string | null; title: string; cadence: string; last_done_on: string | null; next_due: string | null; lead_days: number; effort_min: number | null; who: 'me' | 'contractor' | 'either'; contractor_id: string | null; hard: number; supply: string | null; notes: string | null; active: number; task_ref: string | null; task_for_due: string | null; created_by: string; created_at: string; updated_at: string }
export interface ServiceRow { id: string; item_id: string | null; maintenance_id: string | null; contractor_id: string | null; done_on: string; summary: string; cost_cents: number | null; source: string; created_at: string }
export interface ChoreRow { id: string; title: string; room: string | null; cadence: string; assigned_to: string | null; minutes: number | null; last_done_on: string | null; next_due: string | null; as_task: number; active: number; notes: string | null; task_ref: string | null; task_for_due: string | null; created_by: string; created_at: string; updated_at: string }
export interface DeliveryRow { id: string; what: string; carrier: string | null; expected_on: string | null; expected_to: string | null; status: (typeof DELIVERY_STATUSES)[number]; needs_someone: number; source: string; source_ref: string | null; notes: string | null; created_at: string; updated_at: string }
export interface ContractorRow { id: string; name: string; trade: string | null; phone: string | null; email: string | null; rating: number | null; notes: string | null; created_at: string; updated_at: string }

export type HomeTable = 'home_items' | 'home_maintenance' | 'home_service_records' | 'home_chores' | 'home_deliveries' | 'home_contractors';
const TABLES: HomeTable[] = ['home_items', 'home_maintenance', 'home_service_records', 'home_chores', 'home_deliveries', 'home_contractors'];

interface Deps {
  db: Db;
  clock: Clock;
  context: ContextService;
  tasks: TaskService;
  defaultTz: string;
  /** Personal Admin, for the warranties and manuals that belong to an appliance. Set once both exist. */
  admin?: () => { forSubject(kind: string, id: string): unknown[] } | null;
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

/** Add months to a YYYY-MM-DD date, keeping the day where it exists and otherwise using the last day of the month. */
export function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const t = y * 12 + (m - 1) + n;
  const ny = Math.floor(t / 12), nm = t % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${ny}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

export function checkCadence(c: unknown, allow: { months?: boolean; weekdays?: boolean }): Cadence {
  if (!c || typeof c !== 'object') throw new Error('Say how often, for example every 3 months.');
  const o = c as Record<string, unknown>;
  if ('every' in o) {
    const n = o.every, unit = o.unit;
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > 120) throw new Error('"every" must be a whole number from 1 to 120.');
    if (!UNITS.includes(unit as never)) throw new Error(`unit must be one of: ${UNITS.join(', ')}.`);
    return { every: n as number, unit: unit as Cadence extends { unit: infer U } ? U : never };
  }
  if ('months' in o && allow.months) {
    const m = o.months;
    if (!Array.isArray(m) || !m.length || m.length > 12 || m.some((x) => !Number.isInteger(x) || x < 1 || x > 12)) throw new Error('months must be a list of month numbers from 1 (January) to 12 (December).');
    return { months: [...new Set(m as number[])].sort((a, b) => a - b) };
  }
  if ('weekdays' in o && allow.weekdays) {
    const w = o.weekdays;
    if (!Array.isArray(w) || !w.length || w.length > 7 || w.some((x) => !Number.isInteger(x) || x < 0 || x > 6)) throw new Error('weekdays must be a list of day numbers from 0 (Sunday) to 6 (Saturday).');
    return { weekdays: [...new Set(w as number[])].sort((a, b) => a - b) };
  }
  throw new Error(`Say how often: ${allow.months ? '"every" and "unit", or "months"' : allow.weekdays ? '"every" and "unit", or "weekdays"' : '"every" and "unit"'}.`);
}

export function cadenceWords(c: Cadence): string {
  if ('every' in c) return `Every ${c.every === 1 ? c.unit.replace(/s$/, '') : `${c.every} ${c.unit}`}`;
  if ('months' in c) return `Each ${c.months.map((m) => MONTH_WORDS[m - 1]).join(' and ')}`;
  return `Every ${c.weekdays.map((w) => WEEKDAY_WORDS[w]).join(' and ')}`;
}

const dow = (date: string): number => new Date(`${date}T12:00:00Z`).getUTCDay();

/** The next due date after `from` (a date something was last done, or today for a first date). */
export function nextAfter(c: Cadence, from: string, opts: { inclusiveThisMonth?: boolean } = {}): string {
  if ('every' in c) return c.unit === 'days' ? addDays(from, c.every) : c.unit === 'weeks' ? addDays(from, c.every * 7) : addMonths(from, c.unit === 'months' ? c.every : c.every * 12);
  if ('weekdays' in c) { for (let i = 1; i <= 7; i++) { const d = addDays(from, i); if (c.weekdays.includes(dow(d))) return d; } return addDays(from, 7); }
  // listed months: due from the 1st of the month; if we are already inside a listed month and it has not been done yet, it is due now
  const [y, m] = from.split('-').map(Number) as [number, number];
  if (opts.inclusiveThisMonth && c.months.includes(m)) return from;
  for (let k = 0; k <= 24; k++) {
    const t = y * 12 + (m - 1) + k;
    const mm = (t % 12) + 1;
    if (k > 0 && c.months.includes(mm)) return `${Math.floor(t / 12)}-${String(mm).padStart(2, '0')}-01`;
  }
  return addMonths(from, 12);
}

export type DueState = 'overdue' | 'soon' | 'later' | 'none';

/** Maintenance, chores, deliveries, contractors and what was done. Plans and reminders only: nothing is booked, bought or sent. */
export class HomeService {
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
  private id(): string { return crypto.randomUUID(); }

  // ---------- generic undo support ----------
  keep(payload: unknown): string { return stash(this.d.db, this.d.clock, payload); }
  kept<T>(id: string): T { return unstash<T>(this.d.db, id); }
  deleteRows(table: HomeTable, ids: string[]): void {
    if (!TABLES.includes(table)) throw new Error('Unknown table.');
    for (const id of ids) this.d.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
  }
  /** Put saved rows back exactly as they were (the same columns, the same values). */
  restoreRows(table: HomeTable, rows: Record<string, unknown>[]): void {
    if (!TABLES.includes(table)) throw new Error('Unknown table.');
    for (const r of rows) {
      const cols = Object.keys(r);
      this.d.db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')}) ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ')}`).run(...(cols.map((c) => r[c]) as never[]));
    }
  }
  row<T>(table: HomeTable, id: string): T | null {
    return (this.d.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as T | undefined) ?? null;
  }

  /** Reverse a change: delete what it added, put back what it replaced, untick what it ticked, delete the reminders it made. */
  async applyUndo(plan: { remove?: { table: HomeTable; ids: string[] }[]; restore?: { table: HomeTable; rows: Record<string, unknown>[] }[]; unmake?: { made: { taskId: string }[]; before: { table: HomeTable; row: Record<string, unknown> }[] }; reopen?: string[] }): Promise<void> {
    for (const r of plan.remove ?? []) this.deleteRows(r.table, r.ids);
    if (plan.unmake) await this.unmakeTasks(plan.unmake.made, plan.unmake.before);
    for (const r of plan.restore ?? []) this.restoreRows(r.table, r.rows);
    for (const t of plan.reopen ?? []) await this.linked.reopen(t);
  }

  // ---------- items ----------
  checkItem(i: Record<string, unknown>, existing?: ItemRow): { name: string; kind: ItemKind; room: string | null; make: string | null; model: string | null; serial: string | null; purchasedOn: string | null; installedOn: string | null; status: 'active' | 'retired'; knowledgeRef: string | null; notes: string | null } {
    const name = i.name !== undefined ? text(i.name, 100, 'The name', true)! : existing?.name;
    if (!name) throw new Error('Give it a name, for example "Dishwasher".');
    const kind = (i.kind ?? existing?.kind ?? 'appliance') as ItemKind;
    if (!ITEM_KINDS.includes(kind)) throw new Error(`kind must be one of: ${ITEM_KINDS.join(', ')}.`);
    const status = (i.status ?? existing?.status ?? 'active') as 'active' | 'retired';
    if (!['active', 'retired'].includes(status)) throw new Error('status must be active or retired.');
    const pick = <K extends keyof ItemRow>(k: K, v: unknown, max: number, label: string): string | null => (v !== undefined ? text(v, max, label) : (existing?.[k] as string | null | undefined) ?? null);
    return {
      name, kind, room: pick('room', i.room, 60, 'The room'), make: pick('make', i.make, 60, 'The make'), model: pick('model', i.model, 60, 'The model'), serial: pick('serial', i.serial, 60, 'The serial number'),
      purchasedOn: i.purchasedOn !== undefined ? dateOrNull(i.purchasedOn, 'purchasedOn') : existing?.purchased_on ?? null,
      installedOn: i.installedOn !== undefined ? dateOrNull(i.installedOn, 'installedOn') : existing?.installed_on ?? null,
      status, knowledgeRef: pick('knowledge_ref', i.knowledgeRef, 200, 'The note reference'), notes: pick('notes', i.notes, 600, 'The notes'),
    };
  }
  getItem(id: string): ItemRow { const r = this.row<ItemRow>('home_items', id); if (!r) throw new Error('No such item.'); return r; }
  listItems(includeRetired = false): ItemRow[] {
    return this.d.db.prepare(`SELECT * FROM home_items ${includeRetired ? '' : "WHERE status = 'active'"} ORDER BY COALESCE(room,'~'), name`).all() as unknown as ItemRow[];
  }
  saveItem(i: Record<string, unknown>, by: string, existingId?: string): { item: ItemRow; before: ItemRow | null } {
    const before = existingId ? this.getItem(existingId) : null;
    const c = this.checkItem(i, before ?? undefined);
    const now = this.now();
    if (before) {
      this.d.db.prepare('UPDATE home_items SET name=?, kind=?, room=?, make=?, model=?, serial=?, purchased_on=?, installed_on=?, status=?, knowledge_ref=?, notes=?, updated_at=? WHERE id=?')
        .run(c.name, c.kind, c.room, c.make, c.model, c.serial, c.purchasedOn, c.installedOn, c.status, c.knowledgeRef, c.notes, now, before.id);
      return { item: this.getItem(before.id), before };
    }
    const id = this.id();
    this.d.db.prepare('INSERT INTO home_items (id, name, kind, room, make, model, serial, purchased_on, installed_on, status, knowledge_ref, notes, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, c.name, c.kind, c.room, c.make, c.model, c.serial, c.purchasedOn, c.installedOn, c.status, c.knowledgeRef, c.notes, by, now, now);
    return { item: this.getItem(id), before: null };
  }
  /** Everything that hangs off an item, for deleting it with a way back. */
  itemBundle(id: string): { item: ItemRow; maintenance: MaintRow[]; service: ServiceRow[] } {
    return {
      item: this.getItem(id),
      maintenance: this.d.db.prepare('SELECT * FROM home_maintenance WHERE item_id = ?').all(id) as unknown as MaintRow[],
      service: this.d.db.prepare('SELECT * FROM home_service_records WHERE item_id = ?').all(id) as unknown as ServiceRow[],
    };
  }
  deleteItem(id: string): void {
    // maintenance jobs for a thing that is gone go with it; its service history is kept, unattached, so nothing that happened is lost
    this.d.db.prepare('DELETE FROM home_maintenance WHERE item_id = ?').run(id);
    this.d.db.prepare('DELETE FROM home_items WHERE id = ?').run(id);
  }
  restoreBundle(b: { item: ItemRow; maintenance: MaintRow[]; service: ServiceRow[] }): void {
    this.restoreRows('home_items', [b.item as never]);
    this.restoreRows('home_maintenance', b.maintenance as never);
    this.restoreRows('home_service_records', b.service as never);
  }
  presentItem(i: ItemRow, full = false): Record<string, unknown> {
    const maint = this.d.db.prepare("SELECT * FROM home_maintenance WHERE item_id = ? AND active = 1 ORDER BY next_due").all(i.id) as unknown as MaintRow[];
    const out: Record<string, unknown> = {
      itemId: i.id, name: i.name, kind: i.kind, room: i.room, make: i.make, model: i.model, purchasedOn: i.purchased_on, installedOn: i.installed_on, status: i.status,
      ageYears: this.ageYears(i), maintenanceJobs: maint.length, nextJob: maint[0] ? { title: maint[0].title, due: maint[0].next_due } : null,
    };
    if (full) {
      Object.assign(out, { serial: i.serial, notes: i.notes, knowledgeRef: i.knowledge_ref, maintenance: maint.map((m) => this.presentMaintenance(m)), history: this.history(i.id, 12), paperwork: this.d.admin?.()?.forSubject('home_item', i.id) ?? [] });
      recordHandshake(this.d.db, this.d.clock, 'home.records', `Looked up the paperwork kept for "${i.name}".`);
    }
    return out;
  }
  private ageYears(i: ItemRow): number | null {
    const d = i.installed_on ?? i.purchased_on;
    return d ? Math.round(((Date.parse(this.today()) - Date.parse(d)) / (365.25 * 86400_000)) * 10) / 10 : null;
  }

  // ---------- maintenance ----------
  checkMaint(i: Record<string, unknown>, existing?: MaintRow): { itemId: string | null; title: string; cadence: Cadence; lastDoneOn: string | null; nextDue: string | null; leadDays: number; effortMin: number | null; who: 'me' | 'contractor' | 'either'; contractorId: string | null; hard: boolean; supply: string | null; notes: string | null; active: boolean } {
    const title = i.title !== undefined ? text(i.title, 120, 'The title', true)! : existing?.title;
    if (!title) throw new Error('Give the job a name, for example "Replace the HVAC filter".');
    const cadence = i.cadence !== undefined ? checkCadence(i.cadence, { months: true }) : (JSON.parse(existing?.cadence ?? 'null') as Cadence | null);
    if (!cadence) throw new Error('Say how often, for example every 3 months, or each March and September.');
    const itemId = i.itemId !== undefined ? (i.itemId as string | null) : existing?.item_id ?? null;
    if (itemId && !this.row('home_items', itemId)) throw new Error('That item does not exist.');
    const contractorId = i.contractorId !== undefined ? (i.contractorId as string | null) : existing?.contractor_id ?? null;
    if (contractorId && !this.row('home_contractors', contractorId)) throw new Error('That contractor does not exist.');
    const lastDoneOn = i.lastDoneOn !== undefined ? dateOrNull(i.lastDoneOn, 'lastDoneOn') : existing?.last_done_on ?? null;
    if (lastDoneOn && lastDoneOn > this.today()) throw new Error('The last-done date cannot be in the future.');
    let nextDue = i.nextDue !== undefined ? dateOrNull(i.nextDue, 'nextDue') : existing?.next_due ?? null;
    if (i.nextDue === undefined && (i.cadence !== undefined || i.lastDoneOn !== undefined || !existing)) {
      // work the date out from the rhythm: from the last time it was done, or (never done / unknown) from today
      nextDue = lastDoneOn ? nextAfter(cadence, lastDoneOn) : nextAfter(cadence, this.today(), { inclusiveThisMonth: true });
    }
    const lead = i.leadDays !== undefined ? (i.leadDays as number) : existing?.lead_days ?? this.d.context.value<number>('home', 'default_lead_days') ?? 7;
    if (!Number.isInteger(lead) || lead < 0 || lead > 120) throw new Error('leadDays must be a whole number from 0 to 120.');
    const effort = i.effortMinutes !== undefined ? (i.effortMinutes as number | null) : existing?.effort_min ?? null;
    if (effort !== null && (!Number.isInteger(effort) || effort < 1 || effort > 1440)) throw new Error('effortMinutes must be a whole number from 1 to 1440.');
    const who = (i.who ?? existing?.who ?? 'me') as 'me' | 'contractor' | 'either';
    if (!WHO.includes(who)) throw new Error(`who must be one of: ${WHO.join(', ')}.`);
    return {
      itemId, title, cadence, lastDoneOn, nextDue, leadDays: lead, effortMin: effort, who, contractorId, hard: i.hard !== undefined ? Boolean(i.hard) : Boolean(existing?.hard),
      supply: i.supply !== undefined ? text(i.supply, 120, 'The supply') : existing?.supply ?? null, notes: i.notes !== undefined ? text(i.notes, 600, 'The notes') : existing?.notes ?? null,
      active: i.active !== undefined ? Boolean(i.active) : existing ? Boolean(existing.active) : true,
    };
  }
  getMaint(id: string): MaintRow { const r = this.row<MaintRow>('home_maintenance', id); if (!r) throw new Error('No such maintenance job.'); return r; }
  listMaint(opts: { includeInactive?: boolean; itemId?: string } = {}): MaintRow[] {
    const where: string[] = []; const args: string[] = [];
    if (!opts.includeInactive) where.push('active = 1');
    if (opts.itemId) { where.push('item_id = ?'); args.push(opts.itemId); }
    return this.d.db.prepare(`SELECT * FROM home_maintenance ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY (next_due IS NULL), next_due, title`).all(...args) as unknown as MaintRow[];
  }
  saveMaint(i: Record<string, unknown>, by: string, existingId?: string): { job: MaintRow; before: MaintRow | null } {
    const before = existingId ? this.getMaint(existingId) : null;
    const c = this.checkMaint(i, before ?? undefined);
    const now = this.now();
    if (before) {
      this.d.db.prepare('UPDATE home_maintenance SET item_id=?, title=?, cadence=?, last_done_on=?, next_due=?, lead_days=?, effort_min=?, who=?, contractor_id=?, hard=?, supply=?, notes=?, active=?, updated_at=? WHERE id=?')
        .run(c.itemId, c.title, JSON.stringify(c.cadence), c.lastDoneOn, c.nextDue, c.leadDays, c.effortMin, c.who, c.contractorId, c.hard ? 1 : 0, c.supply, c.notes, c.active ? 1 : 0, now, before.id);
      return { job: this.getMaint(before.id), before };
    }
    const id = this.id();
    this.d.db.prepare('INSERT INTO home_maintenance (id, item_id, title, cadence, last_done_on, next_due, lead_days, effort_min, who, contractor_id, hard, supply, notes, active, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, c.itemId, c.title, JSON.stringify(c.cadence), c.lastDoneOn, c.nextDue, c.leadDays, c.effortMin, c.who, c.contractorId, c.hard ? 1 : 0, c.supply, c.notes, c.active ? 1 : 0, by, now, now);
    return { job: this.getMaint(id), before: null };
  }
  dueState(next: string | null, lead: number): DueState {
    if (!next) return 'none';
    const t = this.today();
    return next < t ? 'overdue' : next <= addDays(t, lead) ? 'soon' : 'later';
  }
  presentMaintenance(m: MaintRow): Record<string, unknown> {
    const item = m.item_id ? this.row<ItemRow>('home_items', m.item_id) : null;
    const con = m.contractor_id ? this.row<ContractorRow>('home_contractors', m.contractor_id) : null;
    const c = JSON.parse(m.cadence) as Cadence;
    const days = m.next_due ? Math.round((Date.parse(m.next_due) - Date.parse(this.today())) / 86400_000) : null;
    return {
      jobId: m.id, title: m.title, item: item ? { itemId: item.id, name: item.name } : null, rhythm: cadenceWords(c), cadence: c, lastDone: m.last_done_on, nextDue: m.next_due, daysUntilDue: days,
      state: this.dueState(m.next_due, m.lead_days), who: m.who, contractor: con ? con.name : null, hard: Boolean(m.hard), supply: m.supply, effortMinutes: m.effort_min, leadDays: m.lead_days, active: Boolean(m.active),
      reminderOnYourList: this.linked.state(m.task_ref) === 'open', notes: m.notes,
    };
  }
  /** Record that a job was done and set the next date. Returns what was written so it can be undone. */
  async markDone(id: string, a: { doneOn?: string | null; summary?: string | null; contractorId?: string | null; costCents?: number | null; source: 'owner' | 'assistant' | 'task' }): Promise<{ job: MaintRow; record: ServiceRow; before: MaintRow; closedTask: string | null }> {
    const before = this.getMaint(id);
    const done = dateOrNull(a.doneOn, 'doneOn') ?? this.today();
    if (done > this.today()) throw new Error('A job cannot be done in the future.');
    const c = JSON.parse(before.cadence) as Cadence;
    const next = nextAfter(c, done);
    const now = this.now();
    const rid = this.id();
    const contractorId = a.contractorId ?? before.contractor_id ?? null;
    if (contractorId && !this.row('home_contractors', contractorId)) throw new Error('That contractor does not exist.');
    this.d.db.prepare('INSERT INTO home_service_records (id, item_id, maintenance_id, contractor_id, done_on, summary, cost_cents, source, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(rid, before.item_id, id, contractorId, done, text(a.summary, 300, 'The summary') ?? before.title, a.costCents ?? null, a.source, now);
    // the reminder for the date just finished is ticked off too, so the two lists never disagree
    const closedTask = a.source !== 'task' && (await this.linked.complete(before.task_ref)) ? before.task_ref : null;
    this.d.db.prepare('UPDATE home_maintenance SET last_done_on=?, next_due=?, task_ref=NULL, task_for_due=NULL, updated_at=? WHERE id=?').run(done, next, now, id);
    return { job: this.getMaint(id), record: this.row<ServiceRow>('home_service_records', rid)!, before, closedTask };
  }
  history(itemId: string | null, limit = 20): Record<string, unknown>[] {
    const rows = (itemId
      ? this.d.db.prepare('SELECT * FROM home_service_records WHERE item_id = ? ORDER BY done_on DESC, created_at DESC LIMIT ?').all(itemId, limit)
      : this.d.db.prepare('SELECT * FROM home_service_records ORDER BY done_on DESC, created_at DESC LIMIT ?').all(limit)) as unknown as ServiceRow[];
    return rows.map((r) => ({ on: r.done_on, what: r.summary, item: r.item_id ? this.row<ItemRow>('home_items', r.item_id)?.name ?? null : null, by: r.contractor_id ? this.row<ContractorRow>('home_contractors', r.contractor_id)?.name ?? null : 'you', cost: r.cost_cents != null ? Math.round(r.cost_cents) / 100 : null, source: r.source }));
  }

  // ---------- chores ----------
  checkChore(i: Record<string, unknown>, existing?: ChoreRow): { title: string; room: string | null; cadence: Cadence; assignedTo: string | null; minutes: number | null; nextDue: string | null; asTask: boolean; active: boolean; notes: string | null; lastDoneOn: string | null } {
    const title = i.title !== undefined ? text(i.title, 120, 'The title', true)! : existing?.title;
    if (!title) throw new Error('Give the chore a name, for example "Take out the bins".');
    const cadence = i.cadence !== undefined ? checkCadence(i.cadence, { weekdays: true }) : (JSON.parse(existing?.cadence ?? 'null') as Cadence | null);
    if (!cadence) throw new Error('Say how often, for example every week, or every Monday and Thursday.');
    const assignedTo = i.assignedTo !== undefined ? text(i.assignedTo, 60, 'The person') : existing?.assigned_to ?? null;
    if (assignedTo) {
      const names = this.household();
      if (names.length && !names.some((n) => n.toLowerCase() === assignedTo.toLowerCase())) throw new Error(`"${assignedTo}" is not in your household (${names.join(', ')}). Add them to the household list (Meals > Settings; every agent shares it) first, or leave the chore unassigned.`);
    }
    const minutes = i.minutes !== undefined ? (i.minutes as number | null) : existing?.minutes ?? null;
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > 600)) throw new Error('minutes must be a whole number from 1 to 600.');
    const lastDoneOn = i.lastDoneOn !== undefined ? dateOrNull(i.lastDoneOn, 'lastDoneOn') : existing?.last_done_on ?? null;
    let nextDue = i.nextDue !== undefined ? dateOrNull(i.nextDue, 'nextDue') : existing?.next_due ?? null;
    if (i.nextDue === undefined && (i.cadence !== undefined || !existing)) nextDue = lastDoneOn ? nextAfter(cadence, lastDoneOn) : 'weekdays' in cadence ? nextAfter(cadence, addDays(this.today(), -1)) : this.today();
    return {
      title, room: i.room !== undefined ? text(i.room, 60, 'The room') : existing?.room ?? null, cadence, assignedTo, minutes, nextDue, lastDoneOn,
      asTask: i.asTask !== undefined ? Boolean(i.asTask) : Boolean(existing?.as_task), active: i.active !== undefined ? Boolean(i.active) : existing ? Boolean(existing.active) : true, notes: i.notes !== undefined ? text(i.notes, 400, 'The notes') : existing?.notes ?? null,
    };
  }
  getChore(id: string): ChoreRow { const r = this.row<ChoreRow>('home_chores', id); if (!r) throw new Error('No such chore.'); return r; }
  listChores(opts: { includeInactive?: boolean; assignedTo?: string } = {}): ChoreRow[] {
    const where: string[] = []; const args: string[] = [];
    if (!opts.includeInactive) where.push('active = 1');
    if (opts.assignedTo) { where.push('LOWER(assigned_to) = LOWER(?)'); args.push(opts.assignedTo); }
    return this.d.db.prepare(`SELECT * FROM home_chores ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY (next_due IS NULL), next_due, title`).all(...args) as unknown as ChoreRow[];
  }
  saveChore(i: Record<string, unknown>, by: string, existingId?: string): { chore: ChoreRow; before: ChoreRow | null } {
    const before = existingId ? this.getChore(existingId) : null;
    const c = this.checkChore(i, before ?? undefined);
    const now = this.now();
    if (before) {
      this.d.db.prepare('UPDATE home_chores SET title=?, room=?, cadence=?, assigned_to=?, minutes=?, last_done_on=?, next_due=?, as_task=?, active=?, notes=?, updated_at=? WHERE id=?')
        .run(c.title, c.room, JSON.stringify(c.cadence), c.assignedTo, c.minutes, c.lastDoneOn, c.nextDue, c.asTask ? 1 : 0, c.active ? 1 : 0, c.notes, now, before.id);
      return { chore: this.getChore(before.id), before };
    }
    const id = this.id();
    this.d.db.prepare('INSERT INTO home_chores (id, title, room, cadence, assigned_to, minutes, last_done_on, next_due, as_task, active, notes, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, c.title, c.room, JSON.stringify(c.cadence), c.assignedTo, c.minutes, c.lastDoneOn, c.nextDue, c.asTask ? 1 : 0, c.active ? 1 : 0, c.notes, by, now, now);
    return { chore: this.getChore(id), before: null };
  }
  async choreDone(id: string, doneOn?: string | null): Promise<{ chore: ChoreRow; before: ChoreRow; closedTask: string | null }> {
    const before = this.getChore(id);
    const done = dateOrNull(doneOn, 'doneOn') ?? this.today();
    if (done > this.today()) throw new Error('A chore cannot be done in the future.');
    const next = nextAfter(JSON.parse(before.cadence) as Cadence, done);
    const closedTask = (await this.linked.complete(before.task_ref)) ? before.task_ref : null;
    this.d.db.prepare('UPDATE home_chores SET last_done_on=?, next_due=?, task_ref=NULL, task_for_due=NULL, updated_at=? WHERE id=?').run(done, next, this.now(), id);
    return { chore: this.getChore(id), before, closedTask };
  }
  presentChore(c: ChoreRow): Record<string, unknown> {
    const days = c.next_due ? Math.round((Date.parse(c.next_due) - Date.parse(this.today())) / 86400_000) : null;
    return { choreId: c.id, title: c.title, room: c.room, rhythm: cadenceWords(JSON.parse(c.cadence) as Cadence), cadence: JSON.parse(c.cadence), assignedTo: c.assigned_to, minutes: c.minutes, lastDone: c.last_done_on, nextDue: c.next_due, daysUntilDue: days, state: days === null ? 'none' : days < 0 ? 'overdue' : days === 0 ? 'today' : 'later', remindsThroughReminders: Boolean(c.as_task), active: Boolean(c.active), notes: c.notes };
  }

  // ---------- deliveries ----------
  checkDelivery(i: Record<string, unknown>, existing?: DeliveryRow): { what: string; carrier: string | null; expectedOn: string | null; expectedTo: string | null; status: DeliveryRow['status']; needsSomeone: boolean; notes: string | null } {
    const what = i.what !== undefined ? text(i.what, 120, 'What is coming', true)! : existing?.what;
    if (!what) throw new Error('Say what is coming, for example "Air filters from Amazon".');
    const expectedOn = i.expectedOn !== undefined ? dateOrNull(i.expectedOn, 'expectedOn') : existing?.expected_on ?? null;
    const expectedTo = i.expectedTo !== undefined ? dateOrNull(i.expectedTo, 'expectedTo') : existing?.expected_to ?? null;
    if (expectedTo && !expectedOn) throw new Error('Give the first day of the window too (expectedOn).');
    if (expectedOn && expectedTo && expectedTo < expectedOn) throw new Error('The end of the window must not be before its start.');
    const status = (i.status ?? existing?.status ?? 'expected') as DeliveryRow['status'];
    if (!DELIVERY_STATUSES.includes(status)) throw new Error(`status must be one of: ${DELIVERY_STATUSES.join(', ')}.`);
    return { what, carrier: i.carrier !== undefined ? text(i.carrier, 60, 'The carrier') : existing?.carrier ?? null, expectedOn, expectedTo, status, needsSomeone: i.needsSomeone !== undefined ? Boolean(i.needsSomeone) : Boolean(existing?.needs_someone), notes: i.notes !== undefined ? text(i.notes, 300, 'The notes') : existing?.notes ?? null };
  }
  getDelivery(id: string): DeliveryRow { const r = this.row<DeliveryRow>('home_deliveries', id); if (!r) throw new Error('No such delivery.'); return r; }
  listDeliveries(opts: { includeFinished?: boolean } = {}): DeliveryRow[] {
    return this.d.db.prepare(`SELECT * FROM home_deliveries ${opts.includeFinished ? '' : "WHERE status = 'expected'"} ORDER BY (expected_on IS NULL), expected_on, created_at`).all() as unknown as DeliveryRow[];
  }
  saveDelivery(i: Record<string, unknown>, by: string, extra: { source?: string; sourceRef?: string | null } = {}, existingId?: string): { delivery: DeliveryRow; before: DeliveryRow | null } {
    const before = existingId ? this.getDelivery(existingId) : null;
    const c = this.checkDelivery(i, before ?? undefined);
    const now = this.now();
    if (before) {
      this.d.db.prepare('UPDATE home_deliveries SET what=?, carrier=?, expected_on=?, expected_to=?, status=?, needs_someone=?, notes=?, updated_at=? WHERE id=?')
        .run(c.what, c.carrier, c.expectedOn, c.expectedTo, c.status, c.needsSomeone ? 1 : 0, c.notes, now, before.id);
      return { delivery: this.getDelivery(before.id), before };
    }
    const id = this.id();
    this.d.db.prepare('INSERT INTO home_deliveries (id, what, carrier, expected_on, expected_to, status, needs_someone, source, source_ref, notes, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, c.what, c.carrier, c.expectedOn, c.expectedTo, c.status, c.needsSomeone ? 1 : 0, extra.source ?? (by === 'owner' ? 'owner' : 'assistant'), extra.sourceRef ?? null, c.notes, now, now);
    return { delivery: this.getDelivery(id), before: null };
  }
  presentDelivery(d: DeliveryRow): Record<string, unknown> {
    const t = this.today();
    const end = d.expected_to ?? d.expected_on;
    const days = d.expected_on ? Math.round((Date.parse(d.expected_on) - Date.parse(t)) / 86400_000) : null;
    return { deliveryId: d.id, what: d.what, carrier: d.carrier, expectedOn: d.expected_on, expectedTo: d.expected_to, status: d.status, needsSomeone: Boolean(d.needs_someone), daysUntil: days, late: d.status === 'expected' && end !== null && end < t, source: d.source, notes: d.notes };
  }

  // ---------- contractors ----------
  checkContractor(i: Record<string, unknown>, existing?: ContractorRow): { name: string; trade: string | null; phone: string | null; email: string | null; rating: number | null; notes: string | null } {
    const name = i.name !== undefined ? text(i.name, 100, 'The name', true)! : existing?.name;
    if (!name) throw new Error('Give the contractor a name.');
    const rating = i.rating !== undefined ? (i.rating as number | null) : existing?.rating ?? null;
    if (rating !== null && (!Number.isInteger(rating) || rating < 1 || rating > 5)) throw new Error('rating must be a whole number from 1 to 5.');
    const email = i.email !== undefined ? text(i.email, 120, 'The email') : existing?.email ?? null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('That email address does not look right.');
    return { name, trade: i.trade !== undefined ? text(i.trade, 60, 'The trade') : existing?.trade ?? null, phone: i.phone !== undefined ? text(i.phone, 40, 'The phone number') : existing?.phone ?? null, email, rating, notes: i.notes !== undefined ? text(i.notes, 400, 'The notes') : existing?.notes ?? null };
  }
  getContractor(id: string): ContractorRow { const r = this.row<ContractorRow>('home_contractors', id); if (!r) throw new Error('No such contractor.'); return r; }
  listContractors(): ContractorRow[] { return this.d.db.prepare('SELECT * FROM home_contractors ORDER BY name').all() as unknown as ContractorRow[]; }
  saveContractor(i: Record<string, unknown>, existingId?: string): { contractor: ContractorRow; before: ContractorRow | null } {
    const before = existingId ? this.getContractor(existingId) : null;
    const c = this.checkContractor(i, before ?? undefined);
    const now = this.now();
    if (before) {
      this.d.db.prepare('UPDATE home_contractors SET name=?, trade=?, phone=?, email=?, rating=?, notes=?, updated_at=? WHERE id=?').run(c.name, c.trade, c.phone, c.email, c.rating, c.notes, now, before.id);
      return { contractor: this.getContractor(before.id), before };
    }
    const id = this.id();
    this.d.db.prepare('INSERT INTO home_contractors (id, name, trade, phone, email, rating, notes, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)').run(id, c.name, c.trade, c.phone, c.email, c.rating, c.notes, now, now);
    return { contractor: this.getContractor(id), before: null };
  }
  presentContractor(c: ContractorRow): Record<string, unknown> {
    const last = this.d.db.prepare('SELECT done_on, summary FROM home_service_records WHERE contractor_id = ? ORDER BY done_on DESC LIMIT 1').get(c.id) as { done_on: string; summary: string } | undefined;
    const jobs = (this.d.db.prepare('SELECT COUNT(*) AS n FROM home_service_records WHERE contractor_id = ?').get(c.id) as { n: number }).n;
    return { contractorId: c.id, name: c.name, trade: c.trade, phone: c.phone, email: c.email, rating: c.rating, notes: c.notes, jobsDone: jobs, lastUsed: last?.done_on ?? null, lastJob: last?.summary ?? null };
  }
  deleteContractor(id: string): void {
    this.d.db.prepare('UPDATE home_maintenance SET contractor_id = NULL WHERE contractor_id = ?').run(id);
    this.d.db.prepare('UPDATE home_service_records SET contractor_id = NULL WHERE contractor_id = ?').run(id);
    this.d.db.prepare('DELETE FROM home_contractors WHERE id = ?').run(id);
  }

  // ---------- the whole picture ----------
  /** What needs attention in the next `days`, with everything that is overdue. */
  overview(days = 14): Record<string, unknown> {
    const t = this.today();
    const end = addDays(t, days);
    const maint = this.listMaint().filter((m) => m.next_due && m.next_due <= end);
    const chores = this.listChores().filter((c) => c.next_due && c.next_due <= end);
    const deliveries = this.listDeliveries().filter((d) => (d.expected_to ?? d.expected_on ?? '9999') <= end || (d.expected_on ?? '9999') <= end);
    return {
      today: t, throughDate: end,
      overdue: maint.filter((m) => m.next_due! < t).map((m) => this.presentMaintenance(m)),
      comingUp: maint.filter((m) => m.next_due! >= t).map((m) => this.presentMaintenance(m)),
      chores: chores.map((c) => this.presentChore(c)),
      deliveries: deliveries.map((d) => this.presentDelivery(d)),
      counts: { items: this.listItems().length, maintenanceJobs: this.listMaint().length, chores: this.listChores().length, contractors: this.listContractors().length },
      supplies: this.supplies(days + 14),
    };
  }

  /** Things a job needs that have to be bought, soonest first. */
  supplies(withinDays = 28): { supply: string; forJob: string; dueOn: string; jobId: string }[] {
    const end = addDays(this.today(), withinDays);
    return this.listMaint().filter((m) => m.supply && m.next_due && m.next_due <= end).map((m) => ({ supply: m.supply!, forJob: m.title, dueOn: m.next_due!, jobId: m.id }));
  }

  /**
   * What falls due at home while you are away: the handshake with Travel. Returns plain facts (titles, dates, counts), nothing private.
   * Jobs that need a person at home, deliveries that need someone, and anything that cannot wait are marked so a trip can plan around them.
   */
  awayImpact(from: string, to: string): { from: string; to: string; maintenance: { title: string; dueOn: string; hard: boolean; who: string }[]; overdueNow: number; deliveries: { what: string; expectedOn: string | null; needsSomeone: boolean }[]; chores: number; suggestions: string[] } {
    const t = this.today();
    const maint = this.listMaint().filter((m) => m.next_due && m.next_due <= to);
    const inside = maint.filter((m) => m.next_due! >= from).map((m) => ({ title: m.title, dueOn: m.next_due!, hard: Boolean(m.hard), who: m.who }));
    const overdueNow = maint.filter((m) => m.next_due! < from && m.next_due! <= t).length;
    const deliveries = this.listDeliveries().filter((d) => { const a = d.expected_on, b = d.expected_to ?? d.expected_on; return a && b && a <= to && b >= from; })
      .map((d) => ({ what: d.what, expectedOn: d.expected_on, needsSomeone: Boolean(d.needs_someone) }));
    const choreCount = this.listChores().filter((c) => c.next_due && c.next_due >= from && c.next_due <= to).length;
    const suggestions: string[] = [];
    if (overdueNow) suggestions.push(`${overdueNow} home job${overdueNow === 1 ? ' is' : 's are'} already overdue; do ${overdueNow === 1 ? 'it' : 'them'} before you leave if you can.`);
    const beforeLeaving = maint.filter((m) => m.next_due! >= from && m.next_due! <= addDays(from, 3) && m.who !== 'contractor');
    if (beforeLeaving.length) suggestions.push(`${beforeLeaving.map((m) => `"${m.title}"`).join(', ')} come${beforeLeaving.length === 1 ? 's' : ''} due right at the start of the trip; consider doing ${beforeLeaving.length === 1 ? 'it' : 'them'} just before you go.`);
    const need = deliveries.filter((d) => d.needsSomeone);
    if (need.length) suggestions.push(`${need.map((d) => `"${d.what}"`).join(', ')} need${need.length === 1 ? 's' : ''} someone at home while you are away.`);
    else if (deliveries.length) suggestions.push(`${deliveries.length} deliver${deliveries.length === 1 ? 'y is' : 'ies are'} expected while you are away; a package left outside can be a risk.`);
    if (choreCount) suggestions.push(`${choreCount} chore${choreCount === 1 ? ' falls' : 's fall'} due while you are gone; someone else could cover ${choreCount === 1 ? 'it' : 'them'}.`);
    return { from, to, maintenance: inside, overdueNow, deliveries, chores: choreCount, suggestions };
  }

  // ---------- reminders (the handshake with the Schedule agent) ----------
  /** Jobs and chores that need a reminder made now: due within their lead time, none made yet for that date. */
  tasksNeeded(horizonDays = 14): { kind: 'maintenance' | 'chore'; id: string; title: string; due: string; hard: boolean; effortMin: number | null }[] {
    const t = this.today();
    const out: { kind: 'maintenance' | 'chore'; id: string; title: string; due: string; hard: boolean; effortMin: number | null }[] = [];
    for (const m of this.listMaint()) {
      if (!m.next_due) continue;
      if (m.next_due > addDays(t, Math.min(Math.max(m.lead_days, 0), horizonDays))) continue;
      if (m.task_for_due === m.next_due) continue; // one reminder per due date: made already, finished, or deleted on purpose
      out.push({ kind: 'maintenance', id: m.id, title: m.title, due: m.next_due, hard: Boolean(m.hard), effortMin: m.effort_min });
    }
    for (const c of this.listChores()) {
      if (!c.as_task || !c.next_due) continue;
      if (c.next_due > addDays(t, 1)) continue;
      if (c.task_for_due === c.next_due) continue;
      out.push({ kind: 'chore', id: c.id, title: c.title, due: c.next_due, hard: false, effortMin: c.minutes });
    }
    return out;
  }

  /** Make the reminders. Safe to repeat: a reminder is made once per due date. Returns what was made and the earlier state, for undo. */
  async makeTasks(horizonDays = 14): Promise<{ made: { kind: string; id: string; title: string; due: string; taskId: string }[]; before: { table: HomeTable; row: Record<string, unknown> }[] }> {
    const made: { kind: string; id: string; title: string; due: string; taskId: string }[] = [];
    const before: { table: HomeTable; row: Record<string, unknown> }[] = [];
    for (const n of this.tasksNeeded(horizonDays)) {
      const table: HomeTable = n.kind === 'maintenance' ? 'home_maintenance' : 'home_chores';
      const row = this.row<Record<string, unknown>>(table, n.id)!;
      const item = n.kind === 'maintenance' && row.item_id ? this.row<ItemRow>('home_items', row.item_id as string)?.name : null;
      const task = await this.linked.create({ title: `Home: ${n.title}${item ? ` (${item})` : ''}`, dueDate: n.due, hard: n.hard, area: 'home', effortMin: n.effortMin, originRef: `home:${n.kind}:${n.id}`, key: `home:${n.kind}:${n.id}:${n.due}` });
      before.push({ table, row });
      this.d.db.prepare(`UPDATE ${table} SET task_ref = ?, task_for_due = ?, updated_at = ? WHERE id = ?`).run(task.id, n.due, this.now(), n.id);
      made.push({ kind: n.kind, id: n.id, title: n.title, due: n.due, taskId: task.id });
    }
    if (made.length) recordHandshake(this.d.db, this.d.clock, 'home.tasks', `Made ${made.length} Reminders task${made.length === 1 ? '' : 's'} for home jobs coming due.`, { count: made.length });
    return { made, before };
  }

  /** Reverse makeTasks: delete the reminders it made and put the rows back. */
  async unmakeTasks(made: { taskId: string }[], before: { table: HomeTable; row: Record<string, unknown> }[]): Promise<void> {
    for (const m of made) await this.linked.remove(m.taskId);
    for (const b of before) this.restoreRows(b.table, [b.row]);
  }

  /**
   * Notice reminders that were finished (here or on the phone). A finished home reminder records the service and moves the job on;
   * a deleted one is just forgotten until the next due date. Returns how many were settled.
   */
  async settleTasks(): Promise<{ maintenance: number; chores: number }> {
    let maintenance = 0, chores = 0;
    for (const m of this.d.db.prepare('SELECT * FROM home_maintenance WHERE task_ref IS NOT NULL').all() as unknown as MaintRow[]) {
      const st = this.linked.state(m.task_ref);
      if (st === 'done') {
        await this.markDone(m.id, { doneOn: this.notAfterToday(this.linked.doneOn(m.task_ref!)), source: 'task', summary: m.title });
        recordHandshake(this.d.db, this.d.clock, 'tasks.home_done', `"${m.title}" was ticked off in Reminders; recorded it and set the next date.`);
        maintenance++;
      }
    }
    for (const c of this.d.db.prepare('SELECT * FROM home_chores WHERE task_ref IS NOT NULL').all() as unknown as ChoreRow[]) {
      if (this.linked.state(c.task_ref) === 'done') {
        const done = this.notAfterToday(this.linked.doneOn(c.task_ref!));
        const next = nextAfter(JSON.parse(c.cadence) as Cadence, done);
        this.d.db.prepare('UPDATE home_chores SET last_done_on=?, next_due=?, task_ref=NULL, task_for_due=NULL, updated_at=? WHERE id=?').run(done, next, this.now(), c.id);
        recordHandshake(this.d.db, this.d.clock, 'tasks.home_done', `The chore "${c.title}" was ticked off in Reminders; set the next date.`);
        chores++;
      }
    }
    return { maintenance, chores };
  }

  /** A tick can arrive stamped a moment ahead of this Mac's clock; a job is never recorded as done in the future. */
  private notAfterToday(d: string): string { return d > this.today() ? this.today() : d; }

  /** A short factual line for the assistant's prompt. */
  summaryLine(): string {
    const o = this.overview(14) as { overdue: unknown[]; comingUp: unknown[]; chores: unknown[]; deliveries: unknown[]; counts: { items: number; maintenanceJobs: number; chores: number; contractors: number } };
    return `${o.counts.items} items, ${o.counts.maintenanceJobs} maintenance jobs, ${o.counts.chores} chores, ${o.counts.contractors} contractors. Next 14 days: ${o.overdue.length} overdue, ${o.comingUp.length} coming up, ${o.chores.length} chores due, ${o.deliveries.length} deliveries expected.`;
  }
}
