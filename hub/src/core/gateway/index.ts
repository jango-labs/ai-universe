import { mayCall } from '../../agents/scope.ts';
import crypto from 'node:crypto';
import type { Clock } from '../clock.ts';
import type { HubConfig } from '../config.ts';
import type { Db } from '../db/index.ts';
import type { AuditService } from '../audit/index.ts';
import type { Logger } from '../log.ts';
import { findMatchingGrant, noteGrantUsed, type GrantRow } from '../permissions/grants.ts';
import {
  UNTRUSTED_ORIGINS,
  type HandlerOutput,
  type PermClass,
  type ToolContext,
  type ToolDef,
  type ToolEnv,
  type ToolRegistry,
} from '../permissions/registry.ts';

export type GatewayResult =
  | { status: 'ok'; result: unknown; auditId: string; viaGrant?: string }
  | { status: 'prepared'; result: unknown; draftId: string; auditId: string }
  | { status: 'pending_confirmation'; confirmationId: string; description: string; expiresAt: string; auditId: string }
  | { status: 'denied'; reason: string; auditId: string }
  | { status: 'error'; error: string; auditId: string };

export interface Approver {
  /** Channels the AI's tool connection can never use. */
  channel: 'cli' | 'device' | 'local_ui';
  name: string;
  deviceId?: string;
}

export type DecisionResult =
  | { status: 'approved'; result: GatewayResult }
  | { status: 'rejected' | 'expired' | 'invalidated' | 'not_pending' | 'not_found' | 'refused'; reason?: string };

interface ConfirmationRow {
  id: string;
  agent: string;
  tool: string;
  proposed_action: string;
  human_description: string;
  affected_parties: string;
  undoable: number;
  data_fingerprint: string;
  origin: string;
  perm_class: string;
  status: string;
  created_at: string;
  expires_at: string;
}

export interface GatewayDeps {
  db: Db;
  registry: ToolRegistry;
  audit: AuditService;
  clock: Clock;
  config: HubConfig;
  log: Logger;
  extraEnv?: Record<string, unknown>;
}

export class Gateway {
  private d: GatewayDeps;
  private env: ToolEnv;

  constructor(deps: GatewayDeps) {
    this.d = deps;
    this.env = { db: deps.db, clock: deps.clock, config: deps.config, log: deps.log, audit: deps.audit, registry: deps.registry, ...deps.extraEnv };
  }

  /** The only way to run a tool. */
  async invoke(toolName: string, args: unknown, ctx: ToolContext): Promise<GatewayResult> {
    const tool = this.d.registry.get(toolName);
    if (!tool) {
      const auditId = this.d.audit.write({
        agent: ctx.agent, triggerKind: ctx.origin, triggerRef: ctx.triggerRef, tool: toolName, permissionLevel: 'UNKNOWN',
        confirmationRequired: false, actionPerformed: 'rejected unknown tool', result: 'denied', error: 'unknown tool', actorDevice: ctx.deviceId,
      });
      return { status: 'denied', reason: `Unknown tool "${toolName}".`, auditId };
    }
    if (!mayCall(ctx.agent, toolName)) {
      const auditId = this.audit(tool, ctx, args, { performed: 'blocked: that agent may not use this tool', result: 'denied', error: 'wrong agent' });
      return { status: 'denied', reason: `The "${ctx.agent}" agent is not allowed to use "${toolName}".`, auditId };
    }
    const tainted = Boolean(ctx.tainted) || UNTRUSTED_ORIGINS.has(ctx.origin);

    if (tool.guard) {
      let why: string | null = null;
      try { why = tool.guard(ctx, this.env); } catch (e) { why = e instanceof Error ? e.message : String(e); }
      if (why) {
        const auditId = this.audit(tool, ctx, {}, { performed: 'refused: not allowed to see this data', result: 'denied', error: 'guarded' });
        return { status: 'denied', reason: why, auditId };
      }
    }

    if (tool.validate) {
      let problem: string | null = null;
      try {
        problem = await tool.validate(args, this.env);
      } catch (e) {
        problem = e instanceof Error ? e.message : String(e);
      }
      if (problem) {
        const auditId = this.audit(tool, ctx, args, { performed: 'refused: invalid request', result: 'denied', error: problem });
        return { status: 'denied', reason: problem, auditId };
      }
    }
    let permClass = tool.permClass;
    if (tool.classify) {
      try {
        permClass = await tool.classify(args, this.env);
      } catch (e) {
        // If we cannot work out how risky this is, treat it as the riskiest kind.
        permClass = 'CONFIRM_ALWAYS';
        this.d.log.warn('classify failed; using CONFIRM_ALWAYS', { tool: tool.name });
      }
    }

    switch (permClass) {
      case 'DISABLED': {
        const auditId = this.audit(tool, ctx, args, { performed: 'blocked: disabled in this version', result: 'denied', error: 'disabled' });
        return { status: 'denied', reason: `"${tool.name}" is disabled in this version.`, auditId };
      }
      case 'READ':
        return this.execute(tool, args, ctx, { permClass });
      case 'PREPARE': {
        const r = await this.execute(tool, args, ctx, { prepare: true, permClass });
        return r;
      }
      case 'CONFIRM':
      case 'CONFIRM_ALWAYS': {
        let grant: GrantRow | null = null;
        if (permClass === 'CONFIRM' && tool.standingEligible && !tainted) {
          grant = findMatchingGrant(this.d.db, this.d.clock, tool, ctx.agent, args);
        }
        if (grant) return this.execute(tool, args, ctx, { grant, permClass });
        return this.propose(tool, args, ctx, permClass);
      }
    }
  }

  // ---------- confirmations ----------

  listConfirmations(status: string = 'pending'): ConfirmationRow[] {
    this.expireStale();
    return this.d.db.prepare('SELECT * FROM pending_confirmations WHERE status = ? ORDER BY created_at').all(status) as unknown as ConfirmationRow[];
  }

  expireStale(): number {
    const nowIso = this.d.clock.now().toISOString();
    const rows = this.d.db.prepare("SELECT * FROM pending_confirmations WHERE status = 'pending' AND expires_at <= ?").all(nowIso) as unknown as ConfirmationRow[];
    let n = 0;
    for (const r of rows) {
      const u = this.d.db.prepare("UPDATE pending_confirmations SET status='expired', resolved_at=? WHERE id=? AND status='pending'").run(nowIso, r.id);
      if (Number(u.changes) === 1) {
        this.auditForRow(r, 'confirmation expired without a decision', 'canceled', null, 'expired');
        n++;
      }
    }
    return n;
  }

  async decide(id: string, decision: 'approve' | 'reject', approver: Approver): Promise<DecisionResult> {
    if (!['cli', 'device', 'local_ui'].includes(approver.channel)) return { status: 'refused', reason: 'Approvals must come from an owner channel.' };
    if (approver.channel === 'device' && !approver.deviceId) return { status: 'refused', reason: 'Device approvals must identify the device.' };
    this.expireStale();
    const row = this.d.db.prepare('SELECT * FROM pending_confirmations WHERE id = ?').get(id) as ConfirmationRow | undefined;
    if (!row) return { status: 'not_found' };
    if (row.status === 'expired') return { status: 'expired' };
    if (row.status !== 'pending') return { status: 'not_pending', reason: `Already ${row.status}.` };
    const nowIso = this.d.clock.now().toISOString();
    const by = approver.name;
    const dev = approver.deviceId ?? null;

    if (decision === 'reject') {
      const u = this.d.db.prepare("UPDATE pending_confirmations SET status='rejected', resolved_at=?, resolved_by=?, resolved_via_device=? WHERE id=? AND status='pending'").run(nowIso, by, dev, id);
      if (Number(u.changes) !== 1) return { status: 'not_pending' };
      this.auditForRow(row, 'confirmation rejected by owner', 'canceled', dev, 'rejected');
      return { status: 'rejected' };
    }

    const tool = this.d.registry.get(row.tool);
    if (!tool) return { status: 'refused', reason: 'Tool no longer exists.' };
    const args = JSON.parse(row.proposed_action) as unknown;
    const fpNow = tool.fingerprint ? await tool.fingerprint(args, this.env) : '';
    if (fpNow !== row.data_fingerprint) {
      this.d.db.prepare("UPDATE pending_confirmations SET status='invalidated', resolved_at=?, resolved_by=?, resolved_via_device=? WHERE id=? AND status='pending'").run(nowIso, by, dev, id);
      this.auditForRow(row, 'confirmation invalidated: underlying data changed since it was proposed', 'canceled', dev, 'invalidated');
      return { status: 'invalidated', reason: 'The underlying data changed since this was proposed. It needs to be proposed again.' };
    }
    // Claim exactly once.
    const claim = this.d.db.prepare("UPDATE pending_confirmations SET status='approved', resolved_at=?, resolved_by=?, resolved_via_device=? WHERE id=? AND status='pending'").run(nowIso, by, dev, id);
    if (Number(claim.changes) !== 1) return { status: 'not_pending' };
    const ctx: ToolContext = { agent: row.agent, origin: 'confirmation', confirmationId: id, deviceId: dev ?? undefined, triggerRef: id };
    const result = await this.execute(tool, args, ctx, { confirmationId: id, viaApprover: dev ?? by, permClass: row.perm_class as PermClass });
    if (result.status === 'error') this.d.db.prepare("UPDATE pending_confirmations SET status='failed' WHERE id=?").run(id);
    return { status: 'approved', result };
  }

  // ---------- internals ----------

  private async propose(tool: ToolDef, args: unknown, ctx: ToolContext, permClass: PermClass): Promise<GatewayResult> {
    let desc: { human: string; affectedParties?: string[]; undoable?: boolean };
    let fp: string;
    try {
      desc = tool.describe ? await tool.describe(args, this.env) : { human: `Run ${tool.name}`, affectedParties: [], undoable: false };
      fp = tool.fingerprint ? await tool.fingerprint(args, this.env) : '';
    } catch (e) {
      // If we cannot check the current state (e.g. the calendar is unreachable) we do not propose anything.
      const reason = e instanceof Error ? e.message : String(e);
      const auditId = this.audit(tool, ctx, args, { performed: 'not proposed: could not check current state', result: 'denied', error: reason, permClass });
      return { status: 'denied', reason: `Could not check the current state, so nothing was proposed: ${reason}`, auditId };
    }
    const id = crypto.randomUUID();
    const now = this.d.clock.now();
    const expires = new Date(now.getTime() + this.d.config.confirmations.expiryHours * 3600_000).toISOString();
    const auditId = this.audit(tool, ctx, args, { performed: 'proposed; awaiting owner confirmation', result: 'pending', confirmationId: id, confirmationRequired: true, permClass });
    this.d.db
      .prepare(
        `INSERT INTO pending_confirmations (id, agent, tool, proposed_action, human_description, affected_parties, undoable, data_fingerprint,
           origin, perm_class, status, created_at, expires_at, created_at_audit_id) VALUES (?,?,?,?,?,?,?,?,?,?,'pending',?,?,?)`,
      )
      .run(id, ctx.agent, tool.name, JSON.stringify(args ?? null), desc.human, JSON.stringify(desc.affectedParties ?? []), desc.undoable ? 1 : 0, fp, ctx.origin, permClass, now.toISOString(), expires, auditId);
    return { status: 'pending_confirmation', confirmationId: id, description: desc.human, expiresAt: expires, auditId };
  }

  private async execute(
    tool: ToolDef,
    args: unknown,
    ctx: ToolContext,
    opts: { prepare?: boolean; grant?: GrantRow; confirmationId?: string; viaApprover?: string; permClass?: PermClass },
  ): Promise<GatewayResult> {
    let out: HandlerOutput | undefined;
    let error: string | undefined;
    try {
      out = await tool.handler(args, ctx, this.env);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    // The audit record is written here, by the Gateway, whether or not the tool succeeded.
    const base = {
      confirmationId: opts.confirmationId ?? null,
      standingPermissionId: opts.grant?.id ?? null,
      confirmationRequired: opts.permClass === 'CONFIRM' || opts.permClass === 'CONFIRM_ALWAYS' || opts.confirmationId !== undefined,
      permClass: opts.permClass,
    };
    if (error !== undefined || !out) {
      const auditId = this.audit(tool, ctx, args, { ...base, performed: 'attempted; tool failed', result: 'failed', error: error ?? 'no output' });
      this.d.log.warn('tool failed', { tool: tool.name, auditId });
      return { status: 'error', error: error ?? 'Tool returned nothing.', auditId };
    }
    const result = out.outcome === 'partial' ? 'partial' : opts.prepare ? 'prepared' : 'success';
    const auditId = this.audit(tool, ctx, args, {
      ...base,
      performed: opts.prepare ? 'prepared draft' : `executed ${tool.name}`,
      result,
      target: out.target,
      undoInfo: out.undoInfo,
      accessed: out.accessed,
    });
    if (opts.grant) noteGrantUsed(this.d.db, this.d.clock, opts.grant.id);
    if (opts.prepare) {
      const draftId = crypto.randomUUID();
      this.d.db
        .prepare('INSERT INTO drafts (id, agent, tool, content, created_at, audit_id) VALUES (?,?,?,?,?,?)')
        .run(draftId, ctx.agent, tool.name, JSON.stringify(out.result ?? null), this.d.clock.now().toISOString(), auditId);
      return { status: 'prepared', result: out.result, draftId, auditId };
    }
    return { status: 'ok', result: out.result, auditId, ...(opts.grant ? { viaGrant: opts.grant.id } : {}) };
  }

  private audit(
    tool: ToolDef,
    ctx: ToolContext,
    args: unknown,
    o: {
      performed: string;
      result: 'success' | 'failed' | 'partial' | 'canceled' | 'pending' | 'denied' | 'prepared';
      error?: string;
      confirmationId?: string | null;
      standingPermissionId?: string | null;
      confirmationRequired?: boolean;
      permClass?: PermClass;
      target?: unknown;
      undoInfo?: unknown;
      accessed?: unknown;
    },
  ): string {
    return this.d.audit.write({
      agent: ctx.agent,
      triggerKind: ctx.origin,
      triggerRef: ctx.triggerRef,
      tool: tool.name,
      accessed: o.accessed,
      proposedAction: tool.auditView ? tool.auditView(args) : args,
      permissionLevel: o.permClass ?? tool.permClass,
      confirmationRequired: o.confirmationRequired ?? false,
      confirmationId: o.confirmationId ?? ctx.confirmationId ?? null,
      standingPermissionId: o.standingPermissionId ?? null,
      actionPerformed: o.performed,
      target: o.target,
      result: o.result,
      error: o.error,
      undoInfo: o.undoInfo,
      actorDevice: ctx.deviceId,
    });
  }

  private auditForRow(row: ConfirmationRow, performed: string, result: 'canceled', device: string | null, _why: string): void {
    this.d.audit.write({
      agent: row.agent, triggerKind: 'confirmation', triggerRef: row.id, tool: row.tool, permissionLevel: 'CONFIRM',
      confirmationRequired: true, confirmationId: row.id, actionPerformed: performed, result, actorDevice: device,
    });
  }
}
