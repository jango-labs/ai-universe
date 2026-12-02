import type { Clock } from '../../core/clock.ts';
import type { Db } from '../../core/db/index.ts';
import type { NotificationService, NotifyRequest } from '../../core/notify/service.ts';
import type { Level } from '../../core/notify/types.ts';
import type { CalendarService } from '../calendar/service.ts';
import type { Conflict, ConflictService } from './conflicts.ts';
import type { PlanService } from './plans.ts';

const AGENT = 'schedule';

export class SweepService {
  private db: Db;
  private clock: Clock;
  private conflicts: ConflictService;
  private notify: NotificationService;
  private cal: CalendarService;
  private plans: PlanService;
  private lastScanAt = 0;

  constructor(db: Db, clock: Clock, conflicts: ConflictService, notify: NotificationService, cal: CalendarService, plans: PlanService) {
    this.db = db;
    this.clock = clock;
    this.conflicts = conflicts;
    this.notify = notify;
    this.cal = cal;
    this.plans = plans;
  }

  /** Turn one conflict into a notification request. Time-to-impact decides how loud it may be; the service may still demote it. */
  private toRequest(c: Conflict): NotifyRequest {
    const hasSlot = c.options.some((o) => o.slot);
    let level: Level;
    let type: string;
    switch (c.type) {
      case 'overlap':
        type = c.severity === 'critical' ? 'imminent_overlap' : 'conflict';
        level = c.severity === 'critical' ? 'critical' : c.severity === 'high' ? 'important' : 'routine';
        break;
      case 'deadline_risk':
        // "hard deadline today with no time left" is the Critical case; with a free slot it is Important.
        if (c.severity === 'critical') { type = hasSlot ? 'deadline_risk' : 'hard_deadline_today'; level = hasSlot ? 'important' : 'critical'; }
        else { type = 'deadline_risk'; level = c.severity === 'high' ? 'important' : 'routine'; }
        break;
      case 'away_conflict':
        type = 'away_conflict';
        level = 'important';
        break;
      default:
        type = 'conflict';
        level = c.severity === 'critical' || c.severity === 'high' ? 'important' : 'routine';
    }
    return {
      agent: AGENT, level, eventType: type, title: c.summary.slice(0, 120), body: `${c.summary} ${c.recommendation}`.trim(),
      relatedRef: c.id, dedupeKey: `conflict:${c.dedupeKey}`, stateHash: `${c.severity}|${hasSlot}`,
    };
  }

  /** Hourly (and after calendar changes): look 14 days ahead and tell you about new or worsened problems, once. */
  async conflictSweep(): Promise<{ requested: number; suppressed: number }> {
    this.lastScanAt = this.clock.now().getTime();
    const scan = await this.conflicts.scan(14);
    let requested = 0;
    let suppressed = 0;
    // One message per away period instead of one per item.
    const awayGroups = new Map<string, Conflict[]>();
    for (const c of scan.conflicts) {
      if (c.type === 'away_conflict') {
        const k = c.dedupeKey.split(':')[1]!;
        awayGroups.set(k, [...(awayGroups.get(k) ?? []), c]);
        continue;
      }
      const r = await this.notify.request(this.toRequest(c));
      if (r.suppressed) suppressed++; else requested++;
    }
    for (const [period, list] of awayGroups) {
      const r = await this.notify.request({
        agent: AGENT, level: 'important', eventType: 'away_conflict', title: `${list.length} item${list.length === 1 ? '' : 's'} clash with your away period`,
        body: list.map((c) => `• ${c.summary}`).join('\n').slice(0, 900), dedupeKey: `away-period:${period}`, stateHash: String(list.length),
      });
      if (r.suppressed) suppressed++; else requested++;
    }
    return { requested, suppressed };
  }

  /** Called when the calendar changed; at most once every 5 minutes so a burst of edits is one scan. */
  async onCalendarChanged(): Promise<boolean> {
    if (this.clock.now().getTime() - this.lastScanAt < 5 * 60_000) return false;
    await this.conflictSweep();
    return true;
  }

  /** Things that need attention for reasons other than the schedule itself. */
  async healthSweep(): Promise<number> {
    let n = 0;
    const now = this.clock.now();
    // a proposal about to expire is the one thing worth breaking through quiet hours for
    const soon = this.db.prepare("SELECT id, human_description, expires_at FROM pending_confirmations WHERE status='pending' AND expires_at > ? AND expires_at <= ?").all(now.toISOString(), new Date(now.getTime() + 3600_000).toISOString()) as { id: string; human_description: string; expires_at: string }[];
    for (const c of soon) {
      const r = await this.notify.request({ agent: AGENT, level: 'critical', eventType: 'confirmation_expiring', title: 'A proposal is about to expire', body: `${c.human_description.slice(0, 200)} Approve or reject it within the hour.`, relatedRef: c.id, dedupeKey: `confirm:${c.id}`, stateHash: '' });
      if (!r.suppressed) n++;
    }
    const ok = this.db.prepare("SELECT value FROM sync_state WHERE key = 'events_last_ok'").get() as { value: string } | undefined;
    if (ok && now.getTime() - Date.parse(ok.value) > 30 * 60_000) {
      const r = await this.notify.request({
        agent: AGENT, level: 'important', eventType: 'integration_problem', title: 'Your calendar has not synced for over 30 minutes',
        body: `The last good sync was ${ok.value}. Your iPhone and Apple Calendar are unaffected. Check that Calendar access is still allowed (hub status).`, dedupeKey: 'integration:calendar', stateHash: '',
      });
      if (!r.suppressed) n++;
    }
    return n;
  }

  /**
   * Overdue tasks are carried forward, once per day, and counted. Nothing is moved or dropped silently:
   * the brief lists them and asks; at 3+ pushes it asks "do, delegate, defer or drop?".
   */
  rollover(): number {
    const tz = this.plans.tz();
    const now = this.clock.now();
    const today = this.plans.localDate(now.getTime());
    const rows = this.db.prepare("SELECT * FROM tasks WHERE status IN ('open','scheduled','waiting') AND due_at IS NOT NULL AND (last_rollover_date IS NULL OR last_rollover_date != ?)").all(today) as unknown as import('../tasks/service.ts').TaskRow[];
    let n = 0;
    for (const t of rows) {
      const due = this.plans.dueMs(t, tz);
      if (due === null || due >= now.getTime()) continue;
      // date-only tasks become overdue only after their day ends
      this.db.prepare('UPDATE tasks SET rollover_count = rollover_count + 1, last_rollover_date = ?, updated_at = ? WHERE id = ?').run(today, now.toISOString(), t.id);
      n++;
    }
    return n;
  }
}
