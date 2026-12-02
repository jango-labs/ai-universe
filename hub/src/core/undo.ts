import type { App } from '../app.ts';
import { revokeGrant } from './permissions/grants.ts';

interface Candidate {
  auditId: string;
  tool: string;
  undo: Record<string, unknown>;
  at: string;
}

export interface UndoPlan {
  auditId: string;
  tool: string;
  kind: string;
  human: string;
  possible: boolean;
}

const KINDS: Record<string, string> = {
  deleteEvent: 'remove the event the Hub added', deleteTask: 'remove the task the Hub added', reopen: 'reopen the task', restoreEvent: 'put the event back the way it was', restoreBlock: 'move the time block back',
  blocks: 'remove the time blocks the Hub added', created: 'remove what was created from the email item', clearOutcome: 'clear the recorded routine outcome', clearAway: 'end the away period', revokeGrant: 'revoke the standing permission',
  deleteTrip: 'remove the trip the Hub added', deleteSegment: 'remove the trip part the Hub added', restoreTrip: 'put the trip back the way it was', restoreSegment: 'put the trip part back the way it was', deleteRoutine: 'remove the routine', restoreRoutine: 'put the routine back the way it was', restoreTask: 'put the task back the way it was',
  deleteShoot: 'remove the shoot the Hub added', restoreShoot: 'put the shoot back the way it was', unscheduleShoot: 'take the shoot off the calendar again',
  purchasesUndo: 'take back the purchase research change', financeUndo: 'take back the money change', homeUndo: 'take back the change at home', adminUndo: 'take back the paperwork change', healthUndo: 'take back the procedure schedule change',
  mealsUndo: 'take back the meal plan change', recipeUndo: 'take back the recipe change', groceryUndo: 'take back the shopping list change',
};

/** "Undo that": reverse the most recent change that recorded how to undo it (within 24 hours), once. */
export function findUndoable(app: App): Candidate | null {
  const since = new Date(app.clock.now().getTime() - 24 * 3600_000).toISOString();
  const rows = app.db.prepare("SELECT audit_id, tool, undo_info, ts_utc FROM audit_log WHERE undo_info IS NOT NULL AND result IN ('success','partial') AND tool != 'undo_last' AND ts_utc >= ? ORDER BY seq DESC").all(since) as { audit_id: string; tool: string; undo_info: string; ts_utc: string }[];
  for (const r of rows) {
    const done = app.db.prepare("SELECT 1 FROM audit_log WHERE tool = 'undo_last' AND result = 'success' AND target LIKE ?").get(`%${r.audit_id}%`);
    if (done) continue;
    let undo: Record<string, unknown>;
    try { undo = JSON.parse(r.undo_info) as Record<string, unknown>; } catch { continue; }
    return { auditId: r.audit_id, tool: r.tool, undo, at: r.ts_utc };
  }
  return null;
}

export function planUndo(app: App): UndoPlan | null {
  const c = findUndoable(app);
  if (!c) return null;
  const kind = Object.keys(c.undo).find((k) => KINDS[k]);
  if (!kind) {
    const what = Object.keys(c.undo)[0] ?? 'this';
    return { auditId: c.auditId, tool: c.tool, kind: what, possible: false, human: `The last change (${c.tool}) cannot be undone automatically (${what === 'deletedSnapshot' ? 'deleted items cannot be fully restored; a 30-day record exists' : 'no way to reverse it was recorded'}).` };
  }
  return { auditId: c.auditId, tool: c.tool, kind, possible: true, human: `Undo the last change (${c.tool}): ${KINDS[kind]}.` };
}

export async function performUndo(app: App, auditId: string): Promise<{ undone: string }> {
  const c = findUndoable(app);
  if (!c || c.auditId !== auditId) throw new Error('That is no longer the most recent undoable change.');
  const u = c.undo;
  const hubEvent = (id: string) => {
    const row = app.calendar.eventById(id);
    if (!row) throw new Error('That event is already gone.');
    if (row.created_by !== 'hub') throw new Error('Only events the Hub made can be removed by undo.');
    return row;
  };
  if (typeof u.deleteEvent === 'string') await app.calendar.deleteEvent(hubEvent(u.deleteEvent), 'this');
  else if (typeof u.deleteTask === 'string') await app.tasks.delete(u.deleteTask);
  else if (typeof u.reopen === 'string') await app.tasks.reopen(u.reopen);
  else if (u.restoreEvent) {
    const r = u.restoreEvent as { eventId: string; title: string; start: string; end: string; span?: 'this' | 'future' };
    const row = app.calendar.eventById(r.eventId);
    if (!row) throw new Error('That event is no longer there.');
    await app.calendar.updateEvent(row, { title: r.title, startUtc: r.start, endUtc: r.end }, r.span ?? 'this');
  } else if (u.restoreBlock) {
    const r = u.restoreBlock as { blockId: string; start: string; end: string };
    await app.blocks.adjust(r.blockId, { startUtc: r.start, endUtc: r.end });
  } else if (Array.isArray(u.blocks)) {
    for (const id of u.blocks as string[]) {
      const b = app.blocks.get(id);
      const row = b ? app.calendar.eventById(b.event_id) : null;
      if (b && row && row.created_by === 'hub') { await app.calendar.deleteEvent(row, 'this'); app.db.prepare("UPDATE time_blocks SET status = 'released', updated_at = ? WHERE id = ?").run(app.clock.now().toISOString(), id); }
    }
  } else if (typeof u.created === 'string') {
    const [kind, id] = u.created.split(':') as [string, string];
    if (kind === 'event') await app.calendar.deleteEvent(hubEvent(id), 'this');
    else if (kind === 'task') await app.tasks.delete(id);
    app.db.prepare("UPDATE review_queue SET state = 'new', created_item_ref = NULL, decided_at = NULL, updated_at = ? WHERE created_item_ref = ?").run(app.clock.now().toISOString(), u.created);
  } else if (typeof u.clearOutcome === 'string') app.db.prepare('UPDATE routine_instances SET outcome = NULL, reason = NULL WHERE id = ?').run(u.clearOutcome);
  else if (typeof u.clearAway === 'string') app.context.endState('state', `away:${u.clearAway}`, 'owner');
  else if (typeof u.deleteTrip === 'string') await app.travel.deleteTrip(u.deleteTrip);
  else if (typeof u.deleteSegment === 'string') app.travel.deleteSegment(u.deleteSegment);
  else if (u.restoreTrip) app.travel.restoreTripRow(u.restoreTrip as never);
  else if (u.restoreSegment) app.travel.restoreSegmentRow(u.restoreSegment as never);
  else if (typeof u.revokeGrant === 'string') revokeGrant(app.db, app.clock, u.revokeGrant);
  else if (typeof u.deleteRoutine === 'string') { app.db.prepare('DELETE FROM routine_instances WHERE routine_id = ?').run(u.deleteRoutine); app.db.prepare('DELETE FROM routines WHERE id = ?').run(u.deleteRoutine); }
  else if (u.restoreRoutine) {
    app.routines.restoreRow(u.restoreRoutine as never);
  } else if (u.purchasesUndo) await app.purchases.applyUndo(app.purchases.kept<never>((u.purchasesUndo as { stash: string }).stash));
  else if (u.financeUndo) await app.finance.applyUndo(app.finance.kept<never>((u.financeUndo as { stash: string }).stash));
  else if (u.homeUndo) await app.home.applyUndo(app.home.kept<never>((u.homeUndo as { stash: string }).stash));
  else if (u.adminUndo) await app.admin.applyUndo(app.admin.kept<never>((u.adminUndo as { stash: string }).stash));
  else if (u.healthUndo) await app.health.procedures.applyUndo(app.health.procedures.kept<never>((u.healthUndo as { stash: string }).stash));
  else if (u.mealsUndo) {
    const r = u.mealsUndo as { remove: string[]; stash?: string | null };
    for (const id of r.remove) app.meals.deleteMeal(id);
    if (r.stash) for (const s of app.meals.kept<{ meal: never; items: never[] }[]>(r.stash)) app.meals.restoreMeal(s);
  } else if (u.recipeUndo) {
    const r = u.recipeUndo as { remove?: string; stash?: string };
    if (r.remove) app.meals.deleteRecipe(r.remove);
    if (r.stash) app.meals.restoreRecipe(app.meals.kept<never>(r.stash));
  } else if (u.groceryUndo) app.meals.restoreGroceries(app.meals.kept<never>((u.groceryUndo as { stash: string }).stash));
  else if (typeof u.deleteShoot === 'string') app.photography.deleteShootRow(u.deleteShoot);
  else if (u.restoreShoot) { const r = u.restoreShoot as { stash?: string }; app.photography.restoreShootRow(r.stash ? app.photography.kept<never>(r.stash) : (u.restoreShoot as never)); }
  else if (u.unscheduleShoot) {
    const r = u.unscheduleShoot as { shootId: string; prev: { status: 'idea' | 'planned' | 'scheduled' | 'done' | 'skipped'; scheduled_start: string | null; scheduled_end: string | null; event_ref: string | null } };
    await app.photography.restoreAfterSchedule(r.shootId, r.prev);
  } else if (u.restoreTask) {
    const r = u.restoreTask as { taskId: string; title: string; due: string | null };
    await app.tasks.update(r.taskId, { title: r.title, dueUtc: r.due });
  } else throw new Error('This change cannot be undone automatically.');
  return { undone: c.tool };
}
