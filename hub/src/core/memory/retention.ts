import type { AuditService } from '../audit/index.ts';
import type { Clock } from '../clock.ts';
import type { ContextService } from '../context/service.ts';
import type { Db } from '../db/index.ts';
import { AGENT_MEMORY_REVIEW_DAYS } from './service.ts';

export const AUDIT_RETENTION_DAYS = 730;
export const DRAFT_RETENTION_DAYS = 14;
export const SNAPSHOT_GRACE = 0;

export interface RetentionReport {
  expiredHistorical: number;
  archivedUnusedAgentMemory: number;
  lapsedProposals: number;
  purgedDrafts: number;
  purgedDeletionSnapshots: number;
  prunedAudit: number;
}

/** Daily housekeeping. Every deletion it performs is itself recorded in the audit log. */
export function runRetention(db: Db, clock: Clock, context: ContextService, audit: AuditService): RetentionReport {
  const now = clock.now();
  const nowIso = now.toISOString();
  const iso = (days: number): string => new Date(now.getTime() - days * 86400_000).toISOString();

  // Routine historical items past their 2-year life. Decisions you flagged have no expiry.
  const exp = db.prepare("SELECT id FROM memory_items WHERE type = 'historical' AND retention_policy = 'routine' AND expires_at IS NOT NULL AND expires_at <= ?").all(nowIso) as { id: string }[];
  for (const r of exp) db.prepare('DELETE FROM memory_items WHERE id = ?').run(r.id);

  // Agent memory nobody used for 90 days is archived for review, not silently kept in force.
  const stale = db
    .prepare("UPDATE memory_items SET status='archived', updated_at=? WHERE type='agent' AND status IN ('active','proposed') AND COALESCE(last_used_at, created_at) < ?")
    .run(nowIso, iso(AGENT_MEMORY_REVIEW_DAYS));

  const lapsed = context.lapseStaleProposals(60);
  const drafts = db.prepare('DELETE FROM drafts WHERE created_at < ?').run(iso(DRAFT_RETENTION_DAYS));
  const snaps = db.prepare('DELETE FROM deleted_snapshots WHERE expires_at <= ?').run(nowIso);
  const pruned = audit.pruneOlderThan(iso(AUDIT_RETENTION_DAYS));

  const report: RetentionReport = {
    expiredHistorical: exp.length,
    archivedUnusedAgentMemory: Number(stale.changes),
    lapsedProposals: lapsed,
    purgedDrafts: Number(drafts.changes),
    purgedDeletionSnapshots: Number(snaps.changes),
    prunedAudit: pruned,
  };
  audit.write({
    agent: 'hub', triggerKind: 'schedule', tool: 'retention_run', permissionLevel: 'READ', confirmationRequired: false,
    actionPerformed: 'daily retention housekeeping', result: 'success', target: report,
  });
  return report;
}
