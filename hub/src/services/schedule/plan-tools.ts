import crypto from 'node:crypto';
import type { NotificationService } from '../../core/notify/service.ts';
import { AGENT_EVENT_TYPES, ruleFor, type Level } from '../../core/notify/types.ts';
import type { ToolEnv, ToolRegistry } from '../../core/permissions/registry.ts';
import { assertTimezone, formatRange, parseWhen } from '../../core/time.ts';
import type { CalendarService } from '../calendar/service.ts';
import type { TaskService } from '../tasks/service.ts';
import type { BriefingService } from './briefing.ts';
import type { TimeBlockService } from './blocks.ts';
import { renderDaily, renderWeekly, type PlanService } from './plans.ts';

const plans = (e: ToolEnv): PlanService => e.plans as PlanService;
const notify = (e: ToolEnv): NotificationService => e.notify as NotificationService;
const briefs = (e: ToolEnv): BriefingService => e.briefings as BriefingService;
const cal = (e: ToolEnv): CalendarService => e.calendar as CalendarService;
const tasks = (e: ToolEnv): TaskService => e.tasks as TaskService;
const blocks = (e: ToolEnv): TimeBlockService => e.blocks as TimeBlockService;
const digest = (v: unknown): string => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 24);

interface ApplyBlock { taskId?: string; routineId?: string; purpose?: 'task' | 'focus' | 'hold' | 'routine'; title?: string; start: string; end: string }

export function registerPlanTools(registry: ToolRegistry): void {
  registry.register<{ date?: string }>({
    name: 'plan_daily',
    description: 'The plan for one day (default today): agenda, tasks due and overdue, conflicts, heads-ups. Changes nothing.',
    permClass: 'READ',
    handler: async (a, _c, e) => {
      if (a.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(a.date)) throw new Error('date must be YYYY-MM-DD.');
      const p = await plans(e).daily({ date: a.date });
      return { result: { plan: p, text: renderDaily(p, 'Plan') }, accessed: [{ source: 'calendar+tasks', count: p.agenda.length + p.dueToday.length + p.overdue.length }] };
    },
  });

  registry.register<{ days?: number }>({
    name: 'plan_weekly',
    description: 'The weekly plan (default next 10 days): load per day, deadlines without time set aside, proposed blocks, triage when overloaded, questions. Changes nothing.',
    permClass: 'READ',
    handler: async (a, _c, e) => {
      if (a.days !== undefined && !(Number.isInteger(a.days) && a.days >= 3 && a.days <= 21)) throw new Error('days must be 3-21.');
      const p = await plans(e).weekly({ days: a.days });
      return { result: { plan: p, text: renderWeekly(p) }, accessed: [{ source: 'calendar+tasks', count: p.days.length }] };
    },
  });

  registry.register<{ type?: 'daily' | 'evening' | 'weekly' }>({
    name: 'briefings_latest',
    description: 'The most recent brief the Hub prepared (morning, evening preview or weekly).',
    permClass: 'READ',
    handler: (a, _c, e) => {
      const b = briefs(e).latest(a.type);
      if (!b) return { result: { message: 'No brief has been prepared yet.' } };
      briefs(e).markOpened(b.id);
      return { result: { type: b.type, forDate: b.for_date, text: b.text, madeBy: b.source === 'ai' ? 'AI wording, checked against the facts' : 'plain template (no AI)', outOfDate: Boolean(b.stale), generatedAt: b.generated_at } };
    },
  });

  registry.register<{ blocks: ApplyBlock[]; timezone?: string }>({
    name: 'plan_apply',
    description: 'Apply a plan you approved: create several time blocks on the Hub calendar at once.',
    permClass: 'CONFIRM',
    validate: (a, e) => {
      if (!Array.isArray(a.blocks) || a.blocks.length === 0 || a.blocks.length > 12) return 'Give 1-12 blocks.';
      try { cal(e).hubCalendar(); } catch (err) { return (err as Error).message; }
      const tz = a.timezone ?? plans(e).tz();
      try { assertTimezone(tz); } catch (err) { return (err as Error).message; }
      for (const [i, b] of a.blocks.entries()) {
        try {
          const s = parseWhen(b.start, tz);
          const en = parseWhen(b.end, tz);
          const m = (Date.parse(en) - Date.parse(s)) / 60000;
          if (!(m >= 5 && m <= 480)) return `Block ${i + 1}: must be between 5 minutes and 8 hours.`;
        } catch (err) { return `Block ${i + 1}: ${(err as Error).message}`; }
        if (b.taskId && !tasks(e).get(b.taskId)) return `Block ${i + 1}: unknown task.`;
        if ((b.purpose ?? (b.taskId ? 'task' : 'hold')) === 'task' && !b.taskId) return `Block ${i + 1}: a task block needs a taskId.`;
        if (b.purpose === 'routine' && !(b.routineId && (e.routines as { get(id: string): unknown }).get(b.routineId))) return `Block ${i + 1}: a routine block needs a known routineId.`;
      }
      return null;
    },
    describe: async (a, e) => {
      const tz = a.timezone ?? plans(e).tz();
      const lines: string[] = [];
      for (const b of a.blocks) {
        const s = parseWhen(b.start, tz);
        const en = parseWhen(b.end, tz);
        await cal(e).eventsFresh(s, en);
        const over = cal(e).conflictsFor(s, en);
        lines.push(`• ${b.title ?? (b.taskId ? `Focus: ${tasks(e).get(b.taskId)!.title}` : 'Hold')}: ${formatRange(s, en, tz)}${over.length ? `  WARNING: overlaps ${over.map((x) => `"${x.title_display}"`).join(', ')}` : ''}`);
      }
      return { human: `Add ${a.blocks.length} time block${a.blocks.length === 1 ? '' : 's'} to your Hub calendar:\n${lines.join('\n')}\nNo one else is affected. Undo: delete the blocks.`, affectedParties: [], undoable: true };
    },
    fingerprint: async (a, e) => {
      const tz = a.timezone ?? plans(e).tz();
      const seen: unknown[] = [];
      for (const b of a.blocks) {
        const f = await cal(e).eventsFresh(parseWhen(b.start, tz), parseWhen(b.end, tz));
        if (f.stale) throw new Error(`Calendar could not be reached (${f.error ?? 'unknown'}).`);
        seen.push(f.events.map((x) => [x.id, x.start_utc, x.end_utc]));
      }
      return digest(seen);
    },
    handler: async (a, ctx, e) => {
      const tz = a.timezone ?? plans(e).tz();
      const made: string[] = [];
      const failed: string[] = [];
      for (const [i, b] of a.blocks.entries()) {
        try {
          const r = await blocks(e).create({
            purpose: b.purpose ?? (b.routineId ? 'routine' : b.taskId ? 'task' : 'hold'), routineId: b.routineId, title: b.title ?? (b.routineId ? ((e.routines as { get(id: string): { name: string } }).get(b.routineId).name) : b.taskId ? `Focus: ${tasks(e).get(b.taskId)!.title}` : 'Hold'),
            startUtc: parseWhen(b.start, tz), endUtc: parseWhen(b.end, tz), timezone: tz, taskId: b.taskId, createdBy: ctx.agent, key: `${ctx.confirmationId ?? 'plan'}:${i}`,
          });
          made.push(r.block.id);
        } catch (err) {
          failed.push(`block ${i + 1}: ${(err as Error).message}`);
        }
      }
      return { result: { created: made.length, failed }, target: made, undoInfo: { blocks: made }, outcome: failed.length ? 'partial' : 'success' };
    },
  });

  registry.register<{ level: Level; eventType: string; title: string; body: string; relatedRef?: string; dedupeKey?: string }>({
    name: 'notify',
    description: 'Ask the Hub to notify the owner at a level (critical, important, routine, background). The Hub decides the real level and may hold, merge, demote or drop it.',
    permClass: 'READ',
    validate: (a) => {
      if (!['critical', 'important', 'routine', 'background'].includes(a.level)) return 'level must be critical, important, routine or background.';
      if (typeof a.title !== 'string' || !a.title.trim() || a.title.length > 120) return 'title must be 1-120 characters.';
      if (typeof a.body !== 'string' || !a.body.trim() || a.body.length > 600) return 'body must be 1-600 characters.';
      if (typeof a.eventType !== 'string') return 'eventType is required.';
      return null;
    },
    auditView: (a) => ({ level: a.level, eventType: a.eventType, title: '[omitted]' }),
    handler: async (a, ctx, e) => {
      const allowed = AGENT_EVENT_TYPES[ctx.agent] ?? [];
      if (!allowed.includes(a.eventType)) throw new Error(`You may request notifications for: ${allowed.join(', ')}.`);
      const r = await notify(e).request({ agent: ctx.agent, level: a.level, eventType: a.eventType, title: a.title.trim(), body: a.body.trim(), relatedRef: a.relatedRef, dedupeKey: a.dedupeKey ?? `${ctx.agent}:${a.eventType}:${a.title.trim().toLowerCase()}`, stateHash: digest(a.body) });
      return { result: { requested: r.requested, delivered: r.delivered, state: r.state, suppressed: r.suppressed, reasons: r.reasons, maxForThisType: ruleFor(a.eventType).max }, target: r.id ? [r.id] : [] };
    },
  });

  registry.register<{ limit?: number }>({
    name: 'notifications_list',
    description: 'Recent notifications and how much of today\'s and this week\'s interruption budget is used.',
    permClass: 'READ',
    handler: (a, _c, e) => {
      const rows = notify(e).list(Math.min(a.limit ?? 15, 50)).map((n) => ({ id: n.id, type: n.event_type, requested: n.requested_level, delivered: n.delivered_level, state: n.state, title: n.title, why: n.demoted_reason, at: n.created_at }));
      return { result: { budgets: notify(e).budgets(), quietHours: notify(e).quietHours(), mutes: notify(e).mutes(), recent: rows }, accessed: [{ source: 'notifications', count: rows.length }] };
    },
  });

  registry.register<{ eventType: string; reason?: string }>({
    name: 'notification_mute',
    description: 'Stop being notified about one kind of thing ("don\'t tell me about this"). Visible and reversible.',
    permClass: 'CONFIRM',
    validate: (a) => (typeof a.eventType === 'string' && a.eventType.length > 0 && a.eventType.length < 60 ? null : 'Name the kind of notification to mute.'),
    describe: (a) => ({ human: `Stop notifying you about "${a.eventType}" items. They will still be recorded and listed in your brief. You can undo this at any time.`, affectedParties: [], undoable: true }),
    handler: (a, _c, e) => ({ result: { muteId: notify(e).mute(a.eventType, a.reason ?? null) } }),
  });

  registry.register<{ muteId: string }>({
    name: 'notification_unmute',
    description: 'Resume notifications that were muted.',
    permClass: 'CONFIRM',
    describe: (a) => ({ human: `Resume notifications for mute rule ${a.muteId}.`, affectedParties: [], undoable: true }),
    handler: (a, _c, e) => {
      if (!notify(e).unmute(a.muteId)) throw new Error('No such active mute.');
      return { result: { resumed: a.muteId } };
    },
  });
}
