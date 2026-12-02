import crypto from 'node:crypto';
import { assertTimezone, formatLocal, parseWhen } from '../../core/time.ts';
import type { ToolContext, ToolEnv, ToolRegistry } from '../../core/permissions/registry.ts';
import type { TaskPatch, TaskRow, TaskService } from './service.ts';

function svc(env: ToolEnv): TaskService {
  const s = env.tasks as TaskService | undefined;
  if (!s) throw new Error('Task service is not available.');
  return s;
}
const digest = (v: unknown): string => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 24);

export function presentTask(t: TaskRow, tz: string): Record<string, unknown> {
  return {
    taskId: t.id, title: t.title, status: t.status, due: t.due_at,
    dueLocal: t.due_at ? formatLocal(t.due_at, tz, { allDay: Boolean(t.due_all_day) }) : null,
    deadlineType: t.deadline_type, priority: t.priority, effortMinutes: t.effort_minutes, area: t.area, context: t.context,
    source: t.source, completedAt: t.completed_at,
  };
}

interface CreateArgs {
  title: string;
  due?: string | null;
  dueAllDay?: boolean;
  timezone?: string;
  deadlineType?: 'none' | 'soft' | 'hard';
  priority?: number | null;
  effortMinutes?: number | null;
  energy?: string | null;
  area?: string | null;
  context?: string | null;
  list?: 'inbox' | 'scheduled';
  idempotencyKey?: string;
}

function checkFields(a: Partial<CreateArgs>, env: ToolEnv, requireTitle: boolean): string | null {
  const known = new Set(['title', 'due', 'dueAllDay', 'timezone', 'deadlineType', 'priority', 'effortMinutes', 'energy', 'area', 'context', 'list', 'idempotencyKey', 'taskId', 'status']);
  for (const k of Object.keys(a)) if (!known.has(k)) return `Unknown field "${k}".`;
  if (requireTitle || a.title !== undefined) if (typeof a.title !== 'string' || !a.title.trim() || a.title.length > 200) return 'A title (1-200 characters) is required.';
  if (a.deadlineType !== undefined && !['none', 'soft', 'hard'].includes(a.deadlineType)) return 'deadlineType must be none, soft or hard.';
  if (a.priority != null && !(Number.isInteger(a.priority) && a.priority >= 1 && a.priority <= 4)) return 'priority must be 1-4.';
  if (a.effortMinutes != null && !(Number.isInteger(a.effortMinutes) && a.effortMinutes >= 1 && a.effortMinutes <= 1440)) return 'effortMinutes must be 1-1440.';
  if (a.energy != null && !['low', 'med', 'high'].includes(a.energy)) return 'energy must be low, med or high.';
  if (a.context != null && !['home', 'errand', 'phone', 'online', 'anywhere'].includes(a.context)) return 'Unknown context.';
  if (a.list !== undefined && !['inbox', 'scheduled'].includes(a.list)) return 'list must be inbox or scheduled.';
  if (a.due) {
    try {
      const tz = a.timezone ?? env.config.timezone;
      assertTimezone(tz);
      parseWhen(a.due, tz);
    } catch (e) {
      return (e as Error).message;
    }
  }
  return null;
}

const dueOf = (a: { due?: string | null; timezone?: string }, env: ToolEnv): string | null | undefined =>
  a.due === undefined ? undefined : a.due === null ? null : parseWhen(a.due, a.timezone ?? env.config.timezone);

async function liveTaskFingerprint(a: { taskId: string }, env: ToolEnv): Promise<string> {
  const s = svc(env);
  const t = s.get(a.taskId);
  if (!t) throw new Error('That task is not known.');
  if (!t.reminders_item_id) return digest([t.title, t.status, t.due_at]);
  const live = await (env.calendar as { backend: { getReminder(id: string): Promise<{ title: string; dueUtc: string | null; completed: boolean } | null> } }).backend.getReminder(t.reminders_item_id);
  if (!live) throw new Error('The reminder no longer exists in Reminders.');
  return digest([live.title, live.dueUtc, live.completed]);
}

export function registerTaskTools(registry: ToolRegistry): void {
  registry.register<{ status?: string; dueBefore?: string; includeDone?: boolean; timezone?: string }>({
    name: 'tasks_list',
    description: 'List tasks from the Hub lists and any lists you included.',
    permClass: 'READ',
    handler: (a, _c, env) => {
      const tz = a.timezone ?? env.config.timezone;
      const rows = svc(env).list({ status: a.status, dueBefore: a.dueBefore ? parseWhen(a.dueBefore, tz) : undefined, includeDone: a.includeDone });
      return { result: rows.map((t) => presentTask(t, tz)), accessed: [{ source: 'tasks', count: rows.length }] };
    },
  });

  registry.register<{ taskId: string }>({
    name: 'tasks_get',
    description: 'One task.',
    permClass: 'READ',
    handler: (a, _c, env) => {
      const t = svc(env).get(a.taskId);
      if (!t) throw new Error('That task is not known.');
      return { result: presentTask(t, env.config.timezone), accessed: [{ source: 'tasks', count: 1 }] };
    },
  });

  registry.register<CreateArgs>({
    name: 'tasks_create',
    description: 'Create a task/reminder in the Hub lists.',
    permClass: 'CONFIRM',
    standingEligible: true,
    validate: (a, env) => checkFields(a, env, true),
    describe: (a, env) => {
      const tz = a.timezone ?? env.config.timezone;
      const due = a.due ? ` due ${formatLocal(parseWhen(a.due, tz), tz, { allDay: a.dueAllDay })}` : ' with no due date';
      return { human: `Create task "${a.title}"${due}${a.deadlineType === 'hard' ? ' (hard deadline)' : ''} in Reminders list "Hub – ${a.list === 'scheduled' ? 'Scheduled' : 'Inbox'}". No one else is affected. Undo: delete the task.`, affectedParties: [], undoable: true };
    },
    scopeFacts: (a) => ({ list: a.list ?? 'inbox', hasDue: Boolean(a.due), deadlineType: a.deadlineType ?? 'none' }),
    handler: async (a, ctx: ToolContext, env) => {
      const tz = a.timezone ?? env.config.timezone;
      const key = a.idempotencyKey ?? ctx.confirmationId ?? digest([a.title, a.due ?? null, tz, ctx.triggerRef ?? null, Date.now()]);
      const t = await svc(env).create({
        title: a.title.trim(), dueUtc: dueOf(a, env) ?? null, dueAllDay: a.dueAllDay, timezone: tz, deadlineType: a.deadlineType, priority: a.priority,
        effortMinutes: a.effortMinutes, energy: a.energy, area: a.area, context: a.context, list: a.list, key, source: ctx.origin === 'email' ? 'email' : 'user',
      });
      return { result: presentTask(t, tz), target: [t.id], undoInfo: { deleteTask: t.id } };
    },
  });

  registry.register<CreateArgs & { taskId: string; status?: 'open' | 'scheduled' | 'waiting' }>({
    name: 'tasks_update',
    description: 'Change a task.',
    permClass: 'CONFIRM',
    validate: (a, env) => {
      if (!svc(env).get(a.taskId)) return 'That task is not known.';
      const { taskId: _t, ...rest } = a;
      if (Object.keys(rest).length === 0) return 'Nothing to change.';
      return checkFields(rest, env, false);
    },
    describe: (a, env) => {
      const t = svc(env).get(a.taskId)!;
      const bits: string[] = [];
      if (a.title !== undefined) bits.push(`title → "${a.title}"`);
      if (a.due !== undefined) bits.push(a.due === null ? 'remove due date' : `due → ${formatLocal(parseWhen(a.due, a.timezone ?? env.config.timezone), a.timezone ?? env.config.timezone)}`);
      for (const k of ['deadlineType', 'priority', 'effortMinutes', 'energy', 'area', 'context', 'status'] as const) if (a[k] !== undefined) bits.push(`${k} → ${String(a[k])}`);
      return { human: `Update task "${t.title}": ${bits.join(', ')}. No one else is affected.`, affectedParties: [], undoable: true };
    },
    fingerprint: (a, env) => liveTaskFingerprint(a, env),
    handler: async (a, _c, env) => {
      const before = svc(env).get(a.taskId)!;
      const patch: TaskPatch = {
        title: a.title?.trim(), dueUtc: dueOf(a, env), dueAllDay: a.dueAllDay, timezone: a.timezone, deadlineType: a.deadlineType, priority: a.priority,
        effortMinutes: a.effortMinutes, energy: a.energy, area: a.area, context: a.context, status: a.status,
      };
      const t = await svc(env).update(a.taskId, patch);
      return { result: presentTask(t, env.config.timezone), target: [t.id], undoInfo: { restoreTask: { taskId: t.id, title: before.title, due: before.due_at } } };
    },
  });

  registry.register<{ taskId: string }>({
    name: 'tasks_complete',
    description: 'Mark a task done.',
    permClass: 'CONFIRM',
    standingEligible: true,
    validate: (a, env) => (svc(env).get(a.taskId) ? null : 'That task is not known.'),
    describe: (a, env) => ({ human: `Mark task "${svc(env).get(a.taskId)!.title}" as done (also completes it in Reminders).`, affectedParties: [], undoable: true }),
    fingerprint: (a, env) => liveTaskFingerprint(a, env),
    scopeFacts: () => ({ action: 'complete' }),
    handler: async (a, _c, env) => {
      const t = await svc(env).complete(a.taskId);
      return { result: presentTask(t, env.config.timezone), target: [t.id], undoInfo: { reopen: t.id } };
    },
  });

  registry.register<{ taskId: string }>({
    name: 'tasks_delete',
    description: 'Delete a task and its reminder. Always asks.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, env) => (svc(env).get(a.taskId) ? null : 'That task is not known.'),
    describe: (a, env) => ({ human: `DELETE task "${svc(env).get(a.taskId)!.title}" and its Reminders item. A record is kept for 30 days.`, affectedParties: [], undoable: false }),
    fingerprint: (a, env) => liveTaskFingerprint(a, env),
    handler: async (a, _c, env) => {
      const title = svc(env).get(a.taskId)!.title;
      const snap = await svc(env).delete(a.taskId);
      return { result: { deleted: title, snapshotId: snap }, target: [a.taskId], undoInfo: { deletedSnapshot: snap } };
    },
  });
}
