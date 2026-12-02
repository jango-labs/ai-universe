import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { exportEverything } from '../memory/export.ts';
import type { MemoryService } from '../memory/service.ts';
import type { ToolEnv, ToolRegistry } from '../permissions/registry.ts';
import { mayRead } from './schema.ts';
import { ContextService, evaluatePromotion, type Fact, type Source } from './service.ts';

const ctxOf = (env: ToolEnv): ContextService => env.context as ContextService;
const memOf = (env: ToolEnv): MemoryService => env.memory as MemoryService;
const digest = (v: unknown): string => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 24);
const short = (v: unknown): string => {
  const s = JSON.stringify(v);
  return s.length > 160 ? s.slice(0, 157) + '…' : s;
};

function presentFact(f: Fact): Record<string, unknown> {
  return { id: f.id, kind: 'fact', key: `${f.namespace}.${f.key}`, value: f.value, source: f.source, confidence: f.confidence, status: f.status, reason: f.reason };
}

/** Facts for one agent's view, honouring its policy. */
function viewFor(env: ToolEnv, agent: string, status: 'active' | 'proposed'): Fact[] {
  return ctxOf(env).listFacts({ status }).filter((f) => mayRead(agent, f.namespace, f.key, f.sensitivity));
}

export function registerContextTools(registry: ToolRegistry): void {
  registry.register<{ namespace?: string; key?: string }>({
    name: 'context_get',
    description: 'Read profile, preferences and state you are allowed to see.',
    permClass: 'READ',
    handler: (a, ctx, env) => {
      let rows = ctxOf(env).effective(ctx.agent);
      if (a.namespace) rows = rows.filter((r) => r.namespace === a.namespace);
      if (a.key) rows = rows.filter((r) => r.key === a.key);
      return { result: rows.map((r) => ({ key: `${r.namespace}.${r.key}`, value: r.value, origin: r.origin })), accessed: [{ source: 'context', count: rows.length }] };
    },
  });

  registry.register<{ query: string }>({
    name: 'context_search',
    description: 'Search what you are allowed to see in profile, preferences and memory.',
    permClass: 'READ',
    handler: (a, ctx, env) => {
      const q = String(a.query ?? '').toLowerCase().trim();
      if (!q) throw new Error('Give a word or phrase to search for.');
      const hits = ctxOf(env).effective(ctx.agent).filter((r) => `${r.namespace}.${r.key} ${JSON.stringify(r.value)}`.toLowerCase().includes(q)).map((r) => ({ key: `${r.namespace}.${r.key}`, value: r.value }));
      const mem = memOf(env).visibleTo(ctx.agent).filter((m) => m.summary.toLowerCase().includes(q)).map((m) => ({ id: m.id, summary: m.summary }));
      return { result: { facts: hits, memory: mem }, accessed: [{ source: 'context', count: hits.length + mem.length }] };
    },
  });

  interface ProposeArgs {
    namespace: string;
    key: string;
    value: unknown;
    reason?: string;
    source?: Source;
    confidence?: number;
    statedAsLasting?: boolean;
    triviallyRederivable?: boolean;
  }
  registry.register<ProposeArgs>({
    name: 'context_propose_update',
    description: 'Propose remembering a lasting fact or preference. It is NOT saved until you approve it.',
    permClass: 'PREPARE',
    auditView: (a) => ({ namespace: a.namespace, key: a.key, source: a.source ?? 'inferred', reason: a.reason ? '[reason given]' : null }),
    handler: (a, ctx, env) => {
      for (const k of Object.keys(a)) if (!['namespace', 'key', 'value', 'reason', 'source', 'confidence', 'statedAsLasting', 'triviallyRederivable'].includes(k)) throw new Error(`Unknown field "${k}". (Proposals cannot set their own status.)`);
      const verdict = evaluatePromotion({ likelyToMatterAgain: a.statedAsLasting !== false, triviallyRederivable: Boolean(a.triviallyRederivable), sensitiveWithoutNeed: false });
      if (!verdict.promote) throw new Error(`Not worth remembering: ${verdict.reasons.join(' ')}`);
      const r = ctxOf(env).propose({ namespace: a.namespace, key: a.key, value: a.value, reason: a.reason, source: a.source ?? 'inferred', confidence: a.confidence, agent: ctx.agent });
      if (r.noChange) return { result: { proposalId: null, message: 'That is already what I have on record. No change needed.' } };
      return { result: { proposalId: r.id, message: `Proposed: remember ${a.namespace}.${a.key} = ${short(a.value)}. Reply yes to apply it.` }, target: [r.id] };
    },
  });

  registry.register<{ proposalId: string }>({
    name: 'context_apply_update',
    description: 'Save a proposed fact after you approve.',
    permClass: 'CONFIRM',
    validate: (a, env) => {
      const f = ctxOf(env).getFact(a.proposalId);
      return f && f.status === 'proposed' ? null : 'That proposal is not waiting for a decision.';
    },
    describe: (a, env) => {
      const p = ctxOf(env).getFact(a.proposalId)!;
      const cur = ctxOf(env).activeFact(p.namespace, p.key);
      const now = cur ? `currently ${short(cur.value)}` : `currently ${short(ctxOf(env).value(p.namespace, p.key) ?? null)} (default)`;
      return { human: `Remember ${p.namespace}.${p.key}: ${short(p.value)} (${now}). Learned by ${p.source}, confidence ${p.confidence}${p.reason ? `. Why: ${p.reason}` : ''}. Undo: change or forget it.`, affectedParties: [], undoable: true };
    },
    fingerprint: (a, env) => {
      const p = ctxOf(env).getFact(a.proposalId);
      if (!p) throw new Error('Proposal no longer exists.');
      return digest([p.status, p.value, ctxOf(env).activeFact(p.namespace, p.key)?.id ?? null]);
    },
    handler: (a, _c, env) => {
      const f = ctxOf(env).apply(a.proposalId, 'owner');
      return { result: { saved: `${f.namespace}.${f.key}` }, target: [f.id], undoInfo: { supersededId: f.supersedes_id } };
    },
  });

  registry.register<{ proposalId: string }>({
    name: 'context_reject_update',
    description: 'Discard a proposed fact.',
    permClass: 'CONFIRM',
    standingEligible: true,
    scopeFacts: () => ({ action: 'reject_proposal' }),
    validate: (a, env) => (ctxOf(env).getFact(a.proposalId)?.status === 'proposed' ? null : 'That proposal is not waiting for a decision.'),
    describe: (a, env) => {
      const p = ctxOf(env).getFact(a.proposalId)!;
      return { human: `Discard the proposal to remember ${p.namespace}.${p.key} = ${short(p.value)}. Nothing else changes.`, affectedParties: [], undoable: false };
    },
    handler: (a, _c, env) => {
      ctxOf(env).reject(a.proposalId, 'owner');
      return { result: { discarded: a.proposalId }, target: [a.proposalId] };
    },
  });

  registry.register<{ status?: 'active' | 'proposed' }>({
    name: 'memory_list',
    description: 'What is remembered (or proposed) that you may see.',
    permClass: 'READ',
    handler: (a, ctx, env) => {
      const status = a.status ?? 'active';
      const facts = viewFor(env, ctx.agent, status).map(presentFact);
      const items = status === 'active' ? memOf(env).visibleTo(ctx.agent).map((m) => ({ id: m.id, kind: 'memory', type: m.type, summary: m.summary })) : [];
      return { result: { facts, memory: items }, accessed: [{ source: 'memory', count: facts.length + items.length }] };
    },
  });

  registry.register<{ query: string }>({
    name: 'memory_search',
    description: 'Search what is remembered.',
    permClass: 'READ',
    handler: (a, ctx, env) => {
      const q = String(a.query ?? '').toLowerCase().trim();
      if (!q) throw new Error('Give a word or phrase to search for.');
      const facts = viewFor(env, ctx.agent, 'active').filter((f) => `${f.namespace}.${f.key} ${JSON.stringify(f.value)}`.toLowerCase().includes(q)).map(presentFact);
      const items = memOf(env).visibleTo(ctx.agent).filter((m) => m.summary.toLowerCase().includes(q)).map((m) => ({ id: m.id, kind: 'memory', summary: m.summary }));
      return { result: { facts, memory: items }, accessed: [{ source: 'memory', count: facts.length + items.length }] };
    },
  });

  registry.register<{ id: string; value: unknown }>({
    name: 'memory_correct',
    description: 'Change a remembered fact to a value you state.',
    permClass: 'CONFIRM',
    auditView: (a) => ({ id: a.id, value: '[omitted]' }),
    validate: (a, env) => {
      const f = ctxOf(env).getFact(a.id);
      if (f) {
        if (f.status !== 'active') return 'Only a current fact can be corrected.';
        try { ctxOf(env).validate(f.namespace, f.key, a.value); } catch (e) { return (e as Error).message; }
        return null;
      }
      const m = memOf(env).get(a.id);
      if (!m) return 'No such item.';
      return typeof a.value === 'string' && a.value.trim() ? null : 'A memory is corrected with new text.';
    },
    describe: (a, env) => {
      const f = ctxOf(env).getFact(a.id);
      if (f) return { human: `Change ${f.namespace}.${f.key} from ${short(f.value)} to ${short(a.value)}. The old value is kept as history until you delete it.`, affectedParties: [], undoable: true };
      return { human: `Correct the memory "${memOf(env).get(a.id)!.summary}" to the new text you gave.`, affectedParties: [], undoable: true };
    },
    fingerprint: (a, env) => digest(ctxOf(env).getFact(a.id) ?? memOf(env).get(a.id) ?? null),
    handler: (a, _c, env) => {
      const f = ctxOf(env).getFact(a.id);
      if (f) {
        const n = ctxOf(env).correct(a.id, a.value, 'owner');
        return { result: { changed: `${n.namespace}.${n.key}` }, target: [n.id], undoInfo: { previousId: f.id } };
      }
      const m = memOf(env).correct(a.id, String(a.value));
      return { result: { changed: m.summary }, target: [m.id] };
    },
  });

  registry.register<{ id: string }>({
    name: 'memory_delete',
    description: 'Forget a fact or memory, including its history. Always asks.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, env) => (ctxOf(env).getFact(a.id) || memOf(env).get(a.id) ? null : 'No such item.'),
    describe: (a, env) => {
      const f = ctxOf(env).getFact(a.id);
      if (f) {
        const n = ctxOf(env).listFacts().filter((x) => x.namespace === f.namespace && x.key === f.key).length;
        return { human: `FORGET ${f.namespace}.${f.key} and its ${n} stored version(s)/proposal(s). A copy is kept for 30 days in case you change your mind, then it is gone.`, affectedParties: [], undoable: false };
      }
      return { human: `FORGET the memory "${memOf(env).get(a.id)!.summary}". A copy is kept for 30 days, then it is gone.`, affectedParties: [], undoable: false };
    },
    fingerprint: (a, env) => digest(ctxOf(env).getFact(a.id) ?? memOf(env).get(a.id) ?? null),
    handler: (a, _c, env) => {
      if (ctxOf(env).getFact(a.id)) {
        const r = ctxOf(env).forget(a.id);
        return { result: { forgotten: true, removed: r.removed }, target: [a.id], undoInfo: { deletedSnapshot: r.snapshotId } };
      }
      const snap = memOf(env).forget(a.id);
      return { result: { forgotten: true, removed: 1 }, target: [a.id], undoInfo: { deletedSnapshot: snap } };
    },
  });

  registry.register<{ folder: string }>({
    name: 'data_export',
    description: 'Write a readable copy of all Hub data to a folder you choose.',
    permClass: 'CONFIRM',
    validate: (a, env) => {
      if (typeof a.folder !== 'string' || !path.isAbsolute(a.folder) || a.folder.includes('\0') || a.folder.split(path.sep).includes('..')) return 'Give a full folder path (starting with /), without "..".';
      const f = path.resolve(a.folder);
      const data = path.resolve(env.config.dataDir);
      if (f === data || f.startsWith(data + path.sep)) return 'Choose a folder outside the Hub data folder.';
      if (/^\/(System|usr|bin|sbin|etc|private|Library)(\/|$)/.test(f)) return 'That is a system folder. Choose a folder in your own space.';
      if (!fs.existsSync(path.dirname(f))) return 'The parent of that folder does not exist.';
      return null;
    },
    describe: (a) => ({ human: `Write a readable copy of ALL Hub data (calendar index, tasks, memory, history, audit log; no passwords or tokens) into ${path.resolve(a.folder)}/hub-export-<date>. Anyone who can open that folder can read it.`, affectedParties: [], undoable: true }),
    handler: (a, _c, env) => {
      fs.mkdirSync(path.resolve(a.folder), { recursive: true, mode: 0o700 });
      const dir = exportEverything(env.db, path.resolve(a.folder), env.clock, ctxOf(env), memOf(env), env.documents as never, env.health as never, env.finance as never);
      return { result: { exportedTo: dir }, target: [dir], undoInfo: { deleteFolder: dir } };
    },
  });
}
