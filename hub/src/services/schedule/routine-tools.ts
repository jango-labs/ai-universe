import crypto from 'node:crypto';
import type { ToolEnv, ToolRegistry } from '../../core/permissions/registry.ts';
import { parseCadence, validateWindows, type Adherence, type RoutineRow, type RoutineService } from './routines.ts';

const routines = (e: ToolEnv): RoutineService => e.routines as RoutineService;
const digest = (v: unknown): string => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 24);

/** Neutral wording: no scolding, just the facts. */
export function adherenceText(r: RoutineRow, a: Adherence): string {
  const base = `${r.name}: ${a.done} of ${a.goal} this week`;
  const more = a.planned > 0 ? `, ${a.planned} more planned` : '';
  return `${base}${more}.`;
}

interface RoutineArgs {
  name: string;
  description?: string | null;
  cadence: string;
  durationMinutes: number;
  preferredWindows?: unknown;
  flexibility?: 'fixed' | 'flexible';
  importance?: number;
  goalPerWeek?: number | null;
}

function checkRoutine(a: Partial<RoutineArgs>, requireAll: boolean): string | null {
  try {
    if (requireAll || a.name !== undefined) if (typeof a.name !== 'string' || !a.name.trim() || a.name.length > 80) return 'name must be 1-80 characters.';
    if (requireAll || a.cadence !== undefined) parseCadence(String(a.cadence ?? ''));
    if (requireAll || a.durationMinutes !== undefined) if (!(Number.isInteger(a.durationMinutes) && a.durationMinutes! >= 5 && a.durationMinutes! <= 480)) return 'durationMinutes must be 5-480.';
    if (a.preferredWindows !== undefined) validateWindows(a.preferredWindows);
    if (a.flexibility !== undefined && !['fixed', 'flexible'].includes(a.flexibility as string)) return 'flexibility must be fixed or flexible.';
    if (a.importance !== undefined && !(Number.isInteger(a.importance) && a.importance >= 1 && a.importance <= 3)) return 'importance must be 1-3.';
    if (a.goalPerWeek != null && !(Number.isInteger(a.goalPerWeek) && a.goalPerWeek >= 1 && a.goalPerWeek <= 14)) return 'goalPerWeek must be 1-14.';
  } catch (e) {
    return (e as Error).message;
  }
  return null;
}

export function registerRoutineTools(registry: ToolRegistry): void {
  registry.register<Record<string, never>>({
    name: 'routines_list',
    description: 'Your routines: how each repeats ("repeats"), the coming dates and usual times ("upcoming"), whether it is at a fixed time like a booked class ("fixed"), this week\'s progress, and what is blocked on the calendar. To answer "when is my class / when do I usually do X", read "repeats" and "upcoming": for a fixed routine those ARE the times it happens, even if nothing is blocked on the calendar.',
    permClass: 'READ',
    handler: (_a, _c, e) => {
      const rs = routines(e);
      const rows = rs.list(true).map((r) => {
        const a = rs.adherence(r);
        const next = (e.db.prepare("SELECT planned_start FROM routine_instances WHERE routine_id = ? AND outcome IS NULL AND planned_start >= ? ORDER BY planned_start LIMIT 1").get(r.id, e.clock.now().toISOString()) as { planned_start: string } | undefined)?.planned_start ?? null;
        return {
          id: r.id, name: r.name, description: r.description, flexibility: r.flexibility, fixed: r.flexibility === 'fixed', repeats: rs.describeRepeat(r), upcoming: rs.upcoming(r, 14, 8), cadence: r.cadence, durationMinutes: r.duration_min, preferredWindows: rs.windows(r), importance: r.importance, goalPerWeek: rs.goalPerWeek(r),
          active: Boolean(r.active), pausedUntil: r.paused_until, thisWeek: { done: a.done, planned: a.planned, goal: a.goal, missed: a.missed }, summary: adherenceText(r, a),
          missedInARow: a.consecutiveMisses, nextPlanned: next, ...(a.consecutiveMisses >= 2 ? { question: `This has been missed ${a.consecutiveMisses} times in a row. Does it still fit your week? (keep, change the times, or pause it)` } : {}),
        };
      });
      return { result: rows, accessed: [{ source: 'routines', count: rows.length }] };
    },
  });

  registry.register<RoutineArgs>({
    name: 'routines_create',
    description: 'Create a routine to schedule around (for example "work out 3 times a week"). You schedule time for it; you do not design the activity.',
    permClass: 'CONFIRM',
    validate: (a) => checkRoutine(a, true),
    describe: (a) => {
      const w = a.preferredWindows ? validateWindows(a.preferredWindows).map((x) => `${x.days.join('/')} ${x.start}-${x.end}`).join('; ') : 'any free time';
      return { human: `Create the routine "${a.name}": ${a.cadence}, ${a.durationMinutes} minutes, aiming for ${a.goalPerWeek ?? 'its cadence'} a week, preferably ${w}. Nothing is booked yet; I will propose times for you to approve.`, affectedParties: [], undoable: true };
    },
    handler: (a, _c, e) => {
      const r = routines(e).create({ name: a.name.trim(), description: a.description, cadence: a.cadence, durationMinutes: a.durationMinutes, preferredWindows: a.preferredWindows ? validateWindows(a.preferredWindows) : undefined, flexibility: a.flexibility, importance: a.importance, goalPerWeek: a.goalPerWeek });
      return { result: { routineId: r.id, name: r.name }, target: [r.id], undoInfo: { deleteRoutine: r.id } };
    },
  });

  registry.register<{ routineId: string } & Partial<RoutineArgs> & { active?: boolean; pausedUntil?: string | null }>({
    name: 'routines_update',
    description: 'Edit a routine: rename it, change its notes, repeat pattern (cadence), length, preferred days and times, how flexible it is, importance, weekly goal; or pause (pausedUntil) or resume it. Only the fields you give are changed.',
    permClass: 'CONFIRM',
    validate: (a, e) => {
      if (!routines(e).get(a.routineId)) return 'No such routine.';
      const { routineId: _r, ...rest } = a;
      if (Object.keys(rest).length === 0) return 'Nothing to change.';
      if (a.pausedUntil != null && !/^\d{4}-\d{2}-\d{2}$/.test(a.pausedUntil)) return 'pausedUntil must be YYYY-MM-DD.';
      return checkRoutine(rest, false);
    },
    describe: (a, e) => {
      const r = routines(e).get(a.routineId)!;
      const bits: string[] = [];
      const fmtW = (w: unknown): string => (Array.isArray(w) && w.length ? w.map((x: { days: string[]; start: string; end: string }) => `${x.days.map((d) => d.slice(0, 3)).join('/')} ${x.start}-${x.end}`).join('; ') : 'any time');
      const was = { name: r.name, description: r.description ?? '', cadence: r.cadence, durationMinutes: r.duration_min, flexibility: r.flexibility, importance: r.importance, goalPerWeek: routines(e).goalPerWeek(r), active: Boolean(r.active), pausedUntil: r.paused_until };
      for (const [k, v] of Object.entries(a)) {
        if (k === 'routineId') continue;
        if (k === 'preferredWindows') { if (JSON.stringify(v) !== JSON.stringify(routines(e).windows(r))) bits.push(`preferred times ${fmtW(routines(e).windows(r))} → ${fmtW(v)}`); continue; }
        const old = (was as Record<string, unknown>)[k];
        if (JSON.stringify(old) === JSON.stringify(v ?? (k === 'description' ? '' : v))) continue;
        const label = ({ durationMinutes: 'minutes each time', goalPerWeek: 'times per week', pausedUntil: 'paused until', active: 'active', importance: 'importance', flexibility: 'flexibility', cadence: 'repeats', name: 'name', description: 'notes' } as Record<string, string>)[k] ?? k;
        bits.push(`${label}: ${old === null || old === '' || old === undefined ? 'none' : String(old)} → ${v === null || v === '' ? 'none' : String(v)}`);
      }
      return { human: `Change the routine "${r.name}": ${bits.join('; ') || 'no change'}. Occurrences already booked on your calendar stay as they are; new suggestions follow the new settings.`, affectedParties: [], undoable: true };
    },
    fingerprint: (a, e) => digest(routines(e).get(a.routineId)),
    handler: (a, _c, e) => {
      const before = routines(e).get(a.routineId)!;
      const { routineId, preferredWindows, ...rest } = a;
      const r = routines(e).update(routineId, { ...rest, preferredWindows: preferredWindows === undefined ? undefined : validateWindows(preferredWindows) });
      return { result: { routineId: r.id, name: r.name }, target: [r.id], undoInfo: { restoreRoutine: before } };
    },
  });

  registry.register<{ routineId: string; removeFutureEvents?: boolean }>({
    name: 'routines_delete',
    description: 'Delete a routine and its history. Occurrences already on the calendar stay, unless removeFutureEvents is set (then only the future ones the Hub made are removed). Always asks.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => (routines(e).get(a.routineId) ? null : 'No such routine.'),
    describe: (a, e) => {
      const r = routines(e).get(a.routineId)!;
      const n = (e.db.prepare('SELECT COUNT(*) AS n FROM routine_instances WHERE routine_id = ? AND outcome IS NULL AND event_id IS NOT NULL AND planned_start > ?').get(r.id, e.clock.now().toISOString()) as { n: number }).n;
      return { human: `DELETE the routine "${r.name}" and its history. ${a.removeFutureEvents ? `Its ${n} upcoming booked time${n === 1 ? '' : 's'} on your Hub calendar will be removed too.` : `Times already on your calendar (${n} upcoming) stay; remove them yourself if you want.`} This cannot be undone.`, affectedParties: [], undoable: false };
    },
    fingerprint: (a, e) => digest(routines(e).get(a.routineId)),
    auditView: (a) => ({ routineId: a.routineId, removeFutureEvents: Boolean(a.removeFutureEvents) }),
    handler: async (a, _c, e) => {
      const r = routines(e).get(a.routineId)!;
      const out = await routines(e).delete(a.routineId, { removeFutureEvents: Boolean(a.removeFutureEvents) });
      return { result: { deleted: r.name, calendarEventsRemoved: out.eventsRemoved }, target: [a.routineId] };
    },
  });

  registry.register<{ routineId: string; outcome: 'done' | 'skipped' | 'moved' | 'missed'; instanceId?: string; reason?: string }>({
    name: 'routines_log_outcome',
    description: 'Record that a routine occurrence was done, skipped, moved or missed. Reported back neutrally.',
    permClass: 'CONFIRM',
    standingEligible: true,
    scopeFacts: () => ({ action: 'log_outcome' }),
    validate: (a, e) => {
      if (!['done', 'skipped', 'moved', 'missed'].includes(a.outcome)) return 'outcome must be done, skipped, moved or missed.';
      if (!routines(e).get(a.routineId)) return 'No such routine.';
      if (a.reason !== undefined && (typeof a.reason !== 'string' || a.reason.length > 200)) return 'reason must be under 200 characters.';
      return null;
    },
    describe: (a, e) => ({ human: `Record "${routines(e).get(a.routineId)!.name}" as ${a.outcome}${a.reason ? ` (${a.reason})` : ''}. This only updates your routine history.`, affectedParties: [], undoable: true }),
    handler: (a, _c, e) => {
      const rs = routines(e);
      const inst = rs.logOutcome(a.routineId, a.outcome, { instanceId: a.instanceId, reason: a.reason });
      const r = rs.get(a.routineId)!;
      const ad = rs.adherence(r);
      return {
        result: { recorded: a.outcome, summary: adherenceText(r, ad), ...(ad.consecutiveMisses >= 2 ? { question: `That is ${ad.consecutiveMisses} missed in a row. Does this routine still fit your week?` } : {}) },
        target: [inst.id], undoInfo: { clearOutcome: inst.id },
      };
    },
  });

  registry.register<{ routineId: string; weekOf?: string }>({
    name: 'routines_plan',
    description: 'Suggest times for the occurrences still needed this week, inside the routine\'s preferred windows. Books nothing.',
    permClass: 'READ',
    validate: (a, e) => (routines(e).get(a.routineId) ? (a.weekOf !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(a.weekOf) ? 'weekOf must be YYYY-MM-DD.' : null) : 'No such routine.'),
    handler: async (a, _c, e) => {
      const p = await routines(e).planWeek(a.routineId, a.weekOf);
      return { result: p, accessed: [{ source: 'calendar', count: p.options.length }] };
    },
  });

  // ---- significant standing commitments (always asks) ----
  interface CommitArgs { action: 'create' | 'update' | 'pause' | 'end'; id?: string; name?: string; description?: string; cadence?: string; durationMinutes?: number; pausedUntil?: string }
  registry.register<Record<string, never>>({
    name: 'commitments_list',
    description: 'Your significant standing commitments (a weekly class, pickups). The assistant never moves these without asking.',
    permClass: 'READ',
    handler: (_a, _c, e) => ({ result: e.db.prepare('SELECT id, name, description, cadence, duration_min AS durationMinutes, active, paused_until AS pausedUntil FROM recurring_commitments ORDER BY name').all() }),
  });
  registry.register<CommitArgs>({
    name: 'commitments_change',
    description: 'Create, change, pause or end a significant recurring commitment. Always asks.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => {
      if (!['create', 'update', 'pause', 'end'].includes(a.action)) return 'action must be create, update, pause or end.';
      if (a.action === 'create') {
        if (typeof a.name !== 'string' || !a.name.trim() || a.name.length > 80) return 'name must be 1-80 characters.';
        try { parseCadence(String(a.cadence ?? '')); } catch (err) { return (err as Error).message; }
      } else if (!a.id || !e.db.prepare('SELECT 1 FROM recurring_commitments WHERE id = ?').get(a.id)) return 'No such commitment.';
      if (a.cadence && a.action === 'update') { try { parseCadence(a.cadence); } catch (err) { return (err as Error).message; } }
      if (a.action === 'pause' && !(a.pausedUntil && /^\d{4}-\d{2}-\d{2}$/.test(a.pausedUntil))) return 'pausedUntil (YYYY-MM-DD) is required to pause.';
      return null;
    },
    describe: (a, e) => {
      const cur = a.id ? (e.db.prepare('SELECT name FROM recurring_commitments WHERE id = ?').get(a.id) as { name: string } | undefined) : undefined;
      const what = a.action === 'create' ? `Add the standing commitment "${a.name}" (${a.cadence})` : a.action === 'end' ? `END the standing commitment "${cur?.name}"` : a.action === 'pause' ? `Pause "${cur?.name}" until ${a.pausedUntil}` : `Change "${cur?.name}"`;
      return { human: `${what}. This is a significant recurring commitment, so it is always confirmed. Other people are not contacted.`, affectedParties: [], undoable: false };
    },
    fingerprint: (a, e) => digest(a.id ? e.db.prepare('SELECT * FROM recurring_commitments WHERE id = ?').get(a.id) : null),
    handler: (a, _c, e) => {
      const now = e.clock.now().toISOString();
      if (a.action === 'create') {
        const id = crypto.randomUUID();
        e.db.prepare('INSERT INTO recurring_commitments (id, name, description, cadence, duration_min, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(id, a.name!.trim(), a.description ?? null, a.cadence!.toUpperCase(), a.durationMinutes ?? null, now, now);
        return { result: { commitmentId: id }, target: [id] };
      }
      if (a.action === 'end') e.db.prepare('UPDATE recurring_commitments SET active = 0, updated_at = ? WHERE id = ?').run(now, a.id);
      else if (a.action === 'pause') e.db.prepare('UPDATE recurring_commitments SET paused_until = ?, updated_at = ? WHERE id = ?').run(a.pausedUntil, now, a.id);
      else {
        if (a.name) e.db.prepare('UPDATE recurring_commitments SET name = ?, updated_at = ? WHERE id = ?').run(a.name.trim(), now, a.id);
        if (a.description !== undefined) e.db.prepare('UPDATE recurring_commitments SET description = ?, updated_at = ? WHERE id = ?').run(a.description, now, a.id);
        if (a.cadence) e.db.prepare('UPDATE recurring_commitments SET cadence = ?, updated_at = ? WHERE id = ?').run(a.cadence.toUpperCase(), now, a.id);
        if (a.durationMinutes) e.db.prepare('UPDATE recurring_commitments SET duration_min = ?, updated_at = ? WHERE id = ?').run(a.durationMinutes, now, a.id);
      }
      return { result: { commitmentId: a.id, action: a.action }, target: [a.id!] };
    },
  });
}
