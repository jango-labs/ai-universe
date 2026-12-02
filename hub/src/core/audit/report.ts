import type { Clock } from '../clock.ts';
import type { Db } from '../db/index.ts';
import { formatLocal } from '../time.ts';

export interface ChangeItem {
  auditId: string;
  at: string;
  tool: string;
  what: string;
  /** How it was allowed: your approval, a standing permission, or you directly. */
  by: string;
  group: string;
}

export interface Summary {
  date: string;
  tz: string;
  changed: ChangeItem[];
  counts: Record<string, number>;
  awaiting: { confirmations: { id: string; description: string; expiresAt: string }[]; reviewQueue: number; memoryProposals: number };
  read: { source: string; count: number }[];
  problems: { what: string; auditId?: string }[];
  text: string;
}

interface AuditRow {
  seq: number; audit_id: string; ts_utc: string; agent: string; trigger_kind: string; tool: string; accessed: string | null; permission_level: string;
  confirmation_id: string | null; standing_permission_id: string | null; action_performed: string; target: string | null; result: string; error: string | null;
  undo_info: string | null; actor_device: string | null;
}

const OWNER_DIRECT = new Set(['memory_set', 'onboarding_load', 'undo_last']);
/** One word per kind of change, for the "Changed:" sentence. */
const GROUP: Record<string, [string, string]> = {
  calendar_create_event: ['events added', 'event added'], calendar_create_event_with_attendees_listed: ['events added', 'event added'],
  calendar_update_event: ['events changed', 'event changed'], calendar_update_series: ['repeating events changed', 'repeating event changed'],
  calendar_delete_event: ['events deleted', 'event deleted'], calendar_set_event_privacy: ['events hidden', 'event hidden'],
  tasks_create: ['tasks added', 'task added'], tasks_update: ['tasks changed', 'task changed'], tasks_complete: ['tasks completed', 'task completed'], tasks_delete: ['tasks deleted', 'task deleted'],
  timeblock_create: ['time blocks added', 'time block added'], timeblock_adjust: ['time blocks moved', 'time block moved'], plan_apply: ['time blocks added', 'time block added'],
  conflicts_resolve_safe: ['time blocks moved', 'time block moved'], review_queue_decide: ['items accepted from email', 'item accepted from email'],
  context_apply_update: ['preferences saved', 'preference saved'], memory_correct: ['memories corrected', 'memory corrected'], memory_delete: ['memories forgotten', 'memory forgotten'],
  memory_set: ['preferences saved', 'preference saved'], onboarding_load: ['onboarding answers loaded', 'onboarding answer set loaded'], context_reject_update: ['proposals discarded', 'proposal discarded'],
  routines_create: ['routines created', 'routine created'], routines_update: ['routines changed', 'routine changed'], routines_log_outcome: ['routine outcomes recorded', 'routine outcome recorded'],
  away_state_set: ['away periods changed', 'away period changed'], commitments_change: ['commitments changed', 'commitment changed'], permissions_grant: ['standing permissions created', 'standing permission created'],
  permissions_revoke: ['standing permissions revoked', 'standing permission revoked'], notification_mute: ['mutes added', 'mute added'], notification_unmute: ['mutes removed', 'mute removed'],
  photography_shoot_create: ['shoots added', 'shoot added'], photography_shoot_update: ['shoots changed', 'shoot changed'], photography_shoot_delete: ['shoots deleted', 'shoot deleted'],
  photography_shoot_schedule: ['shoots put on the calendar', 'shoot put on the calendar'], photography_shoot_unschedule: ['shoots taken off the calendar', 'shoot taken off the calendar'],
  meals_plan_apply: ['meal plans added', 'meal plan added'], meals_meal_update: ['meals changed', 'meal changed'], meals_meal_delete: ['meals removed', 'meal removed'], meals_grocery_update: ['shopping list changes', 'shopping list change'], meals_recipe_import: ['recipes saved', 'recipe saved'], meals_recipe_save: ['recipes saved', 'recipe saved'], meals_recipe_update: ['recipes changed', 'recipe changed'], meals_recipe_delete: ['recipes removed', 'recipe removed'],
  home_item_save: ['home items saved', 'home item saved'], home_item_delete: ['home items removed', 'home item removed'], home_maintenance_save: ['home jobs saved', 'home job saved'], home_maintenance_done: ['home jobs recorded as done', 'home job recorded as done'],
  home_maintenance_delete: ['home jobs removed', 'home job removed'], home_chore_save: ['chores saved', 'chore saved'], home_chore_done: ['chores recorded as done', 'chore recorded as done'], home_chore_delete: ['chores removed', 'chore removed'],
  home_delivery_save: ['deliveries noted', 'delivery noted'], home_delivery_delete: ['deliveries removed', 'delivery removed'], home_contractor_save: ['tradespeople saved', 'tradesperson saved'], home_contractor_delete: ['tradespeople removed', 'tradesperson removed'],
  home_tasks_sync: ['home reminders made', 'home reminder made'], admin_record_save: ['paperwork records saved', 'paperwork record saved'], admin_record_renewed: ['renewals recorded', 'renewal recorded'], admin_record_delete: ['paperwork records removed', 'paperwork record removed'],
  admin_record_link_document: ['files attached to records', 'file attached to a record'], admin_tasks_sync: ['renewal reminders made', 'renewal reminder made'],
  purchases_project_save: ['searches saved', 'search saved'], purchases_project_delete: ['searches removed', 'search removed'], purchases_candidate_save: ['products saved', 'product saved'], purchases_candidate_delete: ['products removed', 'product removed'],
  purchases_price_note: ['prices noted', 'price noted'], purchases_decide: ['products chosen', 'product chosen'], purchases_bought: ['purchases recorded', 'purchase recorded'], purchases_delete: ['purchases removed', 'purchase removed'],
  finance_bill_save: ['bills saved', 'bill saved'], finance_bill_paid: ['bills recorded as paid', 'bill recorded as paid'], finance_bill_delete: ['bills removed', 'bill removed'], finance_expense_add: ['expenses recorded', 'expense recorded'], finance_expense_delete: ['expenses removed', 'expense removed'],
  finance_budget_save: ['budgets set', 'budget set'], finance_budget_delete: ['budgets removed', 'budget removed'], finance_commitment_save: ['commitments saved', 'commitment saved'], finance_commitment_delete: ['commitments removed', 'commitment removed'], finance_tasks_sync: ['bill reminders made', 'bill reminder made'],
  data_export: ['exports written', 'export written'], undo_last: ['changes undone', 'change undone'],
};

const SOURCE_LABEL: Record<string, string> = { calendar: 'calendar events', 'calendar+tasks': 'calendar items and tasks', tasks: 'tasks', context: 'preferences', memory: 'memory items', routines: 'routines', notifications: 'notifications', review_queue: 'Review Queue items', hub: 'status checks', sun: 'sun times', shoots: 'shoots', meals: 'meal plan items', weather: 'weather forecasts' };
const sourceLabel = (s: string): string => (s.startsWith('email:') ? `email headers (${s.slice(6) === 'gmail' ? 'Gmail' : 'Yahoo'})` : SOURCE_LABEL[s] ?? s);

export class AuditReport {
  private db: Db;
  private clock: Clock;
  private tz: () => string;
  constructor(db: Db, clock: Clock, tz: () => string) {
    this.db = db;
    this.clock = clock;
    this.tz = tz;
  }

  private ids(r: AuditRow): string[] {
    try { const t = r.target ? JSON.parse(r.target) : []; return Array.isArray(t) ? t.filter((x): x is string => typeof x === 'string') : []; } catch { return []; }
  }

  /** Describe what an audit row changed, from the current records (the audit log itself keeps references, not content). */
  private describe(r: AuditRow): string {
    const tz = this.tz();
    const ids = this.ids(r);
    const q = <T>(sql: string, ...a: string[]): T | undefined => this.db.prepare(sql).get(...a) as T | undefined;
    const ev = (id?: string): string => {
      const e = id ? q<{ title_display: string; start_utc: string }>('SELECT title_display, start_utc FROM events_index WHERE id = ?', id) : undefined;
      return e ? `"${e.title_display}" (${formatLocal(e.start_utc, tz)})` : 'an event (since removed or changed)';
    };
    const tk = (id?: string): string => {
      const t = id ? q<{ title: string }>('SELECT title FROM tasks WHERE id = ?', id) : undefined;
      return t ? `"${t.title}"` : 'a task (since removed)';
    };
    const blk = (id?: string): string => {
      const b = id ? q<{ event_id: string }>('SELECT event_id FROM time_blocks WHERE id = ?', id) : undefined;
      return b ? ev(b.event_id) : 'a time block (since removed)';
    };
    switch (r.tool) {
      case 'calendar_create_event': case 'calendar_create_event_with_attendees_listed': return `Added event ${ev(ids[0])}`;
      case 'calendar_update_event': case 'calendar_update_series': return `Changed event ${ev(ids[0])}`;
      case 'calendar_delete_event': return 'Deleted an event';
      case 'calendar_set_event_privacy': return 'Hid the details of an event';
      case 'tasks_create': return `Added task ${tk(ids[0])}`;
      case 'tasks_update': return `Changed task ${tk(ids[0])}`;
      case 'tasks_complete': return `Marked task ${tk(ids[0])} done`;
      case 'tasks_delete': return 'Deleted a task';
      case 'timeblock_create': return `Added time block ${blk(ids[0])}`;
      case 'timeblock_adjust': case 'conflicts_resolve_safe': return `Moved time block ${blk(ids[0])}`;
      case 'plan_apply': return `Added ${ids.length} time block${ids.length === 1 ? '' : 's'}: ${ids.map((i) => blk(i)).join('; ')}`;
      case 'review_queue_decide': {
        const ref = ids.find((x) => /^(event|task):/.test(x));
        return ref?.startsWith('event:') ? `Accepted an email item as event ${ev(ref.slice(6))}` : ref?.startsWith('task:') ? `Accepted an email item as task ${tk(ref.slice(5))}` : 'Accepted an email item';
      }
      case 'context_apply_update': case 'memory_set': case 'memory_correct': { const f = q<{ namespace: string; key: string }>('SELECT namespace, key FROM context_facts WHERE id = ?', ids[0] ?? ''); return f ? `Saved preference ${f.namespace}.${f.key}` : 'Saved a preference'; }
      case 'memory_delete': return 'Forgot an item (a 30-day copy is kept)';
      case 'routines_create': case 'routines_update': { const x = q<{ name: string }>('SELECT name FROM routines WHERE id = ?', ids[0] ?? ''); return `${r.tool === 'routines_create' ? 'Created' : 'Changed'} routine "${x?.name ?? 'removed'}"`; }
      case 'routines_log_outcome': return 'Recorded how a routine went';
      case 'away_state_set': { const f = q<{ value: string }>("SELECT value FROM context_facts WHERE namespace='state' AND key = ? ORDER BY created_at DESC", `away:${ids[0] ?? ''}`); const v = f ? (JSON.parse(f.value) as { from: string; to: string }) : null; return v ? `Marked you away ${v.from} to ${v.to}` : 'Changed an away period'; }
      case 'permissions_grant': return 'Created a standing permission';
      case 'permissions_revoke': return 'Revoked a standing permission';
      case 'photography_shoot_create': case 'photography_shoot_update': case 'photography_shoot_schedule': case 'photography_shoot_unschedule': {
        const x = q<{ name: string }>('SELECT name FROM shoots WHERE id = ?', ids[0] ?? '');
        const verb = { photography_shoot_create: 'Added', photography_shoot_update: 'Changed', photography_shoot_schedule: 'Put on the calendar:', photography_shoot_unschedule: 'Took off the calendar:' }[r.tool];
        return `${verb} shoot "${x?.name ?? 'removed'}"`;
      }
      case 'photography_shoot_delete': return 'Deleted a shoot';
      case 'meals_plan_apply': return `Added ${ids.length} meal${ids.length === 1 ? '' : 's'} to the meal plan`;
      case 'meals_meal_update': return 'Changed a planned meal';
      case 'meals_meal_delete': return 'Removed a meal from the plan';
      case 'meals_grocery_update': return 'Changed the shopping list';
      case 'meals_recipe_import': case 'meals_recipe_save': { const x = q<{ title: string }>('SELECT title FROM recipes WHERE id = ?', ids[0] ?? ''); return `Saved recipe "${x?.title ?? 'removed'}"`; }
      case 'meals_recipe_update': return 'Changed a saved recipe';
      case 'meals_recipe_delete': return 'Removed a saved recipe';
      case 'home_item_save': { const x = q<{ name: string }>('SELECT name FROM home_items WHERE id = ?', ids[0] ?? ''); return `Saved "${x?.name ?? 'an item'}" in the home list`; }
      case 'home_item_delete': return 'Removed an item from the home list';
      case 'home_maintenance_save': { const x = q<{ title: string }>('SELECT title FROM home_maintenance WHERE id = ?', ids[0] ?? ''); return `Saved the home job "${x?.title ?? 'removed'}"`; }
      case 'home_maintenance_done': { const x = q<{ title: string }>('SELECT title FROM home_maintenance WHERE id = ?', ids[0] ?? ''); return `Recorded "${x?.title ?? 'a home job'}" as done`; }
      case 'home_maintenance_delete': return 'Removed a home job';
      case 'home_chore_save': { const x = q<{ title: string }>('SELECT title FROM home_chores WHERE id = ?', ids[0] ?? ''); return `Saved the chore "${x?.title ?? 'removed'}"`; }
      case 'home_chore_done': return 'Recorded a chore as done';
      case 'home_chore_delete': return 'Removed a chore';
      case 'home_delivery_save': { const x = q<{ what: string }>('SELECT what FROM home_deliveries WHERE id = ?', ids[0] ?? ''); return `Noted the delivery "${x?.what ?? 'removed'}"`; }
      case 'home_delivery_delete': return 'Removed a delivery';
      case 'home_contractor_save': { const x = q<{ name: string }>('SELECT name FROM home_contractors WHERE id = ?', ids[0] ?? ''); return `Saved ${x?.name ?? 'a tradesperson'} in the tradespeople list`; }
      case 'home_contractor_delete': return 'Removed a tradesperson';
      case 'home_tasks_sync': return ids.length ? `Made ${ids.length} reminder${ids.length === 1 ? '' : 's'} for home jobs` : 'Checked home jobs for reminders (none needed)';
      case 'admin_record_save': { const x = q<{ title: string }>('SELECT title FROM admin_records WHERE id = ?', ids[0] ?? ''); return `Saved the paperwork record "${x?.title ?? 'removed'}"`; }
      case 'admin_record_renewed': { const x = q<{ title: string }>('SELECT title FROM admin_records WHERE id = ?', ids[0] ?? ''); return `Recorded that "${x?.title ?? 'a record'}" was renewed`; }
      case 'admin_record_delete': return 'Removed a paperwork record';
      case 'admin_record_link_document': return 'Attached or detached a file on a paperwork record';
      case 'admin_tasks_sync': return ids.length ? `Made ${ids.length} renewal reminder${ids.length === 1 ? '' : 's'}` : 'Checked paperwork for reminders (none needed)';
      case 'purchases_project_save': { const x = q<{ title: string }>('SELECT title FROM purchase_projects WHERE id = ?', ids[0] ?? ''); return `Saved the search "${x?.title ?? 'removed'}"`; }
      case 'purchases_project_delete': return 'Removed a search';
      case 'purchases_candidate_save': { const x = q<{ name: string }>('SELECT name FROM purchase_candidates WHERE id = ?', ids[0] ?? ''); return `Saved the product "${x?.name ?? 'removed'}" in a search`; }
      case 'purchases_candidate_delete': return 'Removed a product from a search';
      case 'purchases_price_note': return 'Noted a price';
      case 'purchases_decide': return 'Recorded which product was chosen';
      case 'purchases_bought': { const x = q<{ name: string }>('SELECT name FROM purchases WHERE id = ?', ids[0] ?? ''); return `Recorded the purchase "${x?.name ?? 'removed'}"`; }
      case 'purchases_delete': return 'Removed a purchase from the history';
      // Money: the log says that something was done, never a name or an amount.
      case 'finance_bill_save': return 'Saved a bill';
      case 'finance_bill_paid': return 'Recorded a bill as paid';
      case 'finance_bill_delete': return 'Removed a bill';
      case 'finance_expense_add': return 'Recorded an expense';
      case 'finance_expense_delete': return 'Removed an expense';
      case 'finance_budget_save': return 'Set a budget';
      case 'finance_budget_delete': return 'Removed a budget';
      case 'finance_commitment_save': return 'Saved a commitment';
      case 'finance_commitment_delete': return 'Removed a commitment';
      case 'finance_tasks_sync': return ids.length ? `Made ${ids.length} bill reminder${ids.length === 1 ? '' : 's'}` : 'Checked bills for reminders (none needed)';
      case 'data_export': return `Exported your data to ${ids[0] ?? 'a folder'}`;
      default: return `Ran ${r.tool}`;
    }
  }

  private by(r: AuditRow): string {
    if (r.standing_permission_id) {
      const g = this.db.prepare('SELECT description FROM permission_grants WHERE id = ?').get(r.standing_permission_id) as { description: string } | undefined;
      return `standing permission${g ? ` "${g.description}"` : ''}`;
    }
    if (r.confirmation_id) {
      const c = this.db.prepare('SELECT resolved_by, resolved_via_device FROM pending_confirmations WHERE id = ?').get(r.confirmation_id) as { resolved_by: string | null; resolved_via_device: string | null } | undefined;
      return `your approval${c?.resolved_via_device ? ' (phone/device)' : c?.resolved_by ? ' (terminal)' : ''}`;
    }
    return OWNER_DIRECT.has(r.tool) ? 'you, directly' : r.trigger_kind === 'schedule' ? 'a scheduled job' : r.trigger_kind;
  }

  /** The day's activity, built ONLY from audit records and the current pending lists: it cannot say anything that did not happen. */
  summary(date?: string, problems: { what: string }[] = []): Summary {
    const tz = this.tz();
    const d = date ?? new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(this.clock.now());
    const rows = (this.db.prepare('SELECT * FROM audit_log ORDER BY seq').all() as unknown as AuditRow[]).filter((r) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(r.ts_utc)) === d);
    const changed: ChangeItem[] = [];
    const counts: Record<string, number> = {};
    const reads = new Map<string, number>();
    const probs: Summary['problems'] = [];
    for (const r of rows) {
      const isChange = (r.result === 'success' || r.result === 'partial') && (r.permission_level === 'CONFIRM' || r.permission_level === 'CONFIRM_ALWAYS' || OWNER_DIRECT.has(r.tool));
      if (isChange && GROUP[r.tool]) {
        changed.push({ auditId: r.audit_id, at: r.ts_utc, tool: r.tool, what: this.describe(r), by: this.by(r), group: GROUP[r.tool]![0] });
        const n = r.tool === 'plan_apply' ? Math.max(1, this.ids(r).length) : 1;
        counts[GROUP[r.tool]![0]] = (counts[GROUP[r.tool]![0]] ?? 0) + n;
      }
      if (r.accessed && (r.result === 'success' || r.result === 'prepared')) {
        try { for (const a of JSON.parse(r.accessed) as { source: string; count: number }[]) reads.set(a.source, (reads.get(a.source) ?? 0) + (a.count ?? 0)); } catch { /* ignore */ }
      }
      if (r.result === 'failed' || (r.result === 'denied' && r.tool !== 'unknown')) probs.push({ what: `${r.tool}: ${r.result === 'failed' ? 'failed' : 'was refused'}${r.error ? ` (${r.error.slice(0, 100)})` : ''}`, auditId: r.audit_id });
    }
    const nowIso = this.clock.now().toISOString();
    const conf = this.db.prepare("SELECT id, human_description, expires_at FROM pending_confirmations WHERE status = 'pending' AND expires_at > ? ORDER BY created_at").all(nowIso) as { id: string; human_description: string; expires_at: string }[];
    const rqTable = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='review_queue'").get();
    const rq = rqTable ? (this.db.prepare("SELECT COUNT(*) AS n FROM review_queue WHERE state IN ('new','edited')").get() as { n: number }).n : 0;
    const mp = (this.db.prepare("SELECT COUNT(*) AS n FROM context_facts WHERE status = 'proposed'").get() as { n: number }).n;
    const read = [...reads.entries()].map(([source, count]) => ({ source, count })).sort((a, b) => b.count - a.count);
    const allProblems = [...probs, ...problems.map((p) => ({ what: p.what }))];
    const summary: Summary = {
      date: d, tz, changed, counts, awaiting: { confirmations: conf.map((c) => ({ id: c.id, description: c.human_description, expiresAt: c.expires_at })), reviewQueue: rq, memoryProposals: mp }, read, problems: allProblems, text: '',
    };
    summary.text = this.render(summary);
    return summary;
  }

  private render(s: Summary): string {
    const L: string[] = [`What happened on ${s.date} (${s.tz})`];
    L.push('', 'Changed:');
    if (!s.changed.length) L.push('  Nothing was changed.');
    else {
      L.push(`  ${Object.entries(s.counts).map(([k, v]) => `${v} ${k}`).join(', ')}`);
      for (const c of s.changed) L.push(`  • ${c.what} — by ${c.by}`);
    }
    L.push('', 'Waiting for you:');
    const w: string[] = [];
    if (s.awaiting.confirmations.length) w.push(`${s.awaiting.confirmations.length} proposal${s.awaiting.confirmations.length === 1 ? '' : 's'} to approve`);
    if (s.awaiting.reviewQueue) w.push(`${s.awaiting.reviewQueue} Review Queue item${s.awaiting.reviewQueue === 1 ? '' : 's'}`);
    if (s.awaiting.memoryProposals) w.push(`${s.awaiting.memoryProposals} proposed memory update${s.awaiting.memoryProposals === 1 ? '' : 's'}`);
    L.push(`  ${w.join(', ') || 'Nothing.'}`);
    for (const c of s.awaiting.confirmations) L.push(`  • ${c.description.split('\n')[0]!.slice(0, 160)}`);
    L.push('', `Read: ${s.read.length ? s.read.map((r) => `${r.count} ${sourceLabel(r.source)}`).join(', ') : 'nothing'}`);
    L.push(`Problems: ${s.problems.length ? '' : 'none'}`);
    for (const p of s.problems) L.push(`  • ${p.what}`);
    return L.join('\n');
  }

  query(f: { tool?: string; result?: string; since?: string; limit?: number }): { auditId: string; at: string; tool: string; level: string; result: string; by: string; targets: string[]; error: string | null }[] {
    const w: string[] = ['1=1'];
    const a: (string | number)[] = [];
    if (f.tool) { w.push('tool = ?'); a.push(f.tool); }
    if (f.result) { w.push('result = ?'); a.push(f.result); }
    if (f.since) { w.push('ts_utc >= ?'); a.push(f.since); }
    a.push(Math.min(f.limit ?? 30, 100));
    return (this.db.prepare(`SELECT * FROM audit_log WHERE ${w.join(' AND ')} ORDER BY seq DESC LIMIT ?`).all(...a) as unknown as AuditRow[]).map((r) => ({
      auditId: r.audit_id, at: r.ts_utc, tool: r.tool, level: r.permission_level, result: r.result, by: this.by(r), targets: this.ids(r), error: r.error,
    }));
  }

  /** "Why is this on my calendar?": trace an item to the action that made it, what triggered it, and who approved it. */
  explain(ref: string): { found: boolean; text: string; chain: { at: string; what: string; trigger: string; approvedBy: string; auditId: string }[] } {
    const direct = this.db.prepare('SELECT * FROM audit_log WHERE audit_id = ? OR confirmation_id = ? OR target LIKE ? OR target LIKE ? ORDER BY seq').all(ref, ref, `%"${ref.replace(/[%_"\\]/g, '')}"%`, `%:${ref.replace(/[%_"\\]/g, '')}"%`) as unknown as AuditRow[];
    // the proposal that led to an action shares its confirmation id: include it so the chain is complete
    const confIds = [...new Set(direct.map((r) => r.confirmation_id).filter((x): x is string => Boolean(x)))];
    const extra = confIds.length ? (this.db.prepare(`SELECT * FROM audit_log WHERE confirmation_id IN (${confIds.map(() => '?').join(',')}) ORDER BY seq`).all(...confIds) as unknown as AuditRow[]) : [];
    const rows = [...new Map([...direct, ...extra].map((r) => [r.seq, r])).values()].sort((a, b) => a.seq - b.seq);
    const mine = rows.filter((r) => r.result === 'success' || r.result === 'partial' || r.result === 'pending');
    const chain = mine.map((r) => {
      const prop = r.confirmation_id ? (this.db.prepare("SELECT created_at, origin FROM pending_confirmations WHERE id = ?").get(r.confirmation_id) as { created_at: string; origin: string } | undefined) : undefined;
      const trig = r.trigger_kind === 'confirmation' && prop ? `proposed by ${r.agent} after a ${prop.origin === 'user' ? 'request from you' : prop.origin === 'email' ? 'message in your email (third-party content)' : prop.origin}` : r.trigger_kind === 'schedule' ? 'a scheduled job' : r.trigger_kind === 'user' ? 'a request from you' : r.trigger_kind;
      return { at: r.ts_utc, what: r.result === 'pending' ? `Proposed (${r.tool})` : this.describe(r), trigger: trig, approvedBy: r.result === 'pending' ? 'not yet decided at that moment' : this.by(r), auditId: r.audit_id };
    });
    if (!chain.length) return { found: false, chain, text: 'The Hub has no record of making that. It probably came from your calendar app, your phone, or another person.' };
    const last = chain.filter((c) => !c.what.startsWith('Proposed')).at(-1) ?? chain.at(-1)!;
    return { found: true, chain, text: `${last.what} on ${formatLocal(last.at, this.tz())}. Trigger: ${last.trigger}. Allowed by: ${last.approvedBy}.` };
  }
}
