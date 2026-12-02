import crypto from 'node:crypto';
import type { Clock } from '../clock.ts';
import type { Db } from '../db/index.ts';
import {
  AGENT_POLICIES, KEY_SPECS, SENSITIVITIES, ZONE_OF_NAMESPACE, mayRead, specFor, stricter,
  type Sensitivity, type Zone,
} from './schema.ts';

export type Source = 'user' | 'observed' | 'inferred';
export type FactStatus = 'active' | 'proposed' | 'rejected' | 'superseded';

export interface Fact {
  id: string;
  zone: Zone;
  namespace: string;
  key: string;
  value: unknown;
  sensitivity: Sensitivity;
  source: Source;
  confidence: number;
  status: FactStatus;
  owner_agent: string;
  reason: string | null;
  supersedes_id: string | null;
  created_at: string;
  updated_at: string;
  decided_at: string | null;
  decided_by: string | null;
}

interface FactRow extends Omit<Fact, 'value'> {
  value: string;
}

export class ContextError extends Error {}

export interface ProposalInput {
  namespace: string;
  key: string;
  value: unknown;
  source: Source;
  confidence?: number;
  reason?: string;
  /** Who is proposing. 'owner' means you, directly. */
  agent: string;
  sensitivity?: Sensitivity;
}

export interface PromotionInput {
  /** Will this matter again later? */
  likelyToMatterAgain: boolean;
  /** Could it be worked out again from calendar/tasks anyway? */
  triviallyRederivable: boolean;
  /** Is it sensitive without a real need for it to be kept? */
  sensitiveWithoutNeed: boolean;
}

/** The "durable & useful" test (Design §5.3): (a) likely to matter again, (b) not trivially re-derivable, (c) not sensitive-without-need. */
export function evaluatePromotion(p: PromotionInput): { promote: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!p.likelyToMatterAgain) reasons.push('It is unlikely to matter again.');
  if (p.triviallyRederivable) reasons.push('It can easily be worked out again, so there is no need to store it.');
  if (p.sensitiveWithoutNeed) reasons.push('It is sensitive and there is no clear need to keep it.');
  return { promote: reasons.length === 0, reasons };
}

const parse = (r: FactRow): Fact => ({ ...r, value: JSON.parse(r.value) as unknown });

export class ContextService {
  private db: Db;
  private clock: Clock;
  constructor(db: Db, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }
  private now(): string {
    return this.clock.now().toISOString();
  }

  private checkKey(namespace: string, key: string, value: unknown): { zone: Zone; sensitivity: Sensitivity } {
    const zone = ZONE_OF_NAMESPACE[namespace];
    const spec = specFor(namespace, key);
    if (!zone || !spec) {
      const known = Object.keys(KEY_SPECS).filter((k) => k.startsWith(`${namespace}.`)).map((k) => k.split('.')[1]);
      throw new ContextError(`"${namespace}.${key}" is not something the Hub stores.${known.length ? ` Known keys for ${namespace}: ${known.join(', ')}.` : ''}`);
    }
    const bad = spec.validate(value);
    if (bad) throw new ContextError(`${namespace}.${key}: ${bad}`);
    return { zone, sensitivity: spec.sensitivity };
  }

  /** Check a value without storing anything. Throws a plain-language message if it is not acceptable. */
  validate(namespace: string, key: string, value: unknown): void {
    this.checkKey(namespace, key, value);
  }

  private listeners: ((namespace: string, key: string) => void)[] = [];
  /** Lets other services react when a fact changes (for example the calendar privacy rules). */
  onChange(fn: (namespace: string, key: string) => void): void {
    this.listeners.push(fn);
  }
  private changed(namespace: string, key: string): void {
    for (const l of this.listeners) l(namespace, key);
  }

  // ---------- reading ----------

  private rows(where: string, ...args: (string | number)[]): Fact[] {
    return (this.db.prepare(`SELECT * FROM context_facts WHERE ${where} ORDER BY namespace, key, created_at`).all(...args) as unknown as FactRow[]).map(parse);
  }

  /** Owner-level view (nothing filtered). */
  listFacts(filter: { status?: FactStatus; namespace?: string; zone?: Zone } = {}): Fact[] {
    const w: string[] = ['1=1'];
    const a: string[] = [];
    if (filter.status) { w.push('status = ?'); a.push(filter.status); }
    if (filter.namespace) { w.push('namespace = ?'); a.push(filter.namespace); }
    if (filter.zone) { w.push('zone = ?'); a.push(filter.zone); }
    return this.rows(w.join(' AND '), ...a);
  }

  getFact(id: string): Fact | null {
    const r = this.db.prepare('SELECT * FROM context_facts WHERE id = ?').get(id) as FactRow | undefined;
    return r ? parse(r) : null;
  }

  activeFact(namespace: string, key: string): Fact | null {
    const r = this.db.prepare("SELECT * FROM context_facts WHERE namespace = ? AND key = ? AND status = 'active'").get(namespace, key) as FactRow | undefined;
    return r ? parse(r) : null;
  }

  /** Active value for a key, falling back to the built-in default. */
  value<T = unknown>(namespace: string, key: string): T | undefined {
    const f = this.activeFact(namespace, key);
    if (f) return f.value as T;
    return specFor(namespace, key)?.default as T | undefined;
  }

  /** Everything the owner has set plus defaults, with where each value came from. */
  effective(agent: string | 'owner' = 'owner'): { namespace: string; key: string; value: unknown; origin: 'default' | 'you' | 'approved'; sensitivity: Sensitivity }[] {
    const out: { namespace: string; key: string; value: unknown; origin: 'default' | 'you' | 'approved'; sensitivity: Sensitivity }[] = [];
    const active = new Map(this.listFacts({ status: 'active' }).map((f) => [`${f.namespace}.${f.key}`, f]));
    for (const [full, spec] of Object.entries(KEY_SPECS)) {
      const [ns, key] = full.split('.') as [string, string];
      const f = active.get(full);
      // Judge visibility by the tag actually on the stored fact (it may be stricter than the key's usual tag).
      if (agent !== 'owner' && !mayRead(agent, ns, key, f ? f.sensitivity : spec.sensitivity)) continue;
      if (f) out.push({ namespace: ns, key, value: f.value, origin: f.source === 'user' ? 'you' : 'approved', sensitivity: f.sensitivity });
      else if (spec.default !== undefined) out.push({ namespace: ns, key, value: spec.default, origin: 'default', sensitivity: spec.sensitivity });
    }
    // State entries have no fixed keys.
    for (const f of active.values()) {
      if (f.zone === 'state' && (agent === 'owner' || mayRead(agent, f.namespace, f.key, f.sensitivity))) out.push({ namespace: f.namespace, key: f.key, value: f.value, origin: 'you', sensitivity: f.sensitivity });
    }
    return out;
  }

  /** Facts an agent is allowed to see. Protected tags, other agents' namespaces, and unlisted 'personal' fields are filtered out here. */
  visibleActiveFacts(agent: string): Fact[] {
    return this.listFacts({ status: 'active' }).filter((f) => mayRead(agent, f.namespace, f.key, f.sensitivity));
  }

  // ---------- writing ----------

  /** You, directly (onboarding file or terminal). Never used for guesses. */
  setActive(input: { namespace: string; key: string; value: unknown; decidedBy: string; reason?: string; sensitivity?: Sensitivity }): Fact {
    const { zone, sensitivity } = this.checkKey(input.namespace, input.key, input.value);
    return this.activate({ zone, namespace: input.namespace, key: input.key, value: input.value, sensitivity: input.sensitivity ? stricter(sensitivity, input.sensitivity) : sensitivity, source: 'user', confidence: 1, agent: 'hub', reason: input.reason ?? null, supersedesProposal: null, decidedBy: input.decidedBy });
  }

  /** Anything an agent learns or guesses lands here, as a proposal. Never active until you approve. */
  propose(input: ProposalInput): { id: string; noChange: boolean } {
    const { zone, sensitivity } = this.checkKey(input.namespace, input.key, input.value);
    if (input.agent !== 'owner') {
      const pol = AGENT_POLICIES[input.agent];
      if (!pol) throw new ContextError(`Unknown agent "${input.agent}".`);
      if (!pol.proposeNamespaces.includes(input.namespace)) throw new ContextError(`${input.agent} may not propose changes to "${input.namespace}".`);
    }
    const sens = input.sensitivity ? stricter(sensitivity, input.sensitivity) : sensitivity;
    if (input.agent !== 'owner' && sens.startsWith('protected')) throw new ContextError('Protected (health, finance, identity) information is never stored on an agent\'s proposal.');
    if (!['user', 'observed', 'inferred'].includes(input.source)) throw new ContextError('source must be user, observed or inferred.');
    const conf = input.confidence ?? (input.source === 'user' ? 1 : 0.5);
    if (!(conf >= 0 && conf <= 1)) throw new ContextError('confidence must be between 0 and 1.');
    const cur = this.activeFact(input.namespace, input.key);
    if (cur && JSON.stringify(cur.value) === JSON.stringify(input.value)) return { id: cur.id, noChange: true };
    // Same proposal already waiting? Do not pile up duplicates.
    const dup = this.listFacts({ status: 'proposed', namespace: input.namespace }).find((f) => f.key === input.key && JSON.stringify(f.value) === JSON.stringify(input.value));
    if (dup) return { id: dup.id, noChange: false };
    const id = crypto.randomUUID();
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO context_facts (id, zone, namespace, key, value, sensitivity, source, confidence, status, owner_agent, reason, supersedes_id, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?, 'proposed', ?,?,?,?,?)`,
      )
      .run(id, zone, input.namespace, input.key, JSON.stringify(input.value), sens, input.source, conf, input.agent, input.reason ?? null, cur?.id ?? null, now, now);
    return { id, noChange: false };
  }

  /** You approve a proposal: it replaces the current value (which is kept as history). */
  apply(id: string, decidedBy: string): Fact {
    const p = this.getFact(id);
    if (!p || p.status !== 'proposed') throw new ContextError('That proposal is not waiting for a decision.');
    this.checkKey(p.namespace, p.key, p.value); // rules may have changed since it was proposed
    return this.activate({ zone: p.zone, namespace: p.namespace, key: p.key, value: p.value, sensitivity: p.sensitivity, source: p.source, confidence: p.confidence, agent: p.owner_agent, reason: p.reason, supersedesProposal: p.id, decidedBy });
  }

  reject(id: string, decidedBy: string): void {
    const r = this.db.prepare("UPDATE context_facts SET status='rejected', decided_at=?, decided_by=?, updated_at=? WHERE id=? AND status='proposed'").run(this.now(), decidedBy, this.now(), id);
    if (Number(r.changes) !== 1) throw new ContextError('That proposal is not waiting for a decision.');
  }

  /** "That's wrong, change it to..." — you state the new value; the old one becomes history. */
  correct(id: string, value: unknown, decidedBy: string): Fact {
    const f = this.getFact(id);
    if (!f || f.status !== 'active') throw new ContextError('Only a current (active) fact can be corrected.');
    this.checkKey(f.namespace, f.key, value);
    return this.activate({ zone: f.zone, namespace: f.namespace, key: f.key, value, sensitivity: f.sensitivity, source: 'user', confidence: 1, agent: f.owner_agent, reason: 'corrected by you', supersedesProposal: null, decidedBy });
  }

  private activate(a: { zone: Zone; namespace: string; key: string; value: unknown; sensitivity: Sensitivity; source: Source; confidence: number; agent: string; reason: string | null; supersedesProposal: string | null; decidedBy: string }): Fact {
    const now = this.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const cur = this.db.prepare("SELECT * FROM context_facts WHERE namespace = ? AND key = ? AND status = 'active'").get(a.namespace, a.key) as FactRow | undefined;
      if (cur) this.db.prepare("UPDATE context_facts SET status='superseded', valid_to=?, updated_at=? WHERE id=?").run(now, now, cur.id);
      let id: string;
      if (a.supersedesProposal) {
        id = a.supersedesProposal;
        this.db.prepare("UPDATE context_facts SET status='active', supersedes_id=?, valid_from=?, decided_at=?, decided_by=?, updated_at=? WHERE id=?").run(cur?.id ?? null, now, now, a.decidedBy, now, id);
      } else {
        id = crypto.randomUUID();
        this.db
          .prepare(
            `INSERT INTO context_facts (id, zone, namespace, key, value, sensitivity, source, confidence, status, valid_from, owner_agent, reason, supersedes_id, created_at, updated_at, decided_at, decided_by)
             VALUES (?,?,?,?,?,?,?,?, 'active', ?,?,?,?,?,?,?,?)`,
          )
          .run(id, a.zone, a.namespace, a.key, JSON.stringify(a.value), a.sensitivity, a.source, a.confidence, now, a.agent, a.reason, cur?.id ?? null, now, now, now, a.decidedBy);
      }
      if (a.namespace === 'scheduling' || a.namespace === 'notifications') {
        this.db
          .prepare('INSERT INTO scheduling_preferences_log (id, fact_id, namespace, key, old_value, new_value, reason, source, changed_at) VALUES (?,?,?,?,?,?,?,?,?)')
          .run(crypto.randomUUID(), id, a.namespace, a.key, cur ? cur.value : null, JSON.stringify(a.value), a.reason, a.source, now);
      }
      this.db.exec('COMMIT');
      this.changed(a.namespace, a.key);
      return this.getFact(id)!;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** Delete a fact and ALL its history (active, superseded, proposed, rejected). A 30-day snapshot is kept. */
  forget(id: string, snapshotDays = 30): { snapshotId: string; removed: number } {
    const f = this.getFact(id);
    if (!f) throw new ContextError('No such item.');
    const all = this.rows('namespace = ? AND key = ?', f.namespace, f.key);
    const snap = crypto.randomUUID();
    const now = this.clock.now();
    this.db.prepare('INSERT INTO deleted_snapshots (id, kind, apple_id, payload, deleted_at, expires_at) VALUES (?,?,?,?,?,?)')
      .run(snap, 'context', `${f.namespace}.${f.key}`, JSON.stringify(all), now.toISOString(), new Date(now.getTime() + snapshotDays * 86400_000).toISOString());
    this.db.prepare('DELETE FROM context_facts WHERE namespace = ? AND key = ?').run(f.namespace, f.key);
    this.db.prepare('DELETE FROM scheduling_preferences_log WHERE namespace = ? AND key = ?').run(f.namespace, f.key);
    this.changed(f.namespace, f.key);
    return { snapshotId: snap, removed: all.length };
  }

  /** End a current state entry (for example an away period) without deleting it: it becomes history. */
  endState(namespace: string, key: string, decidedBy: string): boolean {
    const now = this.now();
    const r = this.db.prepare("UPDATE context_facts SET status='superseded', valid_to=?, decided_by=?, updated_at=? WHERE zone='state' AND namespace=? AND key=? AND status='active'").run(now, decidedBy, now, namespace, key);
    if (Number(r.changes) === 1) this.changed(namespace, key);
    return Number(r.changes) === 1;
  }

  /** Proposals nobody answered for a long time quietly lapse. */
  lapseStaleProposals(days = 60): number {
    const cutoff = new Date(this.clock.now().getTime() - days * 86400_000).toISOString();
    const r = this.db.prepare("UPDATE context_facts SET status='rejected', decided_by='expired', decided_at=?, updated_at=? WHERE status='proposed' AND created_at < ?").run(this.now(), this.now(), cutoff);
    return Number(r.changes);
  }

  stats(): { activeFacts: number; pendingProposals: number } {
    const a = this.db.prepare("SELECT COUNT(*) AS n FROM context_facts WHERE status='active'").get() as { n: number };
    const p = this.db.prepare("SELECT COUNT(*) AS n FROM context_facts WHERE status='proposed'").get() as { n: number };
    return { activeFacts: a.n, pendingProposals: p.n };
  }

  /** Valid sensitivity tag? */
  static isSensitivity(s: unknown): s is Sensitivity {
    return typeof s === 'string' && (SENSITIVITIES as readonly string[]).includes(s);
  }
}
