import type { App } from '../../app.ts';
import { addDays } from '../../core/time.ts';

const HOUR = 3600_000;

/**
 * Looking after the house. Runs hourly. It settles reminders you finished (recording the work and moving jobs on), sends quiet notifications
 * (which respect your quiet hours and daily limits), and, when jobs are coming due, PROPOSES the reminders for your approval. It never creates
 * anything on its own unless you gave that a standing permission.
 */
export async function homeSweep(app: App): Promise<{ sent: number; settled: number; proposed: boolean }> {
  const hm = app.home;
  let sent = 0;
  const tell = async (n: Parameters<App['notify']['request']>[0]): Promise<void> => { const r = await app.notify.request(n); if (r.id && !r.suppressed) sent++; };
  const settled = await hm.settleTasks();
  const today = hm.today();

  for (const m of hm.listMaint()) {
    if (!m.next_due) continue;
    if (m.next_due < today) {
      await tell({ agent: 'home', level: m.hard ? 'important' : 'routine', eventType: 'home_overdue', title: `Overdue at home: ${m.title}`, body: `It was due on ${m.next_due}. Open House to mark it done or move it.`, dedupeKey: `home:overdue:${m.id}:${m.next_due}`, stateHash: m.next_due, relatedRef: `home:${m.id}` });
    } else if (m.next_due <= addDays(today, 3)) {
      await tell({ agent: 'home', level: 'routine', eventType: 'home_due_soon', title: `Coming up at home: ${m.title}`, body: `Due ${m.next_due}.`, dedupeKey: `home:soon:${m.id}:${m.next_due}`, stateHash: m.next_due, relatedRef: `home:${m.id}` });
    }
  }
  for (const d of hm.listDeliveries()) {
    const end = d.expected_to ?? d.expected_on;
    if (!end) continue;
    if (d.expected_on && d.expected_on <= today && end >= today) {
      await tell({ agent: 'home', level: 'routine', eventType: 'home_delivery', title: `Expected today: ${d.what}`, body: d.needs_someone ? 'Someone needs to be home for it.' : 'Check whether it arrived.', dedupeKey: `home:delivery:${d.id}:${today}`, stateHash: today, relatedRef: `home:delivery:${d.id}` });
    } else if (end < today) {
      await tell({ agent: 'home', level: 'routine', eventType: 'home_delivery_late', title: `Did it arrive? ${d.what}`, body: `It was expected by ${end}. Mark it arrived or missed in House.`, dedupeKey: `home:late:${d.id}`, stateHash: end, relatedRef: `home:delivery:${d.id}` });
    }
  }
  // A trip coming up: say once what will fall due at home while you are gone (the handshake with Travel).
  for (const t of app.travel.listTrips()) {
    if (!t.start_date || !t.end_date || !['booked', 'planning'].includes(t.status)) continue;
    const days = Math.round((Date.parse(t.start_date) - Date.parse(today)) / 86400_000);
    if (days < 0 || days > 14) continue;
    const imp = hm.awayImpact(t.start_date, t.end_date);
    if (imp.suggestions.length) {
      await tell({ agent: 'home', level: 'routine', eventType: 'home_away', title: `Before you leave for ${t.name}`, body: imp.suggestions.slice(0, 3).join(' '), dedupeKey: `home:away:${t.id}`, stateHash: String(imp.suggestions.length), relatedRef: `trip:${t.id}` });
    }
  }
  const proposed = await proposeReminders(app, 'home_tasks_sync', hm.tasksNeeded().length > 0, 'home');
  return { sent, settled: settled.maintenance + settled.chores, proposed };
}

/** Ask for approval to make the reminders, once: nothing is proposed if one is already waiting. */
export async function proposeReminders(app: App, tool: string, needed: boolean, agent: string): Promise<boolean> {
  if (!needed) return false;
  const waiting = app.db.prepare("SELECT 1 FROM pending_confirmations WHERE status = 'pending' AND tool = ?").get(tool);
  if (waiting) return false;
  const r = await app.gateway.invoke(tool, {}, { agent, origin: 'schedule', triggerRef: `${agent}_sweep` });
  return r.status === 'pending_confirmation' || r.status === 'ok';
}

export function registerHomeJobs(app: App): void {
  app.scheduler.register({ name: 'home_sweep', schedule: { kind: 'interval', everyMs: HOUR }, run: async () => void (await homeSweep(app)) });
}
