import crypto from 'node:crypto';
import type { Clock } from '../clock.ts';
import type { Db } from '../db/index.ts';
import { redactValue } from '../log.ts';

export type AuditResult = 'success' | 'failed' | 'partial' | 'canceled' | 'pending' | 'denied' | 'prepared';

export interface AuditInput {
  agent: string;
  triggerKind: string;
  triggerRef?: string | null;
  tool: string;
  accessed?: unknown;
  proposedAction?: unknown;
  permissionLevel: string;
  confirmationRequired: boolean;
  confirmationId?: string | null;
  standingPermissionId?: string | null;
  actionPerformed: string;
  target?: unknown;
  result: AuditResult;
  error?: string | null;
  undoInfo?: unknown;
  actorDevice?: string | null;
}

export interface AuditRow {
  seq: number;
  audit_id: string;
  ts_utc: string;
  agent: string;
  tool: string;
  result: AuditResult;
  action_performed: string;
  permission_level: string;
  confirmation_id: string | null;
  standing_permission_id: string | null;
  actor_device: string | null;
  error: string | null;
  target: string | null;
  accessed: string | null;
  proposed_action: string | null;
  trigger_kind: string;
  [k: string]: unknown;
}

const GENESIS = '0'.repeat(64);

function json(v: unknown): string | null {
  return v === undefined || v === null ? null : JSON.stringify(redactValue(v));
}

export class AuditService {
  private db: Db;
  private clock: Clock;
  private tz: string;
  constructor(db: Db, clock: Clock, timezone: string) {
    this.db = db;
    this.clock = clock;
    this.tz = timezone;
  }

  /** Append one record. Only the Gateway calls this; agents cannot. */
  write(input: AuditInput): string {
    const auditId = crypto.randomUUID();
    const ts = this.clock.now().toISOString();
    const err = input.error ? String(input.error).slice(0, 300) : null;
    const fields = {
      audit_id: auditId,
      ts_utc: ts,
      tz: this.tz,
      agent: input.agent,
      trigger_kind: input.triggerKind,
      trigger_ref: input.triggerRef ?? null,
      tool: input.tool,
      accessed: json(input.accessed),
      proposed_action: json(input.proposedAction),
      permission_level: input.permissionLevel,
      confirmation_required: input.confirmationRequired ? 1 : 0,
      confirmation_id: input.confirmationId ?? null,
      standing_permission_id: input.standingPermissionId ?? null,
      action_performed: input.actionPerformed,
      target: json(input.target),
      result: input.result,
      error: err,
      undo_info: json(input.undoInfo),
      actor_device: input.actorDevice ?? null,
    };
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const last = this.db.prepare('SELECT hash FROM audit_log ORDER BY seq DESC LIMIT 1').get() as { hash: string } | undefined;
      const prev = last?.hash ?? this.anchor();
      const hash = hashRecord(fields, prev);
      this.db
        .prepare(
          `INSERT INTO audit_log (audit_id, ts_utc, tz, agent, trigger_kind, trigger_ref, tool, accessed, proposed_action,
            permission_level, confirmation_required, confirmation_id, standing_permission_id, action_performed, target,
            result, error, undo_info, actor_device, prev_hash, hash)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          fields.audit_id, fields.ts_utc, fields.tz, fields.agent, fields.trigger_kind, fields.trigger_ref, fields.tool,
          fields.accessed, fields.proposed_action, fields.permission_level, fields.confirmation_required, fields.confirmation_id,
          fields.standing_permission_id, fields.action_performed, fields.target, fields.result, fields.error, fields.undo_info,
          fields.actor_device, prev, hash,
        );
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return auditId;
  }

  /** Walk the chain; any edited, removed, or reordered row breaks it. */
  verifyChain(): { ok: boolean; rows: number; brokenAtSeq?: number } {
    const rows = this.db.prepare('SELECT * FROM audit_log ORDER BY seq').all() as Record<string, unknown>[];
    let prev = this.anchor();
    for (const r of rows) {
      const expect = hashRecord(r, prev);
      if (r.prev_hash !== prev || r.hash !== expect) return { ok: false, rows: rows.length, brokenAtSeq: Number(r.seq) };
      prev = String(r.hash);
    }
    return { ok: true, rows: rows.length };
  }

  /** Hash the chain starts from: all zeros, or the last row removed by retention. */
  private anchor(): string {
    const r = this.db.prepare("SELECT value FROM meta WHERE key = 'audit_anchor_hash'").get() as { value: string } | undefined;
    return r?.value ?? GENESIS;
  }

  /**
   * Retention: remove the oldest rows (older than the cutoff). The chain stays verifiable because the hash of the
   * last removed row is kept as the new starting point. This is the only code path allowed to delete audit rows.
   */
  pruneOlderThan(cutoffIso: string): number {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const top = this.db.prepare('SELECT MAX(seq) AS s FROM audit_log WHERE ts_utc < ?').get(cutoffIso) as { s: number | null };
      if (top.s === null) { this.db.exec('COMMIT'); return 0; }
      const lastGone = this.db.prepare('SELECT hash FROM audit_log WHERE seq = ?').get(top.s) as { hash: string };
      const n = (this.db.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE seq <= ?').get(top.s) as { n: number }).n;
      this.db.exec('DROP TRIGGER audit_no_delete');
      this.db.prepare('DELETE FROM audit_log WHERE seq <= ?').run(top.s);
      this.db.exec("CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END");
      this.db.prepare("INSERT INTO meta(key,value) VALUES('audit_anchor_hash',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(lastGone.hash);
      this.db.exec('COMMIT');
      return n;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  recent(limit = 50): AuditRow[] {
    return this.db.prepare('SELECT * FROM audit_log ORDER BY seq DESC LIMIT ?').all(limit) as AuditRow[];
  }
}

function hashRecord(f: Record<string, unknown>, prev: string): string {
  const material = JSON.stringify([
    prev, f.audit_id, f.ts_utc, f.tz, f.agent, f.trigger_kind, f.trigger_ref, f.tool, f.accessed, f.proposed_action,
    f.permission_level, f.confirmation_required, f.confirmation_id, f.standing_permission_id, f.action_performed,
    f.target, f.result, f.error, f.undo_info, f.actor_device,
  ]);
  return crypto.createHash('sha256').update(material).digest('hex');
}
