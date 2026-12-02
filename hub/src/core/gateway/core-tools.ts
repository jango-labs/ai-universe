import { currentVersion } from '../db/index.ts';
import { createGrant, listGrants, revokeGrant, validateScope } from '../permissions/grants.ts';
import type { ToolRegistry, ToolEnv } from '../permissions/registry.ts';
import type { AuditService } from '../audit/index.ts';

/** Tools every Hub has regardless of agents. */
export function registerCoreTools(registry: ToolRegistry): void {
  registry.register<Record<string, never>>({
    name: 'hub_status',
    description: 'Connections, sync freshness, pending items.',
    permClass: 'READ',
    handler: (_a, _c, env: ToolEnv) => {
      const db = env.db;
      const pending = db.prepare("SELECT COUNT(*) AS n FROM pending_confirmations WHERE status='pending'").get() as { n: number };
      const grants = db.prepare('SELECT COUNT(*) AS n FROM permission_grants WHERE revoked_at IS NULL').get() as { n: number };
      const lastBackup = db.prepare("SELECT value FROM meta WHERE key='last_backup_at'").get() as { value: string } | undefined;
      const chain = (env.audit as AuditService).verifyChain();
      return {
        result: {
          ok: chain.ok,
          schemaVersion: currentVersion(db),
          pendingConfirmations: pending.n,
          activeStandingPermissions: grants.n,
          auditLog: chain,
          lastBackupAt: lastBackup?.value ?? null,
          connections: ((env.statusProviders as Array<() => unknown> | undefined) ?? []).map((f) => f()),
          serverTime: env.clock.now().toISOString(),
        },
        accessed: [{ source: 'hub', count: 1 }],
      };
    },
  });

  registry.register<Record<string, never>>({
    name: 'permissions_list',
    description: 'List standing permissions.',
    permClass: 'READ',
    handler: (_a, _c, env) => ({
      result: listGrants(env.db).map((g) => ({
        id: g.id, description: g.description, tool: g.tool, agent: g.agent, scope: JSON.parse(g.scope_conditions),
        maxPerDay: g.max_per_day, expiresAt: g.expires_at, timesUsed: g.times_used, reviewDueAt: g.review_due_at,
      })),
    }),
  });

  interface GrantArgs {
    description: string;
    agent: string;
    tool: string;
    scope: unknown;
    maxPerDay?: number | null;
    expiresAt?: string | null;
  }
  registry.register<GrantArgs>({
    name: 'permissions_grant',
    description: 'Create a standing permission. Always needs your approval.',
    permClass: 'CONFIRM_ALWAYS',
    describe: (a) => ({
      human: `Create a standing permission: "${a.description}" — lets ${a.agent} run ${a.tool} without asking, only when ${JSON.stringify(a.scope)}${a.maxPerDay ? `, at most ${a.maxPerDay}/day` : ''}.`,
      affectedParties: [],
      undoable: true,
    }),
    handler: (a, ctx, env) => {
      if (!ctx.confirmationId) throw new Error('A standing permission can only be created through an approved confirmation.');
      validateScope(a.scope);
      const registry = env.registry as ToolRegistry;
      const id = createGrant(env.db, env.clock, registry, {
        description: a.description, agent: a.agent, tool: a.tool, scope: a.scope as never, maxPerDay: a.maxPerDay, expiresAt: a.expiresAt,
        createdByConfirmationId: ctx.confirmationId,
      });
      return { result: { grantId: id }, target: [id], undoInfo: { revokeGrant: id } };
    },
  });

  registry.register<{ grantId: string }>({
    name: 'permissions_revoke',
    description: 'Revoke a standing permission.',
    permClass: 'CONFIRM_ALWAYS',
    describe: (a) => ({ human: `Revoke standing permission ${a.grantId}.`, affectedParties: [], undoable: false }),
    handler: (a, _c, env) => {
      const ok = revokeGrant(env.db, env.clock, a.grantId);
      if (!ok) throw new Error('No such active standing permission.');
      return { result: { revoked: a.grantId }, target: [a.grantId] };
    },
  });
}
