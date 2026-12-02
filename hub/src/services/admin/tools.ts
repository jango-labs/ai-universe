import type { ToolEnv, ToolRegistry } from '../../core/permissions/registry.ts';
import { recordHandshake } from '../../core/handshake.ts';
import type { DocumentService } from '../documents/service.ts';
import type { EmailService } from '../email/service.ts';
import { AdminService, CYCLES, IDENTITY_KINDS, RECORD_KINDS, type RecordKind, type RecordRow } from './service.ts';

const ad = (e: ToolEnv): AdminService => e.admin as AdminService;
const docs = (e: ToolEnv): DocumentService => e.documents as DocumentService;

function unknownFields(a: object, allowed: string[], extra: string[] = []): string | null {
  for (const k of Object.keys(a)) if (!allowed.includes(k) && !extra.includes(k)) return `Unknown field "${k}". (Policy, licence and passport numbers are never taken through chat; the owner adds them on the Paperwork page.)`;
  return null;
}
const attempt = (f: () => unknown): string | null => { try { f(); return null; } catch (x) { return (x as Error).message; } };
const FIELDS = ['kind', 'title', 'holder', 'issuer', 'country', 'issuedOn', 'expiresOn', 'autoRenews', 'leadDays', 'amount', 'cycle', 'subject', 'subjectRef', 'status', 'notes'];
const undoWith = (e: ToolEnv, plan: Parameters<AdminService['applyUndo']>[0]): { adminUndo: { stash: string } } => ({ adminUndo: { stash: ad(e).keep(plan) } });

export function registerAdminTools(registry: ToolRegistry): void {
  // ---------- reading ----------
  registry.register<{ days?: number }>({
    name: 'admin_overview',
    description: 'Your paperwork at a glance: what has run out, what is coming up for renewal, records waiting for a new date after a renewal, how many of each kind you keep, and what your subscriptions cost per year.',
    permClass: 'READ',
    validate: (a) => unknownFields(a, ['days']) ?? (a.days !== undefined && !(Number.isInteger(a.days) && a.days >= 1 && a.days <= 730) ? 'days must be a whole number from 1 to 730.' : null),
    handler: (a, _c, e) => { ad(e).rollAutoRenewals(); return { result: ad(e).overview(a.days ?? 90), accessed: [{ source: 'admin_records', count: 1 }] }; },
  });

  registry.register<{ kind?: RecordKind; query?: string; includeInactive?: boolean }>({
    name: 'admin_records_list',
    description: 'The records you keep (passports, licences, registrations, insurance, warranties, subscriptions, memberships, contracts, receipts, manuals), soonest expiry first. Numbers are never shown; only whether one is on file. Filter by kind or search by words.',
    permClass: 'READ',
    validate: (a) => unknownFields(a, ['kind', 'query', 'includeInactive']) ?? (a.kind && !RECORD_KINDS.includes(a.kind) ? `kind must be one of: ${RECORD_KINDS.join(', ')}.` : null),
    handler: (a, _c, e) => { ad(e).rollAutoRenewals(); const rows = ad(e).list({ kind: a.kind, query: a.query, includeInactive: Boolean(a.includeInactive) }).map((r) => ad(e).present(r)); return { result: { records: rows, count: rows.length, today: ad(e).today() }, accessed: [{ source: 'admin_records', count: rows.length }] }; },
  });

  registry.register<{ recordId: string }>({
    name: 'admin_record_get',
    description: 'One record in full, including the files attached to it (names only; file contents are never given to the assistant).',
    permClass: 'READ',
    validate: (a, e) => (a.recordId ? attempt(() => ad(e).get(a.recordId)) : 'recordId is required.'),
    handler: (a, _c, e) => ({ result: ad(e).present(ad(e).get(a.recordId)), accessed: [{ source: 'admin_records', count: 1 }] }),
  });

  registry.register<{ days?: number }>({
    name: 'admin_expiring',
    description: 'Records that run out or renew within the next N days (default 90), including any that already have. Soonest first.',
    permClass: 'READ',
    validate: (a) => unknownFields(a, ['days']) ?? (a.days !== undefined && !(Number.isInteger(a.days) && a.days >= 1 && a.days <= 1500) ? 'days must be a whole number from 1 to 1500.' : null),
    handler: (a, _c, e) => { ad(e).rollAutoRenewals(); const rows = ad(e).expiring(a.days ?? 90).map((r) => ad(e).present(r)); return { result: { records: rows, count: rows.length, today: ad(e).today() }, accessed: [{ source: 'admin_records', count: rows.length }] }; },
  });

  registry.register<{ days?: number }>({
    name: 'admin_renewals',
    description: 'Subscriptions, memberships, policies, contracts and registrations that renew or run out within N days (default 90), with the approximate yearly and monthly cost of your subscriptions.',
    permClass: 'READ',
    validate: (a) => unknownFields(a, ['days']) ?? (a.days !== undefined && !(Number.isInteger(a.days) && a.days >= 1 && a.days <= 730) ? 'days must be a whole number from 1 to 730.' : null),
    handler: (a, _c, e) => { ad(e).rollAutoRenewals(); return { result: ad(e).renewals(a.days ?? 90), accessed: [{ source: 'admin_records', count: 1 }] }; },
  });

  registry.register<{ reviewItemId: string }>({
    name: 'admin_import_from_review',
    description: 'Turn a bill, renewal or policy email held in the Review Queue into a DRAFT record with what is missing listed. Changes nothing. The text came from an email: check it against the original.',
    permClass: 'PREPARE',
    untrustedOutput: true,
    validate: (a) => (a.reviewItemId ? null : 'reviewItemId is required.'),
    handler: (a, _c, e) => {
      const mail = e.email as EmailService;
      const it = mail.queue('open').concat(mail.queue('handed_off')).find((x) => x.id === a.reviewItemId);
      if (!it) throw new Error('That Review Queue item was not found.');
      if (it.suspicious) throw new Error('That email looked suspicious, so nothing is drafted from it. Look at it yourself first.');
      if (!(it.kind === 'bill_renewal' || (it.kind === 'confirmation' && it.subtype !== 'travel' && it.subtype !== 'reservation') || it.kind === 'deadline')) throw new Error('That item does not look like a bill, renewal or policy.');
      const f = it.fields;
      const text = `${f.title} ${f.evidence}`.toLowerCase();
      const kind: RecordKind = /\b(subscription|membership|streaming|monthly plan|auto-?renew)\b/.test(text) ? (/\bmembership\b/.test(text) ? 'membership' : 'subscription') : /\b(insurance|policy|premium)\b/.test(text) ? 'insurance' : /\b(registration|dmv|license plate|tags?)\b/.test(text) ? 'vehicle_registration' : /\b(warranty|protection plan)\b/.test(text) ? 'warranty' : /\b(contract|service plan|maintenance plan)\b/.test(text) ? 'service_contract' : 'other';
      const draft = { kind, title: f.title.slice(0, 120), ...(f.date ? { expiresOn: f.date } : {}), ...(/\bauto-?renew/.test(text) ? { autoRenews: true } : {}) };
      const missing = [...(f.date ? [] : ['the renewal or expiry date']), 'the company that issues it'];
      recordHandshake(e.db, e.clock, 'admin.review', 'Read a bill or renewal email from the Review Queue as a draft record.');
      return { result: { draft, missing, sourceRef: `review_queue:${it.id}`, evidence: f.evidence.slice(0, 200), notice: 'Derived from an email: third-party data. Confirm the details with the owner before adding.' }, accessed: [{ source: 'review_queue', count: 1 }] };
    },
  });

  // ---------- records ----------
  interface RecArgs { recordId?: string; kind?: RecordKind; title?: string; holder?: string | null; issuer?: string | null; country?: string | null; issuedOn?: string | null; expiresOn?: string | null; autoRenews?: boolean; leadDays?: number | null; amount?: number | null; cycle?: string | null; subject?: string | null; subjectRef?: string | null; status?: string; notes?: string | null; sourceRef?: string }
  registry.register<RecArgs>({
    name: 'admin_record_save',
    description: 'Add a record of something with an end or renewal date (a passport, licence, registration, insurance policy, warranty, subscription, membership, contract) or change one (pass recordId). To link it to an appliance at home give subjectRef "home_item:<id>". Never ask for or pass a policy, licence or passport number: the owner adds those privately on the Paperwork page. Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => {
      const bad = unknownFields(a, FIELDS, ['recordId', 'sourceRef']);
      if (bad) return bad;
      if (a.sourceRef !== undefined && !/^review_queue:[0-9a-f-]{36}$/.test(a.sourceRef)) return 'sourceRef must look like review_queue:<id>.';
      if (a.cycle !== undefined && a.cycle !== null && !CYCLES.includes(a.cycle as never)) return `cycle must be one of: ${CYCLES.join(', ')}.`;
      return a.recordId ? attempt(() => ad(e).check(a as never, ad(e).get(a.recordId!))) : attempt(() => ad(e).check(a as never));
    },
    describe: (a, e) => {
      if (a.recordId) { const r = ad(e).get(a.recordId); const { recordId: _i, sourceRef: _s, ...rest } = a; return { human: `Change the record "${r.title}": ${Object.keys(rest).join(', ')}. Nothing is renewed, paid or sent.`, affectedParties: [], undoable: true }; }
      const c = ad(e).check(a as never);
      return { human: `Add a ${c.kind.replace(/_/g, ' ')} record "${c.title}"${c.holder ? ` for ${c.holder}` : ''}${c.expiresOn ? `, ${c.autoRenews ? 'renews' : 'runs out'} ${c.expiresOn}` : ''}.${IDENTITY_KINDS.has(c.kind) ? ' No number is stored through chat.' : ''}${a.sourceRef ? ' The email it came from is marked as handled.' : ''} Nothing is renewed, paid or sent.`, affectedParties: [], undoable: true };
    },
    auditView: (a) => ({ recordId: a.recordId, kind: a.kind, title: a.title }),
    handler: (a, ctx, e) => {
      const { recordId, sourceRef, ...rest } = a;
      const r = ad(e).save({ ...rest, ...(sourceRef ? { sourceRef } : {}) }, ctx.agent === 'admin' ? 'assistant' : 'owner', recordId);
      if (sourceRef) { try { (e.email as EmailService).hold(sourceRef.split(':')[1]!, 'admin'); } catch { /* already handled */ } }
      if (r.record.kind === 'passport') recordHandshake(e.db, e.clock, 'admin.passport', 'The passport record changed; trips are now checked against it.');
      return { result: { record: ad(e).present(r.record), next: 'To get a reminder before it runs out, use admin_tasks_sync.' }, target: [r.record.id], undoInfo: undoWith(e, r.before ? { restore: [r.before] } : { remove: [r.record.id] }) };
    },
  });

  registry.register<{ recordId: string; newExpiry: string; renewedOn?: string }>({
    name: 'admin_record_renewed',
    description: 'Record that something was renewed: give the new expiry date. Closes the open reminder for it. Use this when the owner tells you they renewed it (you cannot renew anything yourself). Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => unknownFields(a, ['recordId', 'newExpiry', 'renewedOn']) ?? (a.recordId ? attempt(() => { const r = ad(e).get(a.recordId); if (!/^\d{4}-\d{2}-\d{2}$/.test(a.newExpiry ?? '')) throw new Error('newExpiry must be a date like 2036-05-31.'); if (r.expires_on && a.newExpiry <= r.expires_on) throw new Error(`The new date must be after the old one (${r.expires_on}).`); }) : 'recordId is required.'),
    describe: (a, e) => { const r = ad(e).get(a.recordId); return { human: `Record that "${r.title}" was renewed: it now runs to ${a.newExpiry}${r.expires_on ? ` (was ${r.expires_on})` : ''}. The open reminder for it is ticked off. Nothing is paid or sent.`, affectedParties: [], undoable: true }; },
    auditView: (a) => ({ recordId: a.recordId }),
    handler: async (a, _c, e) => {
      const r = await ad(e).markRenewed(a.recordId, a.newExpiry, a.renewedOn);
      if (r.record.kind === 'passport') recordHandshake(e.db, e.clock, 'admin.passport', 'The passport was renewed; trips are now checked against the new date.');
      return { result: { record: ad(e).present(r.record) }, target: [r.record.id], undoInfo: undoWith(e, { restore: [r.before], reopen: r.closedTask ? [r.closedTask] : [] }) };
    },
  });

  registry.register<{ recordId: string }>({
    name: 'admin_record_delete',
    description: 'Remove a record (the files attached to it stay in the vault, unattached). Always asks first.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => (a.recordId ? attempt(() => ad(e).get(a.recordId)) : 'recordId is required.'),
    describe: (a, e) => { const r = ad(e).get(a.recordId); const n = docs(e).list({ recordId: r.id }).length; return { human: `Delete the record "${r.title}"${n ? `. Its ${n} attached file${n === 1 ? '' : 's'} stay in the vault but are no longer attached` : ''}. A sealed number saved with it is deleted too.`, affectedParties: [], undoable: false }; },
    handler: (a, _c, e) => {
      const r = ad(e).get(a.recordId);
      docs(e).list({ recordId: r.id }).forEach((d) => docs(e).link(d.id, null));
      ad(e).deleteRow(a.recordId);
      return { result: { deleted: r.title }, target: [a.recordId] };
    },
  });

  registry.register<{ documentId: string; recordId: string | null }>({
    name: 'admin_record_link_document',
    description: 'Attach a file already in the vault to a record (or pass recordId null to detach it). Files are added to the vault only by the owner on the Paperwork page. Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => unknownFields(a, ['documentId', 'recordId']) ?? (!a.documentId ? 'documentId is required.' : attempt(() => { if (!docs(e).get(a.documentId)) throw new Error('That document was not found.'); if (a.recordId) ad(e).get(a.recordId); })),
    describe: (a, e) => { const d = docs(e).get(a.documentId)!; return { human: a.recordId ? `Attach the file "${d.name}" to the record "${ad(e).get(a.recordId).title}".` : `Detach the file "${d.name}" from its record. The file stays in the vault.`, affectedParties: [], undoable: true }; },
    handler: (a, _c, e) => {
      const before = docs(e).get(a.documentId)!;
      const d = docs(e).link(a.documentId, a.recordId);
      return { result: { document: { documentId: d.id, name: d.name, recordId: d.record_id } }, target: [d.id], undoInfo: undoWith(e, { relink: [{ documentId: d.id, recordId: before.record_id }] }) };
    },
  });

  // ---------- reminders: the handshake with the Schedule agent ----------
  registry.register<Record<string, never>>({
    name: 'admin_tasks_sync',
    description: 'Put renewals that are coming up (each inside its lead time) on your Reminders list, one reminder per expiry date, so the Schedule agent can find time for them. Creates nothing twice. Needs your approval.',
    permClass: 'CONFIRM',
    standingEligible: true,
    validate: (a) => unknownFields(a, []),
    describe: (_a, e) => {
      const n = ad(e).tasksNeeded();
      return { human: n.length ? `Add ${n.length} reminder${n.length === 1 ? '' : 's'} to your Hub Inbox: ${n.slice(0, 6).map((x) => `"${x.title}" (due ${x.due})`).join('; ')}${n.length > 6 ? ` and ${n.length - 6} more` : ''}. Nothing is renewed, paid or sent.` : 'Nothing is coming up that needs a reminder right now.', affectedParties: [], undoable: true };
    },
    fingerprint: (_a, e) => ad(e).tasksNeeded().map((x) => `${x.id}:${x.due}`).join(','),
    scopeFacts: () => ({ action: 'admin_tasks_sync' }),
    handler: async (_a, _c, e) => {
      const r = await ad(e).makeTasks();
      return { result: { made: r.made.map((m) => ({ title: m.title, due: m.due })), count: r.made.length, note: r.made.length ? 'They are on your Reminders list now.' : 'Nothing needed a reminder.' }, target: r.made.map((m) => m.taskId), undoInfo: r.made.length ? undoWith(e, { unmake: { made: r.made, before: r.before } }) : undefined };
    },
  });
}

export type { RecordRow };
