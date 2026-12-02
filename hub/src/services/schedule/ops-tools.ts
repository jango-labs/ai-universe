import type { App } from '../../app.ts';
import type { AuditReport } from '../../core/audit/report.ts';
import { checkHealth } from '../../core/health.ts';
import type { ToolEnv, ToolRegistry } from '../../core/permissions/registry.ts';
import { performUndo, planUndo } from '../../core/undo.ts';

const report = (e: ToolEnv): AuditReport => e.auditReport as AuditReport;
const app = (e: ToolEnv): App => e.app as App;

export function registerOpsTools(registry: ToolRegistry): void {
  registry.register<{ date?: string }>({
    name: 'audit_summary',
    description: '"What did my agents do today?": what changed (and who allowed it), what is waiting for you, what was read, and any problems. Built only from the activity log.',
    permClass: 'READ',
    validate: (a) => (a.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(a.date) ? 'date must be YYYY-MM-DD.' : null),
    handler: async (a, _c, e) => {
      const health = (await checkHealth(app(e))).map((p) => ({ what: `${p.what} ${p.fix}` }));
      const s = report(e).summary(a.date, a.date ? [] : health);
      return { result: s, accessed: [{ source: 'audit', count: s.changed.length }] };
    },
  });

  registry.register<{ tool?: string; result?: string; sinceHours?: number; limit?: number }>({
    name: 'audit_query',
    description: 'Search the activity log (references only, never content).',
    permClass: 'READ',
    validate: (a) => {
      if (a.result !== undefined && !['success', 'failed', 'partial', 'canceled', 'pending', 'denied', 'prepared'].includes(a.result)) return 'result must be success, failed, partial, canceled, pending, denied or prepared.';
      if (a.sinceHours !== undefined && !(Number.isInteger(a.sinceHours) && a.sinceHours >= 1 && a.sinceHours <= 24 * 365)) return 'sinceHours must be 1-8760.';
      return null;
    },
    handler: (a, _c, e) => {
      const rows = report(e).query({ tool: a.tool, result: a.result, since: a.sinceHours ? new Date(e.clock.now().getTime() - a.sinceHours * 3600_000).toISOString() : undefined, limit: a.limit });
      return { result: rows, accessed: [{ source: 'audit', count: rows.length }] };
    },
  });

  registry.register<{ ref: string }>({
    name: 'audit_explain',
    description: '"Why is this on my calendar?": trace an event, task or time block back to what created it, what triggered it, and who approved it.',
    permClass: 'READ',
    validate: (a) => (typeof a.ref === 'string' && a.ref.length >= 6 && a.ref.length < 80 ? null : 'Give the id of the event, task or block.'),
    handler: (a, _c, e) => ({ result: report(e).explain(a.ref), accessed: [{ source: 'audit', count: 1 }] }),
  });

  registry.register<Record<string, never>>({
    name: 'undo_last',
    description: 'Undo the most recent change that can be undone (within 24 hours). Deleted items cannot be fully restored.',
    permClass: 'CONFIRM',
    validate: (_a, e) => {
      const p = planUndo(app(e));
      return !p ? 'There is nothing recent to undo.' : p.possible ? null : p.human;
    },
    describe: (_a, e) => ({ human: planUndo(app(e))!.human, affectedParties: [], undoable: false }),
    fingerprint: (_a, e) => planUndo(app(e))?.auditId ?? '',
    handler: async (_a, _c, e) => {
      const p = planUndo(app(e))!;
      const r = await performUndo(app(e), p.auditId);
      return { result: r, target: [p.auditId] };
    },
  });

  registry.register<Record<string, never>>({
    name: 'health_check',
    description: 'Is everything connected? Lists any problem in plain words with the exact fix.',
    permClass: 'READ',
    handler: async (_a, _c, e) => {
      const problems = await checkHealth(app(e));
      return { result: { ok: problems.length === 0, problems }, accessed: [{ source: 'hub', count: problems.length }] };
    },
  });
}
