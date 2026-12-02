import crypto from 'node:crypto';
import type { ContextService } from '../../core/context/service.ts';
import type { ToolEnv, ToolRegistry } from '../../core/permissions/registry.ts';
import type { ConflictService } from './conflicts.ts';
import type { SweepService } from './sweeps.ts';

const ctx = (e: ToolEnv): ContextService => e.context as ContextService;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

interface AwayArgs { action: 'set' | 'clear'; from?: string; to?: string; label?: string; id?: string }

function periods(e: ToolEnv): { id: string; from: string; to: string; label?: string }[] {
  return ctx(e).listFacts({ status: 'active', zone: 'state' }).filter((f) => f.key.startsWith('away:')).map((f) => ({ id: f.key.slice(5), ...(f.value as { from: string; to: string; label?: string }) }));
}

/** W11: away periods are set only on your explicit statement and confirmed; setting one lists what it affects and proposes (never makes) changes. */
export function registerAwayTool(registry: ToolRegistry): void {
  registry.register<AwayArgs>({
    name: 'away_state_set',
    description: 'Mark an away period (travel) when the owner says so, or clear one. Stops at-home planning in that period and lists conflicts with proposals; moves nothing.',
    permClass: 'CONFIRM',
    validate: (a, e) => {
      if (a.action === 'clear') return a.id && periods(e).some((p) => p.id === a.id) ? null : `Say which away period to clear (${periods(e).map((p) => `${p.id}: ${p.from} to ${p.to}`).join('; ') || 'none is set'}).`;
      if (a.action !== 'set') return 'action must be set or clear.';
      if (!a.from || !a.to || !DATE.test(a.from) || !DATE.test(a.to) || Number.isNaN(Date.parse(a.from)) || Number.isNaN(Date.parse(a.to))) return 'from and to must be dates like 2027-02-08.';
      if (a.from > a.to) return 'The start date must not be after the end date.';
      if ((Date.parse(a.to) - Date.parse(a.from)) / 86400_000 > 400) return 'An away period can be at most 400 days.';
      if (a.label !== undefined && (typeof a.label !== 'string' || a.label.length > 80)) return 'label must be under 80 characters.';
      const clash = periods(e).find((p) => p.from <= a.to! && a.from! <= p.to);
      return clash ? `That overlaps your existing away period ${clash.from} to ${clash.to} (id ${clash.id}). Clear it first.` : null;
    },
    describe: (a, e) => {
      if (a.action === 'clear') { const p = periods(e).find((x) => x.id === a.id)!; return { human: `End the away period ${p.from} to ${p.to}${p.label ? ` (${p.label})` : ''}. Normal planning resumes for those days.`, affectedParties: [], undoable: true }; }
      return { human: `Mark you as away from ${a.from} to ${a.to}${a.label ? ` (${a.label})` : ''}. I will stop planning at-home items in that period and list anything that clashes, with proposals. Nothing is moved, cancelled or sent, and no one is contacted.`, affectedParties: [], undoable: true };
    },
    handler: async (a, ctxx, e) => {
      if (a.action === 'clear') {
        ctx(e).endState('state', `away:${a.id}`, 'owner');
        return { result: { cleared: a.id }, target: [a.id!], undoInfo: { restoreAway: { id: a.id } } };
      }
      const id = crypto.randomBytes(4).toString('hex');
      ctx(e).setActive({ namespace: 'state', key: `away:${id}`, value: { from: a.from, to: a.to, ...(a.label ? { label: a.label } : {}) }, decidedBy: 'owner', reason: 'stated by owner' });
      // Let the Orchestrator know, for the agents that will exist later (Design §17: FYI away_period).
      e.db.prepare('INSERT INTO agent_messages (id, from_agent, to_agents, type, subject, payload, privacy_tags, created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(crypto.randomUUID(), ctxx.agent, '["orchestrator"]', 'FYI', 'away_period', JSON.stringify({ id, from: a.from, to: a.to, label: a.label ?? null }), '["general"]', e.clock.now().toISOString());
      const scan = await (e.conflicts as ConflictService).scan(31);
      const away = scan.conflicts.filter((c) => c.type === 'away_conflict' && c.dedupeKey.startsWith(`away:${id}:`));
      await (e.sweeps as SweepService | undefined)?.conflictSweep();
      return {
        result: {
          periodId: id, from: a.from, to: a.to,
          conflicts: away.map((c) => ({ id: c.id, summary: c.summary, options: c.options.map((o) => o.label), recommendation: c.recommendation })),
          note: away.length ? `${away.length} item${away.length === 1 ? '' : 's'} overlap this period. Nothing has been changed; tell me which proposals you want.` : 'Nothing in the next 31 days overlaps this period.',
          passedToOrchestrator: true,
        },
        target: [id], undoInfo: { clearAway: id },
      };
    },
  });
}
