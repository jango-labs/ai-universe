import type { ToolEnv, ToolRegistry } from '../../core/permissions/registry.ts';
import { recordHandshake } from '../../core/handshake.ts';
import type { EmailService } from '../email/service.ts';
import { HomeService, cadenceWords, type Cadence, type ChoreRow, type ContractorRow, type DeliveryRow, type HomeTable, type ItemRow, type MaintRow } from './service.ts';

const hm = (e: ToolEnv): HomeService => e.home as HomeService;

function unknownFields(a: object, allowed: string[], extra: string[] = []): string | null {
  for (const k of Object.keys(a)) if (!allowed.includes(k) && !extra.includes(k)) return `Unknown field "${k}".`;
  return null;
}
const attempt = (f: () => unknown): string | null => { try { f(); return null; } catch (x) { return (x as Error).message; } };
const dollars = (v: unknown): number | null => (v === undefined || v === null ? null : Math.round(Number(v) * 100));

const ITEM_FIELDS = ['name', 'kind', 'room', 'make', 'model', 'serial', 'purchasedOn', 'installedOn', 'status', 'knowledgeRef', 'notes'];
const MAINT_FIELDS = ['itemId', 'title', 'cadence', 'lastDoneOn', 'nextDue', 'leadDays', 'effortMinutes', 'who', 'contractorId', 'hard', 'supply', 'notes', 'active'];
const CHORE_FIELDS = ['title', 'room', 'cadence', 'assignedTo', 'minutes', 'lastDoneOn', 'nextDue', 'asTask', 'active', 'notes'];
const DELIVERY_FIELDS = ['what', 'carrier', 'expectedOn', 'expectedTo', 'status', 'needsSomeone', 'notes'];
const CONTRACTOR_FIELDS = ['name', 'trade', 'phone', 'email', 'rating', 'notes'];

/** Record exactly how to reverse a change (the saved copy lives in the undo store). */
const undoWith = (e: ToolEnv, plan: Parameters<HomeService['applyUndo']>[0]): { homeUndo: { stash: string } } => ({ homeUndo: { stash: hm(e).keep(plan) } });

export function registerHomeTools(registry: ToolRegistry): void {
  // ---------- reading ----------
  registry.register<{ days?: number }>({
    name: 'home_overview',
    description: 'What needs attention at home: overdue maintenance, jobs coming up, chores due, deliveries expected, and supplies to buy, for the next N days (default 14).',
    permClass: 'READ',
    validate: (a) => unknownFields(a, ['days']) ?? (a.days !== undefined && !(Number.isInteger(a.days) && a.days >= 1 && a.days <= 120) ? 'days must be a whole number from 1 to 120.' : null),
    handler: (a, _c, e) => ({ result: hm(e).overview(a.days ?? 14), accessed: [{ source: 'home', count: 1 }] }),
  });

  registry.register<{ includeRetired?: boolean }>({
    name: 'home_items_list',
    description: 'The things in and around the house that you look after (appliances, systems, structure, outdoor), with their next maintenance job.',
    permClass: 'READ',
    handler: (a, _c, e) => { const items = hm(e).listItems(Boolean(a.includeRetired)).map((i) => hm(e).presentItem(i)); return { result: { items, count: items.length }, accessed: [{ source: 'home_items', count: items.length }] }; },
  });

  registry.register<{ itemId: string }>({
    name: 'home_item_get',
    description: 'One item in full: its make and model, age, maintenance jobs, what has been done to it, and the warranty, manual and receipts Personal Admin keeps for it.',
    permClass: 'READ',
    validate: (a, e) => (a.itemId ? attempt(() => hm(e).getItem(a.itemId)) : 'itemId is required.'),
    handler: (a, _c, e) => ({ result: hm(e).presentItem(hm(e).getItem(a.itemId), true), accessed: [{ source: 'home_items', count: 1 }] }),
  });

  registry.register<{ includeInactive?: boolean; itemId?: string }>({
    name: 'home_maintenance_list',
    description: 'Repeating maintenance jobs with how often, when last done, when next due and whether they are overdue. Soonest first.',
    permClass: 'READ',
    handler: (a, _c, e) => { const jobs = hm(e).listMaint({ includeInactive: Boolean(a.includeInactive), itemId: a.itemId }).map((m) => hm(e).presentMaintenance(m)); return { result: { jobs, count: jobs.length, today: hm(e).today() }, accessed: [{ source: 'home_maintenance', count: jobs.length }] }; },
  });

  registry.register<{ assignedTo?: string; includeInactive?: boolean }>({
    name: 'home_chores_list',
    description: 'Household chores with how often, who does them, and when each is next due.',
    permClass: 'READ',
    handler: (a, _c, e) => { const chores = hm(e).listChores({ assignedTo: a.assignedTo, includeInactive: Boolean(a.includeInactive) }).map((c) => hm(e).presentChore(c)); return { result: { chores, count: chores.length, today: hm(e).today(), household: hm(e).household() }, accessed: [{ source: 'home_chores', count: chores.length }] }; },
  });

  registry.register<{ includeFinished?: boolean }>({
    name: 'home_deliveries_list',
    description: 'Deliveries you are expecting (and, if asked, those that arrived, were missed or were cancelled).',
    permClass: 'READ',
    handler: (a, _c, e) => { const rows = hm(e).listDeliveries({ includeFinished: Boolean(a.includeFinished) }).map((d) => hm(e).presentDelivery(d)); return { result: { deliveries: rows, count: rows.length, today: hm(e).today() }, accessed: [{ source: 'home_deliveries', count: rows.length }] }; },
  });

  registry.register<Record<string, never>>({
    name: 'home_contractors_list',
    description: 'The tradespeople and services you use, with what they do, how you rate them, and when you last used them.',
    permClass: 'READ',
    handler: (_a, _c, e) => { const rows = hm(e).listContractors().map((c) => hm(e).presentContractor(c)); return { result: { contractors: rows, count: rows.length }, accessed: [{ source: 'home_contractors', count: rows.length }] }; },
  });

  registry.register<{ itemId?: string; limit?: number }>({
    name: 'home_service_history',
    description: 'What has been done at home, newest first: the date, the job, who did it and (if you noted it) what it cost. Pass itemId for one item.',
    permClass: 'READ',
    validate: (a, e) => (a.itemId ? attempt(() => hm(e).getItem(a.itemId!)) : null),
    handler: (a, _c, e) => { const history = hm(e).history(a.itemId ?? null, Math.min(Math.max(a.limit ?? 20, 1), 100)); return { result: { history, count: history.length }, accessed: [{ source: 'home_service_records', count: history.length }] }; },
  });

  registry.register<{ from: string; to: string }>({
    name: 'home_away_impact',
    description: 'What falls due at home between two dates (for example while you are travelling): maintenance, deliveries, chores, and what to do about each. Reads only.',
    permClass: 'READ',
    validate: (a) => unknownFields(a, ['from', 'to']) ?? (!/^\d{4}-\d{2}-\d{2}$/.test(a.from ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(a.to ?? '') ? 'from and to must be dates like 2026-11-01.' : a.to < a.from ? 'to must not be before from.' : null),
    handler: (a, _c, e) => ({ result: hm(e).awayImpact(a.from, a.to), accessed: [{ source: 'home', count: 1 }] }),
  });

  registry.register<{ reviewItemId: string }>({
    name: 'home_import_from_review',
    description: 'Turn a delivery or repair email held in the Review Queue into a DRAFT delivery with what is missing listed. Changes nothing. The text came from an email: check it against the order.',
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
      if (!/\b(deliver\w*|ship\w*|package|parcel|arriv\w*|order|tracking|install\w*|repair\w*|technician|plumb\w*|electric\w*|hvac|appliance)\b/.test(text)) throw new Error('That item does not look like a delivery or a repair visit.');
      const draft = { what: f.title.slice(0, 120), ...(f.date ? { expectedOn: f.date } : {}), carrier: /\b(ups|fedex|usps|dhl|amazon)\b/.exec(text)?.[1]?.toUpperCase() ?? null };
      const missing = f.date ? [] : ['the expected date'];
      recordHandshake(e.db, e.clock, 'home.review', 'Read a delivery or repair email from the Review Queue as a draft delivery.');
      return { result: { draft, missing, sourceRef: `review_queue:${it.id}`, evidence: f.evidence.slice(0, 200), notice: 'Derived from an email: third-party data. Confirm the details with the owner before adding.' }, accessed: [{ source: 'review_queue', count: 1 }] };
    },
  });

  // ---------- items ----------
  interface ItemArgs { itemId?: string; name?: string; kind?: string; room?: string | null; make?: string | null; model?: string | null; serial?: string | null; purchasedOn?: string | null; installedOn?: string | null; status?: string; knowledgeRef?: string | null; notes?: string | null }
  registry.register<ItemArgs>({
    name: 'home_item_save',
    description: 'Add something you look after at home (an appliance, a system like the furnace, part of the house, something outdoor) or change one (pass itemId). Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => unknownFields(a, ITEM_FIELDS, ['itemId']) ?? (a.itemId ? attempt(() => hm(e).checkItem(a as never, hm(e).getItem(a.itemId))) : attempt(() => hm(e).checkItem(a as never))),
    describe: (a, e) => {
      if (a.itemId) { const it = hm(e).getItem(a.itemId); const { itemId: _i, ...rest } = a; return { human: `Change "${it.name}" in your home list: ${Object.keys(rest).join(', ')}. Nothing else is affected.`, affectedParties: [], undoable: true }; }
      const c = hm(e).checkItem(a as never);
      return { human: `Add "${c.name}" (${c.kind}${c.room ? `, ${c.room}` : ''}${c.make ? `, ${c.make}${c.model ? ` ${c.model}` : ''}` : ''}) to the things you look after at home. Nobody is contacted.`, affectedParties: [], undoable: true };
    },
    auditView: (a) => ({ itemId: a.itemId, name: a.name, kind: a.kind }),
    handler: (a, ctx, e) => {
      const { itemId, ...rest } = a;
      const r = hm(e).saveItem(rest, ctx.agent === 'home' ? 'assistant' : 'owner', itemId);
      return { result: { item: hm(e).presentItem(r.item), next: 'Add its maintenance jobs with home_maintenance_save, and its warranty with Personal Admin.' }, target: [r.item.id], undoInfo: undoWith(e, r.before ? { restore: [{ table: 'home_items', rows: [r.before as never] }] } : { remove: [{ table: 'home_items', ids: [r.item.id] }] }) };
    },
  });

  registry.register<{ itemId: string }>({
    name: 'home_item_delete',
    description: 'Remove an item and its maintenance jobs from your home list (what was done to it is kept). Always asks first.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => (a.itemId ? attempt(() => hm(e).getItem(a.itemId)) : 'itemId is required.'),
    describe: (a, e) => { const b = hm(e).itemBundle(a.itemId); return { human: `Delete "${b.item.name}" and its ${b.maintenance.length} maintenance job${b.maintenance.length === 1 ? '' : 's'} from your home list. What was done to it stays in the history. Paperwork in Personal Admin is not touched.`, affectedParties: [], undoable: true }; },
    handler: (a, _c, e) => {
      const b = hm(e).itemBundle(a.itemId);
      const plan = { restore: [{ table: 'home_items' as HomeTable, rows: [b.item as never] }, { table: 'home_maintenance' as HomeTable, rows: b.maintenance as never }, { table: 'home_service_records' as HomeTable, rows: b.service as never }] };
      const undo = undoWith(e, plan);
      hm(e).deleteItem(a.itemId);
      return { result: { deleted: b.item.name }, target: [a.itemId], undoInfo: undo };
    },
  });

  // ---------- maintenance ----------
  interface MaintArgs { jobId?: string; itemId?: string | null; title?: string; cadence?: Cadence; lastDoneOn?: string | null; nextDue?: string | null; leadDays?: number; effortMinutes?: number | null; who?: string; contractorId?: string | null; hard?: boolean; supply?: string | null; notes?: string | null; active?: boolean }
  registry.register<MaintArgs>({
    name: 'home_maintenance_save',
    description: 'Add a repeating maintenance job (for example "Replace the HVAC filter" every 3 months, or "Service the furnace" each October) or change one (pass jobId). Ask when it was last done if you do not know; otherwise the first due date is worked out from today. Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => unknownFields(a, MAINT_FIELDS, ['jobId']) ?? (a.jobId ? attempt(() => hm(e).checkMaint(a as never, hm(e).getMaint(a.jobId))) : attempt(() => hm(e).checkMaint(a as never))),
    describe: (a, e) => {
      if (a.jobId) { const m = hm(e).getMaint(a.jobId); const { jobId: _i, ...rest } = a; return { human: `Change the job "${m.title}": ${Object.keys(rest).join(', ')}. No reminder is created by this.`, affectedParties: [], undoable: true }; }
      const c = hm(e).checkMaint(a as never);
      return { human: `Add the home job "${c.title}": ${cadenceWords(c.cadence).toLowerCase()}, next due ${c.nextDue ?? 'not set'}${c.who === 'contractor' ? ', done by a contractor' : ''}${c.hard ? ', marked as important' : ''}. You get a reminder ${c.leadDays} days before it is due (once you approve making reminders). Nobody is contacted.`, affectedParties: [], undoable: true };
    },
    auditView: (a) => ({ jobId: a.jobId, title: a.title }),
    handler: (a, ctx, e) => {
      const { jobId, effortMinutes, ...rest } = a;
      const r = hm(e).saveMaint({ ...rest, ...(effortMinutes !== undefined ? { effortMinutes } : {}) }, ctx.agent === 'home' ? 'assistant' : 'owner', jobId);
      return { result: { job: hm(e).presentMaintenance(r.job), next: 'To get a reminder on your list when it is coming due, use home_tasks_sync.' }, target: [r.job.id], undoInfo: undoWith(e, r.before ? { restore: [{ table: 'home_maintenance', rows: [r.before as never] }] } : { remove: [{ table: 'home_maintenance', ids: [r.job.id] }] }) };
    },
  });

  registry.register<{ jobId: string; doneOn?: string; summary?: string; contractorId?: string; cost?: number }>({
    name: 'home_maintenance_done',
    description: 'Record that a maintenance job was done (today unless doneOn is given), note who did it and what it cost if you know, and set the next due date. If a reminder is open for it, that is ticked off too. Needs your approval.',
    permClass: 'CONFIRM',
    standingEligible: true,
    validate: (a, e) => unknownFields(a, ['jobId', 'doneOn', 'summary', 'contractorId', 'cost']) ?? (a.jobId ? attempt(() => { hm(e).getMaint(a.jobId); if (a.cost !== undefined && !(Number.isFinite(a.cost) && a.cost >= 0 && a.cost <= 1_000_000)) throw new Error('cost must be a number of dollars from 0 to 1,000,000.'); if (a.doneOn && (!/^\d{4}-\d{2}-\d{2}$/.test(a.doneOn) || a.doneOn > hm(e).today())) throw new Error('doneOn must be a date like 2026-10-12, not in the future.'); }) : 'jobId is required.'),
    describe: (a, e) => { const m = hm(e).getMaint(a.jobId); return { human: `Record "${m.title}" as done${a.doneOn ? ` on ${a.doneOn}` : ' today'} and move its next due date on.${a.cost !== undefined ? ` Cost noted: $${a.cost}.` : ''} Nobody is contacted.`, affectedParties: [], undoable: true }; },
    scopeFacts: () => ({ action: 'maintenance_done' }),
    auditView: (a) => ({ jobId: a.jobId }),
    handler: async (a, ctx, e) => {
      const r = await hm(e).markDone(a.jobId, { doneOn: a.doneOn, summary: a.summary, contractorId: a.contractorId, costCents: dollars(a.cost), source: ctx.agent === 'home' ? 'assistant' : 'owner' });
      return { result: { job: hm(e).presentMaintenance(r.job), recorded: r.record.summary }, target: [r.job.id], undoInfo: undoWith(e, { remove: [{ table: 'home_service_records', ids: [r.record.id] }], restore: [{ table: 'home_maintenance', rows: [r.before as never] }], reopen: r.closedTask ? [r.closedTask] : [] }) };
    },
  });

  registry.register<{ jobId: string }>({
    name: 'home_maintenance_delete',
    description: 'Remove a maintenance job (its history is kept). Always asks first.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => (a.jobId ? attempt(() => hm(e).getMaint(a.jobId)) : 'jobId is required.'),
    describe: (a, e) => ({ human: `Delete the home job "${hm(e).getMaint(a.jobId).title}". What was done in the past stays in the history.`, affectedParties: [], undoable: true }),
    handler: (a, _c, e) => {
      const m = hm(e).getMaint(a.jobId);
      const undo = undoWith(e, { restore: [{ table: 'home_maintenance', rows: [m as never] }] });
      hm(e).deleteRows('home_maintenance', [a.jobId]);
      return { result: { deleted: m.title }, target: [a.jobId], undoInfo: undo };
    },
  });

  // ---------- chores ----------
  interface ChoreArgs { choreId?: string; title?: string; room?: string | null; cadence?: Cadence; assignedTo?: string | null; minutes?: number | null; lastDoneOn?: string | null; nextDue?: string | null; asTask?: boolean; active?: boolean; notes?: string | null }
  registry.register<ChoreArgs>({
    name: 'home_chore_save',
    description: 'Add a household chore (for example "Take out the bins" every Monday and Thursday, assigned to someone in your household) or change one (pass choreId). Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => unknownFields(a, CHORE_FIELDS, ['choreId']) ?? (a.choreId ? attempt(() => hm(e).checkChore(a as never, hm(e).getChore(a.choreId))) : attempt(() => hm(e).checkChore(a as never))),
    describe: (a, e) => {
      if (a.choreId) { const c = hm(e).getChore(a.choreId); const { choreId: _i, ...rest } = a; return { human: `Change the chore "${c.title}": ${Object.keys(rest).join(', ')}.`, affectedParties: a.assignedTo ? [a.assignedTo] : [], undoable: true }; }
      const c = hm(e).checkChore(a as never);
      return { human: `Add the chore "${c.title}": ${cadenceWords(c.cadence).toLowerCase()}${c.assignedTo ? `, for ${c.assignedTo}` : ''}, next due ${c.nextDue}. ${c.asTask ? 'It also reminds you through Reminders. ' : ''}Nobody is told.`, affectedParties: c.assignedTo ? [c.assignedTo] : [], undoable: true };
    },
    auditView: (a) => ({ choreId: a.choreId, title: a.title }),
    handler: (a, ctx, e) => {
      const { choreId, ...rest } = a;
      const r = hm(e).saveChore(rest, ctx.agent === 'home' ? 'assistant' : 'owner', choreId);
      return { result: { chore: hm(e).presentChore(r.chore) }, target: [r.chore.id], undoInfo: undoWith(e, r.before ? { restore: [{ table: 'home_chores', rows: [r.before as never] }] } : { remove: [{ table: 'home_chores', ids: [r.chore.id] }] }) };
    },
  });

  registry.register<{ choreId: string; doneOn?: string }>({
    name: 'home_chore_done',
    description: 'Record that a chore was done (today unless doneOn is given) and set the next time. Needs your approval.',
    permClass: 'CONFIRM',
    standingEligible: true,
    validate: (a, e) => unknownFields(a, ['choreId', 'doneOn']) ?? (a.choreId ? attempt(() => { hm(e).getChore(a.choreId); if (a.doneOn && (!/^\d{4}-\d{2}-\d{2}$/.test(a.doneOn) || a.doneOn > hm(e).today())) throw new Error('doneOn must be a date like 2026-10-12, not in the future.'); }) : 'choreId is required.'),
    describe: (a, e) => ({ human: `Record the chore "${hm(e).getChore(a.choreId).title}" as done${a.doneOn ? ` on ${a.doneOn}` : ' today'} and set when it is next due.`, affectedParties: [], undoable: true }),
    scopeFacts: () => ({ action: 'chore_done' }),
    auditView: (a) => ({ choreId: a.choreId }),
    handler: async (a, _c, e) => {
      const r = await hm(e).choreDone(a.choreId, a.doneOn);
      return { result: { chore: hm(e).presentChore(r.chore) }, target: [r.chore.id], undoInfo: undoWith(e, { restore: [{ table: 'home_chores', rows: [r.before as never] }], reopen: r.closedTask ? [r.closedTask] : [] }) };
    },
  });

  registry.register<{ choreId: string }>({
    name: 'home_chore_delete',
    description: 'Remove a chore. Always asks first.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => (a.choreId ? attempt(() => hm(e).getChore(a.choreId)) : 'choreId is required.'),
    describe: (a, e) => ({ human: `Delete the chore "${hm(e).getChore(a.choreId).title}".`, affectedParties: [], undoable: true }),
    handler: (a, _c, e) => {
      const c = hm(e).getChore(a.choreId);
      const undo = undoWith(e, { restore: [{ table: 'home_chores', rows: [c as never] }] });
      hm(e).deleteRows('home_chores', [a.choreId]);
      return { result: { deleted: c.title }, target: [a.choreId], undoInfo: undo };
    },
  });

  // ---------- deliveries ----------
  interface DeliveryArgs { deliveryId?: string; what?: string; carrier?: string | null; expectedOn?: string | null; expectedTo?: string | null; status?: string; needsSomeone?: boolean; notes?: string | null; sourceRef?: string }
  registry.register<DeliveryArgs>({
    name: 'home_delivery_save',
    description: 'Note a delivery you are expecting (or a repair visit), or change one (pass deliveryId): mark it arrived, missed or cancelled. Needs your approval. Do not put tracking numbers in it.',
    permClass: 'CONFIRM',
    validate: (a, e) => unknownFields(a, DELIVERY_FIELDS, ['deliveryId', 'sourceRef']) ?? (a.sourceRef !== undefined && !/^review_queue:[0-9a-f-]{36}$/.test(a.sourceRef) ? 'sourceRef must look like review_queue:<id>.' : a.deliveryId ? attempt(() => hm(e).checkDelivery(a as never, hm(e).getDelivery(a.deliveryId))) : attempt(() => hm(e).checkDelivery(a as never))),
    describe: (a, e) => {
      if (a.deliveryId) { const d = hm(e).getDelivery(a.deliveryId); const { deliveryId: _i, sourceRef: _s, ...rest } = a; return { human: `Change the delivery "${d.what}": ${Object.keys(rest).join(', ')}.`, affectedParties: [], undoable: true }; }
      const c = hm(e).checkDelivery(a as never);
      return { human: `Note a delivery: "${c.what}"${c.expectedOn ? `, expected ${c.expectedOn}${c.expectedTo ? ` to ${c.expectedTo}` : ''}` : ''}${c.needsSomeone ? ', someone needs to be home' : ''}.${a.sourceRef ? ' The email it came from is marked as handled.' : ''} Nobody is contacted.`, affectedParties: [], undoable: true };
    },
    auditView: (a) => ({ deliveryId: a.deliveryId, what: a.what }),
    handler: (a, ctx, e) => {
      const { deliveryId, sourceRef, ...rest } = a;
      const r = hm(e).saveDelivery(rest, ctx.agent === 'home' ? 'assistant' : 'owner', { source: sourceRef ? 'email' : undefined, sourceRef }, deliveryId);
      if (sourceRef) { try { (e.email as EmailService).hold(sourceRef.split(':')[1]!, 'home'); } catch { /* already handled */ } }
      return { result: { delivery: hm(e).presentDelivery(r.delivery) }, target: [r.delivery.id], undoInfo: undoWith(e, r.before ? { restore: [{ table: 'home_deliveries', rows: [r.before as never] }] } : { remove: [{ table: 'home_deliveries', ids: [r.delivery.id] }] }) };
    },
  });

  registry.register<{ deliveryId: string }>({
    name: 'home_delivery_delete',
    description: 'Remove a delivery from your list. Always asks first.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => (a.deliveryId ? attempt(() => hm(e).getDelivery(a.deliveryId)) : 'deliveryId is required.'),
    describe: (a, e) => ({ human: `Delete the delivery "${hm(e).getDelivery(a.deliveryId).what}" from your list.`, affectedParties: [], undoable: true }),
    handler: (a, _c, e) => {
      const d = hm(e).getDelivery(a.deliveryId);
      const undo = undoWith(e, { restore: [{ table: 'home_deliveries', rows: [d as never] }] });
      hm(e).deleteRows('home_deliveries', [a.deliveryId]);
      return { result: { deleted: d.what }, target: [a.deliveryId], undoInfo: undo };
    },
  });

  // ---------- contractors ----------
  interface ContractorArgs { contractorId?: string; name?: string; trade?: string | null; phone?: string | null; email?: string | null; rating?: number | null; notes?: string | null }
  registry.register<ContractorArgs>({
    name: 'home_contractor_save',
    description: 'Add a tradesperson or service you use (name, trade, phone, email, how you rate them) or change one (pass contractorId). It only keeps their details; it never contacts them. Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => unknownFields(a, CONTRACTOR_FIELDS, ['contractorId']) ?? (a.contractorId ? attempt(() => hm(e).checkContractor(a as never, hm(e).getContractor(a.contractorId))) : attempt(() => hm(e).checkContractor(a as never))),
    describe: (a, e) => (a.contractorId ? { human: `Change the details of ${hm(e).getContractor(a.contractorId).name}. They are not contacted.`, affectedParties: [], undoable: true } : { human: `Add ${a.name}${a.trade ? ` (${a.trade})` : ''} to the tradespeople you use. They are not contacted.`, affectedParties: [], undoable: true }),
    auditView: (a) => ({ contractorId: a.contractorId, name: a.name, trade: a.trade }),
    handler: (a, _c, e) => {
      const { contractorId, ...rest } = a;
      const r = hm(e).saveContractor(rest, contractorId);
      return { result: { contractor: hm(e).presentContractor(r.contractor) }, target: [r.contractor.id], undoInfo: undoWith(e, r.before ? { restore: [{ table: 'home_contractors', rows: [r.before as never] }] } : { remove: [{ table: 'home_contractors', ids: [r.contractor.id] }] }) };
    },
  });

  registry.register<{ contractorId: string }>({
    name: 'home_contractor_delete',
    description: 'Remove a tradesperson from your list (jobs they did stay in the history). Always asks first.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => (a.contractorId ? attempt(() => hm(e).getContractor(a.contractorId)) : 'contractorId is required.'),
    describe: (a, e) => ({ human: `Delete ${hm(e).getContractor(a.contractorId).name} from the tradespeople you use. Past jobs stay in the history without their name.`, affectedParties: [], undoable: false }),
    handler: (a, _c, e) => { const c = hm(e).getContractor(a.contractorId); hm(e).deleteContractor(a.contractorId); return { result: { deleted: c.name }, target: [a.contractorId] }; },
  });

  // ---------- reminders: the handshake with the Schedule agent ----------
  registry.register<{ horizonDays?: number }>({
    name: 'home_tasks_sync',
    description: 'Put home jobs that are coming due (and chores you asked to be reminded of) on your Reminders list, one reminder per due date, so the Schedule agent can find time for them. Creates nothing twice. Needs your approval.',
    permClass: 'CONFIRM',
    standingEligible: true,
    validate: (a) => unknownFields(a, ['horizonDays']) ?? (a.horizonDays !== undefined && !(Number.isInteger(a.horizonDays) && a.horizonDays >= 1 && a.horizonDays <= 120) ? 'horizonDays must be a whole number from 1 to 120.' : null),
    describe: (a, e) => {
      const n = hm(e).tasksNeeded(a.horizonDays ?? 14);
      return { human: n.length ? `Add ${n.length} reminder${n.length === 1 ? '' : 's'} to your Hub Inbox: ${n.slice(0, 6).map((x) => `"${x.title}" (due ${x.due})`).join('; ')}${n.length > 6 ? ` and ${n.length - 6} more` : ''}. Nobody is contacted.` : 'There is nothing coming due that needs a reminder right now.', affectedParties: [], undoable: true };
    },
    fingerprint: (a, e) => hm(e).tasksNeeded(a.horizonDays ?? 14).map((x) => `${x.id}:${x.due}`).join(','),
    scopeFacts: () => ({ action: 'home_tasks_sync' }),
    handler: async (a, _c, e) => {
      const r = await hm(e).makeTasks(a.horizonDays ?? 14);
      return { result: { made: r.made.map((m) => ({ title: m.title, due: m.due })), count: r.made.length, note: r.made.length ? 'They are on your Reminders list now.' : 'Nothing needed a reminder.' }, target: r.made.map((m) => m.taskId), undoInfo: r.made.length ? undoWith(e, { unmake: { made: r.made, before: r.before } }) : undefined };
    },
  });
}

export type { ChoreRow, ContractorRow, DeliveryRow, ItemRow, MaintRow };
