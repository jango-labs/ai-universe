import crypto from 'node:crypto';
import type { Clock } from '../clock.ts';
import type { Db } from '../db/index.ts';
import type { ToolDef, ToolRegistry } from './registry.ts';

export type ConditionOp = 'eq' | 'in' | 'absent';
export interface Condition {
  field: string;
  op: ConditionOp;
  value?: unknown;
}

export interface GrantRow {
  id: string;
  description: string;
  agent: string;
  tool: string;
  scope_conditions: string;
  max_per_day: number | null;
  expires_at: string | null;
  created_at: string;
  created_by_confirmation_id: string;
  last_used_at: string | null;
  times_used: number;
  review_due_at: string;
  revoked_at: string | null;
}

export class GrantNotAllowedError extends Error {}

const REVIEW_DAYS = 90;

export interface GrantInput {
  description: string;
  agent: string;
  tool: string;
  scope: Condition[];
  maxPerDay?: number | null;
  expiresAt?: string | null;
  createdByConfirmationId: string;
}

export function validateScope(scope: unknown): Condition[] {
  if (!Array.isArray(scope) || scope.length === 0) throw new GrantNotAllowedError('A standing permission needs at least one scope condition (it must be narrow).');
  return scope.map((c) => {
    if (typeof c !== 'object' || c === null) throw new GrantNotAllowedError('Bad scope condition.');
    const { field, op, value } = c as Condition;
    if (typeof field !== 'string' || !field) throw new GrantNotAllowedError('Scope condition needs a field.');
    if (op !== 'eq' && op !== 'in' && op !== 'absent') throw new GrantNotAllowedError(`Unknown condition operator "${String(op)}".`);
    if (op === 'in' && !Array.isArray(value)) throw new GrantNotAllowedError('"in" conditions need a list.');
    return { field, op, value };
  });
}

/** Hard rules live here: only eligible tools, only through an approved confirmation, only narrow scopes. */
export function createGrant(db: Db, clock: Clock, registry: ToolRegistry, input: GrantInput): string {
  const tool = registry.get(input.tool);
  if (!tool) throw new GrantNotAllowedError(`Unknown tool "${input.tool}".`);
  if (tool.permClass === 'CONFIRM_ALWAYS') throw new GrantNotAllowedError(`"${input.tool}" always requires confirmation and can never become a standing permission.`);
  if (tool.permClass !== 'CONFIRM' || !tool.standingEligible) throw new GrantNotAllowedError(`"${input.tool}" is not eligible for a standing permission.`);
  const conf = db.prepare('SELECT status FROM pending_confirmations WHERE id = ?').get(input.createdByConfirmationId) as { status: string } | undefined;
  if (!conf || conf.status !== 'approved') throw new GrantNotAllowedError('A standing permission can only be created from an approved confirmation.');
  const scope = validateScope(input.scope);
  if (input.maxPerDay != null && !(Number.isInteger(input.maxPerDay) && input.maxPerDay > 0)) throw new GrantNotAllowedError('maxPerDay must be a positive whole number.');
  const now = clock.now();
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO permission_grants (id, description, agent, tool, scope_conditions, max_per_day, expires_at, created_at,
       created_by_confirmation_id, review_due_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id, input.description, input.agent, input.tool, JSON.stringify(scope), input.maxPerDay ?? null, input.expiresAt ?? null,
    now.toISOString(), input.createdByConfirmationId, new Date(now.getTime() + REVIEW_DAYS * 86400_000).toISOString(),
  );
  return id;
}

export function revokeGrant(db: Db, clock: Clock, id: string): boolean {
  const r = db.prepare('UPDATE permission_grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(clock.now().toISOString(), id);
  return Number(r.changes) === 1;
}

export function listGrants(db: Db, includeRevoked = false): GrantRow[] {
  const sql = includeRevoked ? 'SELECT * FROM permission_grants ORDER BY created_at' : 'SELECT * FROM permission_grants WHERE revoked_at IS NULL ORDER BY created_at';
  return db.prepare(sql).all() as unknown as GrantRow[];
}

function conditionHolds(c: Condition, facts: Record<string, unknown>): boolean {
  const v = facts[c.field];
  if (c.op === 'absent') return v === undefined || v === null || v === false || (Array.isArray(v) && v.length === 0);
  if (c.op === 'eq') return v !== undefined && v === c.value;
  if (c.op === 'in') return v !== undefined && Array.isArray(c.value) && c.value.includes(v);
  return false;
}

/** Find an active grant that matches this exact call, or null. */
export function findMatchingGrant(db: Db, clock: Clock, tool: ToolDef, agent: string, args: unknown): GrantRow | null {
  if (!tool.standingEligible || !tool.scopeFacts) return null;
  const facts = tool.scopeFacts(args);
  const nowIso = clock.now().toISOString();
  const rows = db.prepare('SELECT * FROM permission_grants WHERE tool = ? AND agent = ? AND revoked_at IS NULL').all(tool.name, agent) as unknown as GrantRow[];
  for (const g of rows) {
    if (g.expires_at && g.expires_at <= nowIso) continue;
    const conds = JSON.parse(g.scope_conditions) as Condition[];
    if (!conds.length || !conds.every((c) => conditionHolds(c, facts))) continue;
    if (g.max_per_day != null) {
      const since = new Date(clock.now().getTime() - 86400_000).toISOString();
      const used = db
        .prepare("SELECT COUNT(*) AS n FROM audit_log WHERE standing_permission_id = ? AND result IN ('success','partial') AND ts_utc >= ?")
        .get(g.id, since) as { n: number };
      if (used.n >= g.max_per_day) continue;
    }
    return g;
  }
  return null;
}

export function noteGrantUsed(db: Db, clock: Clock, id: string): void {
  db.prepare('UPDATE permission_grants SET times_used = times_used + 1, last_used_at = ? WHERE id = ?').run(clock.now().toISOString(), id);
}
