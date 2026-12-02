import crypto from 'node:crypto';
import { assembleContext } from '../../core/context/assemble.ts';
import type { ContextService } from '../../core/context/service.ts';
import type { MemoryService } from '../../core/memory/service.ts';
import type { ToolContext, ToolEnv, ToolRegistry } from '../../core/permissions/registry.ts';
import { assertTimezone, formatRange, parseWhen } from '../../core/time.ts';
import type { CalendarService } from '../calendar/service.ts';
import type { TaskRow, TaskService } from '../tasks/service.ts';
import type { TimeBlockService, BlockPurpose } from './blocks.ts';
import type { ConflictService } from './conflicts.ts';
import { loadPlanningRules } from './planning.ts';
import { findSlots } from './slots.ts';
import { DEFAULT_EFFORT_MIN, triage } from './triage.ts';

const cal = (e: ToolEnv): CalendarService => e.calendar as CalendarService;
const tasks = (e: ToolEnv): TaskService => e.tasks as TaskService;
const blocks = (e: ToolEnv): TimeBlockService => e.blocks as TimeBlockService;
const conflicts = (e: ToolEnv): ConflictService => e.conflicts as ConflictService;
const ctxs = (e: ToolEnv): ContextService => e.context as ContextService;
const digest = (v: unknown): string => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 24);
const homeTz = (e: ToolEnv): string => ctxs(e).value<string>('profile', 'home_timezone') ?? e.config.timezone;
const rules = (e: ToolEnv, tz?: string) => loadPlanningRules(ctxs(e), tz ?? homeTz(e));
const HOUR = 3600_000;

function windowArgs(a: { from?: string; to?: string; timezone?: string }, e: ToolEnv, defaultDays: number): { fromUtc: string; toUtc: string; tz: string } {
  const tz = a.timezone ?? homeTz(e);
  assertTimezone(tz);
  const now = e.clock.now().getTime();
  const fromUtc = a.from ? parseWhen(a.from, tz) : new Date(now).toISOString();
  const toUtc = a.to ? parseWhen(a.to, tz) : new Date(Date.parse(fromUtc) + defaultDays * 24 * HOUR).toISOString();
  if (!(toUtc > fromUtc)) throw new Error('"to" must be after "from".');
  if (Date.parse(toUtc) - Date.parse(fromUtc) > 62 * 24 * HOUR) throw new Error('Ask for at most 62 days at a time.');
  return { fromUtc, toUtc, tz };
}

interface BlockArgs {
  purpose: BlockPurpose;
  taskId?: string;
  routineId?: string;
  title?: string;
  start: string;
  end: string;
  timezone?: string;
  idempotencyKey?: string;
}

function blockWindow(a: BlockArgs, e: ToolEnv): { s: string; e: string; tz: string } {
  const tz = a.timezone ?? homeTz(e);
  return { s: parseWhen(a.start, tz), e: parseWhen(a.end, tz), tz };
}

export function registerScheduleTools(registry: ToolRegistry): void {
  registry.register<{ from?: string; to?: string; durationMinutes: number; count?: number; timezone?: string; energy?: 'demanding' | 'light'; bufferMinutes?: number }>({
    name: 'calendar_find_slots',
    description: 'Find free time that respects your planning hours, protected windows, buffers and away periods.',
    permClass: 'READ',
    handler: async (a, _c, env) => {
      if (!(Number.isInteger(a.durationMinutes) && a.durationMinutes >= 5 && a.durationMinutes <= 600)) throw new Error('durationMinutes must be 5-600.');
      const w = windowArgs(a, env, 7);
      const r = await findSlots(rules(env, w.tz), cal(env), { fromUtc: w.fromUtc, toUtc: w.toUtc, durationMin: a.durationMinutes, count: Math.min(Math.max(a.count ?? 3, 1), 8), energy: a.energy, bufferMin: a.bufferMinutes, notBeforeUtc: env.clock.now().toISOString() });
      return {
        result: { options: r.slots, freeMinutesInWindow: r.freeMinutes, stale: r.stale, staleSince: r.staleSince, ...(r.slots.length ? {} : { message: 'No free slot of that length in that window with your rules.' }) },
        accessed: [{ source: 'calendar', count: r.slots.length }],
      };
    },
  });

  registry.register<{ taskId?: string; taskIds?: string[]; durationMinutes?: number; purpose?: 'hold'; title?: string; from?: string; to?: string; count?: number; timezone?: string }>({
    name: 'timeblock_propose',
    description: 'Propose 2-3 time options for a task (or a hold). If several tasks do not fit the time available, returns a do/defer/drop triage instead of overbooking.',
    permClass: 'PREPARE',
    handler: async (a, _c, env) => {
      const ids = a.taskIds ?? (a.taskId ? [a.taskId] : []);
      const rs: TaskRow[] = ids.map((id) => {
        const t = tasks(env).get(id);
        if (!t) throw new Error(`Unknown task ${id}.`);
        return t;
      });
      const w = windowArgs(a, env, 14);
      const r = rules(env, w.tz);
      const nowIso = env.clock.now().toISOString();
      // Tasks with due dates: only look before the earliest due date.
      const dues = rs.map((t) => (t.due_at ? Date.parse(t.due_at) : Infinity));
      const toUtc = a.to ? w.toUtc : new Date(Math.min(Date.parse(w.toUtc), Math.min(...dues, Infinity))).toISOString();
      if (rs.length > 1) {
        const free = await findSlots(r, cal(env), { fromUtc: w.fromUtc, toUtc: toUtc > w.fromUtc ? toUtc : w.toUtc, durationMin: 15, count: 1, notBeforeUtc: nowIso });
        const rolls: Record<string, number> = Object.fromEntries(
          rs.map((t) => [t.id, (env.db.prepare('SELECT rollover_count AS n FROM tasks WHERE id = ?').get(t.id) as { n: number }).n]),
        );
        const tri = triage(rs, free.freeMinutes, rolls);
        if (tri.overloaded) return { result: { overloaded: true, triage: tri, message: tri.note, options: [] }, accessed: [{ source: 'calendar', count: free.freeMinutes }] };
      }
      const out: unknown[] = [];
      for (const t of rs.length ? rs : [null]) {
        const dur = a.durationMinutes ?? t?.effort_minutes ?? DEFAULT_EFFORT_MIN;
        const energy = t?.energy === 'high' ? 'demanding' : t?.energy === 'low' ? 'light' : undefined;
        const until = t?.due_at ? new Date(Math.min(Date.parse(w.toUtc), Date.parse(t.due_at))).toISOString() : w.toUtc;
        const s = await findSlots(r, cal(env), { fromUtc: w.fromUtc, toUtc: until > w.fromUtc ? until : w.toUtc, durationMin: dur, count: Math.min(a.count ?? 3, 5), energy, notBeforeUtc: nowIso });
        out.push({ taskId: t?.id ?? null, title: t?.title ?? a.title ?? 'Hold', durationMinutes: dur, options: s.slots, ...(s.slots.length ? {} : { message: 'No free slot before the due date with your rules; this needs a decision from you.' }) });
      }
      return { result: { overloaded: false, proposals: out }, accessed: [{ source: 'calendar', count: out.length }] };
    },
  });

  const validateBlock = (a: BlockArgs, e: ToolEnv): string | null => {
    if (!['focus', 'task', 'routine', 'buffer', 'planning', 'hold'].includes(a.purpose)) return 'purpose must be focus, task, routine, buffer, planning or hold.';
    try {
      const w = blockWindow(a, e);
      if (!(w.e > w.s)) return 'The end must be after the start.';
      const mins = (Date.parse(w.e) - Date.parse(w.s)) / 60000;
      if (mins < 5 || mins > 480) return 'A time block must be between 5 minutes and 8 hours.';
      if (a.start === undefined || a.end === undefined) return 'start and end are required.';
    } catch (err) { return (err as Error).message; }
    if (a.purpose === 'task' && !(a.taskId && tasks(e).get(a.taskId))) return 'A task block needs a known taskId.';
    if (a.purpose === 'routine' && !(a.routineId && (e.routines as { get(id: string): unknown } | undefined)?.get(a.routineId))) return 'A routine block needs a known routineId.';
    if (a.taskId && !tasks(e).get(a.taskId)) return 'That task is not known.';
    if (a.title !== undefined && (typeof a.title !== 'string' || !a.title.trim() || a.title.length > 120)) return 'Title must be 1-120 characters.';
    try { cal(e).hubCalendar(); } catch (err) { return (err as Error).message; }
    return null;
  };
  const blockTitle = (a: BlockArgs, e: ToolEnv): string => a.title?.trim() || (a.routineId ? ((e.routines as { get(id: string): { name: string } | null }).get(a.routineId)?.name ?? 'Routine') : a.taskId ? `Focus: ${tasks(e).get(a.taskId)!.title}` : a.purpose === 'hold' ? 'Hold' : 'Focus block');

  registry.register<BlockArgs>({
    name: 'timeblock_create',
    description: 'Put a time block on the Hub calendar (optionally for a task).',
    permClass: 'CONFIRM',
    standingEligible: true,
    validate: validateBlock,
    scopeFacts: (a) => ({ calendar: 'Hub', purpose: a.purpose, hasTask: Boolean(a.taskId) }),
    describe: async (a, e) => {
      const w = blockWindow(a, e);
      const r = rules(e, w.tz);
      await cal(e).eventsFresh(w.s, w.e);
      const over = cal(e).conflictsFor(w.s, w.e);
      const notes: string[] = [];
      if (over.length) notes.push(`WARNING: overlaps ${over.map((x) => `"${x.title_display}"`).join(', ')}.`);
      for (const d of [new Intl.DateTimeFormat('en-CA', { timeZone: w.tz }).format(new Date(w.s))]) {
        for (const pw of r.protectedFor(d)) if (Date.parse(w.s) < pw.i.e && Date.parse(w.e) > pw.i.s) notes.push(`WARNING: inside your protected time "${pw.name}".`);
        const away = r.awayOn(d);
        if (away) notes.push(`WARNING: during your away period ${away.from}–${away.to}.`);
      }
      return { human: `Add the block "${blockTitle(a, e)}" ${formatRange(w.s, w.e, w.tz)} to your Hub calendar${a.taskId ? ` for task "${tasks(e).get(a.taskId)!.title}"` : ''}. ${notes.join(' ') || 'No overlaps or rule clashes found.'} No one else is affected. Undo: delete the block.`, affectedParties: [], undoable: true };
    },
    fingerprint: async (a, e) => {
      const w = blockWindow(a, e);
      const f = await cal(e).eventsFresh(w.s, w.e);
      if (f.stale) throw new Error(`Calendar could not be reached (${f.error ?? 'unknown'}).`);
      return digest([f.events.map((x) => [x.id, x.start_utc, x.end_utc]), a.taskId ? tasks(e).get(a.taskId)?.status : null]);
    },
    handler: async (a, ctx, e) => {
      const w = blockWindow(a, e);
      const key = a.idempotencyKey ?? ctx.confirmationId ?? digest([a, 'block']);
      const r = await blocks(e).create({ purpose: a.purpose, title: blockTitle(a, e), startUtc: w.s, endUtc: w.e, timezone: w.tz, taskId: a.taskId, routineId: a.routineId, createdBy: ctx.agent, key });
      return { result: { blockId: r.block.id, eventId: r.event.id, title: r.event.title_display, start: r.event.start_utc, end: r.event.end_utc }, target: [r.block.id], undoInfo: { deleteEvent: r.event.id } };
    },
  });

  interface AdjustArgs { blockId: string; start?: string; end?: string; timezone?: string }
  const adjustTimes = (a: AdjustArgs, e: ToolEnv): { startUtc?: string; endUtc?: string } => {
    const b = blocks(e).get(a.blockId)!;
    const row = cal(e).eventById(b.event_id)!;
    const tz = a.timezone ?? row.timezone ?? homeTz(e);
    const p: { startUtc?: string; endUtc?: string } = {};
    if (a.start) p.startUtc = parseWhen(a.start, tz);
    if (a.end) p.endUtc = parseWhen(a.end, tz);
    if (p.startUtc && !p.endUtc) p.endUtc = new Date(Date.parse(p.startUtc) + (Date.parse(row.end_utc) - Date.parse(row.start_utc))).toISOString();
    return p;
  };
  registry.register<AdjustArgs>({
    name: 'timeblock_adjust',
    description: 'Move or resize a time block the Hub made. Blocks that are not auto-adjustable always ask.',
    permClass: 'CONFIRM',
    standingEligible: true,
    validate: (a, e) => {
      const b = blocks(e).get(a.blockId);
      if (!b || b.status !== 'active') return 'That time block is not active.';
      if (!cal(e).eventById(b.event_id)) return 'The calendar event for that block no longer exists.';
      try {
        const p = adjustTimes(a, e);
        if (!p.startUtc && !p.endUtc) return 'Nothing to change.';
        const row = cal(e).eventById(b.event_id)!;
        if (!((p.endUtc ?? row.end_utc) > (p.startUtc ?? row.start_utc))) return 'The end must be after the start.';
      } catch (err) { return (err as Error).message; }
      return null;
    },
    classify: (a, e) => {
      const b = blocks(e).get(a.blockId)!;
      const row = cal(e).eventById(b.event_id)!;
      return b.auto_adjustable === 1 && !row.has_attendees && row.created_by === 'hub' ? 'CONFIRM' : 'CONFIRM_ALWAYS';
    },
    scopeFacts: () => ({ action: 'adjust_block' }),
    describe: (a, e) => {
      const b = blocks(e).get(a.blockId)!;
      const row = cal(e).eventById(b.event_id)!;
      const p = adjustTimes(a, e);
      const tz = row.timezone ?? homeTz(e);
      return { human: `Move your block "${row.title_display}" from ${formatRange(row.start_utc, row.end_utc, tz)} to ${formatRange(p.startUtc ?? row.start_utc, p.endUtc ?? row.end_utc, tz)}. It is your own Hub block; no one else is affected.`, affectedParties: [], undoable: true };
    },
    fingerprint: async (a, e) => {
      const b = blocks(e).get(a.blockId)!;
      const row = cal(e).eventById(b.event_id)!;
      const live = await cal(e).backend.getEvent(row.apple_event_id, row.start_utc);
      if (!live) throw new Error('The block no longer exists in Calendar.');
      return digest([live.startUtc, live.endUtc, live.title]);
    },
    handler: async (a, _c, e) => {
      const prev = cal(e).eventById(blocks(e).get(a.blockId)!.event_id)!;
      const r = await blocks(e).adjust(a.blockId, adjustTimes(a, e));
      return { result: { blockId: r.block.id, start: r.event.start_utc, end: r.event.end_utc }, target: [r.block.id], undoInfo: { restoreBlock: { blockId: r.block.id, start: prev.start_utc, end: prev.end_utc } } };
    },
  });

  registry.register<{ days?: number }>({
    name: 'conflicts_scan',
    description: 'Detect overlaps, overload, deadline risk, away conflicts, routine collisions and protected-window clashes in the next 14 days, each with options and a recommendation.',
    permClass: 'READ',
    handler: async (a, _c, e) => {
      const days = a.days ?? 14;
      if (!(Number.isInteger(days) && days >= 1 && days <= 31)) throw new Error('days must be 1-31.');
      const r = await conflicts(e).scan(days);
      return { result: { conflicts: r.conflicts, count: r.conflicts.length, stale: r.stale, staleSince: r.staleSince }, accessed: [{ source: 'calendar+tasks', count: r.conflicts.length }] };
    },
  });

  registry.register<{ conflictId: string }>({
    name: 'conflicts_resolve_safe',
    description: 'Fix a clash by moving only your own flexible Hub block. Runs by itself only if you have given a standing permission for it.',
    permClass: 'CONFIRM',
    standingEligible: true,
    scopeFacts: () => ({ action: 'auto_adjust_block' }),
    validate: (a, e) => {
      const c = conflicts(e).getOpen(a.conflictId);
      if (!c) return 'That conflict is not open.';
      if (!['overlap', 'protected_window'].includes(c.type)) return 'Only overlaps and protected-window clashes involving your own Hub block can be fixed this way.';
      return c.items.some((i) => i.blockId) ? null : 'This clash does not involve a block the Hub made; it needs your decision.';
    },
    describe: async (a, e) => {
      const plan = await safePlan(a.conflictId, e);
      return { human: `Resolve the clash by moving your own block "${plan.title}" to ${plan.when}. Nothing of yours or anyone else's changes.`, affectedParties: [], undoable: true };
    },
    fingerprint: async (a, e) => digest((await safePlan(a.conflictId, e)).fp),
    handler: async (a, _c, e) => {
      const plan = await safePlan(a.conflictId, e);
      const prev = cal(e).eventById(blocks(e).get(plan.blockId)!.event_id)!;
      await blocks(e).adjust(plan.blockId, { startUtc: plan.start, endUtc: plan.end });
      conflicts(e).markResolved(a.conflictId, `moved block "${plan.title}" to ${plan.when}`);
      return { result: { moved: plan.title, to: plan.when }, target: [plan.blockId], undoInfo: { restoreBlock: { blockId: plan.blockId, start: prev.start_utc, end: prev.end_utc } } };
    },
  });

  async function safePlan(conflictId: string, e: ToolEnv): Promise<{ blockId: string; title: string; start: string; end: string; when: string; fp: unknown }> {
    const c = conflicts(e).getOpen(conflictId);
    const item = c?.items.find((i) => i.blockId && i.start && i.end);
    if (!c || !item || !item.blockId) throw new Error('Nothing safe to move.');
    const b = blocks(e).get(item.blockId);
    const row = b ? cal(e).eventById(b.event_id) : null;
    if (!b || !row || b.auto_adjustable !== 1) throw new Error('That block cannot be adjusted automatically.');
    const tz = homeTz(e);
    const dur = Math.round((Date.parse(row.end_utc) - Date.parse(row.start_utc)) / 60000);
    const start = new Date(Math.max(Date.parse(row.start_utc) - 24 * HOUR, e.clock.now().getTime())).toISOString();
    const s = await findSlots(rules(e, tz), cal(e), { fromUtc: start, toUtc: new Date(Date.parse(row.start_utc) + 4 * 24 * HOUR).toISOString(), durationMin: dur, count: 1, ignoreAppleEventId: row.apple_event_id, notBeforeUtc: e.clock.now().toISOString() });
    const slot = s.slots[0];
    if (!slot) throw new Error('No free slot nearby to move it to; this needs your decision.');
    return { blockId: b.id, title: row.title_display, start: slot.start, end: slot.end, when: slot.when, fp: [row.start_utc, row.end_utc, slot.start] };
  }

  registry.register<{ type: 'FYI' | 'REQUEST' | 'PROPOSAL' | 'CONFLICT'; subject: string; payload: unknown; to?: string[] }>({
    name: 'orchestrator_handoff',
    description: 'Pass a request that belongs to another domain to the Orchestrator (nothing is acted on).',
    permClass: 'PREPARE',
    auditView: (a) => ({ type: a.type, subject: a.subject, to: a.to ?? ['orchestrator'] }),
    handler: (a, ctx, e) => {
      if (!['FYI', 'REQUEST', 'PROPOSAL', 'CONFLICT'].includes(a.type)) throw new Error('type must be FYI, REQUEST, PROPOSAL or CONFLICT.');
      if (typeof a.subject !== 'string' || !a.subject.trim() || a.subject.length > 160) throw new Error('subject must be 1-160 characters.');
      if (JSON.stringify(a.payload ?? null).length > 4000) throw new Error('payload is too large.');
      const id = crypto.randomUUID();
      e.db.prepare('INSERT INTO agent_messages (id, from_agent, to_agents, type, subject, payload, privacy_tags, created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(id, ctx.agent, JSON.stringify(a.to ?? ['orchestrator']), a.type, a.subject.trim(), JSON.stringify(a.payload ?? null), '["general"]', e.clock.now().toISOString());
      return { result: { messageId: id, note: 'Passed to the Orchestrator. Nothing has been done about it yet.' }, target: [id] };
    },
  });

  registry.register<{ days?: number }>({
    name: 'agent_context',
    description: 'Today\'s date, your timezone, preferences, state and the next days\' events: the current context for planning.',
    permClass: 'READ',
    handler: async (a, ctx, e) => {
      const days = Math.min(Math.max(a.days ?? 7, 1), 31);
      const now = e.clock.now();
      await cal(e).eventsFresh(now.toISOString(), new Date(now.getTime() + days * 24 * HOUR).toISOString()); // refresh first; a failure just leaves the cached copy
      const out = await assembleContext(ctx.agent, { context: ctxs(e), memory: e.memory as MemoryService, calendar: cal(e), now, defaultTimezone: e.config.timezone }, { eventsFromUtc: now.toISOString(), eventsToUtc: new Date(now.getTime() + days * 24 * HOUR).toISOString() });
      return { result: out, accessed: [{ source: 'context', count: Object.keys(out.preferences).length }] };
    },
  });
}

export type { ToolContext };
