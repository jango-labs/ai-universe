import crypto from 'node:crypto';
import type { Clock } from '../clock.ts';
import type { ContextService } from '../context/service.ts';
import type { Db } from '../db/index.ts';
import type { Logger } from '../log.ts';
import { localToUtc } from '../time.ts';
import { LEVEL_RANK, lower, minLevel, ruleFor, EVENT_TYPES, type DeliveryAdapter, type Level } from './types.ts';

export interface NotifyRequest {
  agent: string;
  level: Level;
  eventType: string;
  title: string;
  body: string;
  relatedRef?: string;
  dedupeKey: string;
  /** Changes when the situation changes (for example a deadline gets closer). Same key + same hash = same notification. */
  stateHash?: string;
}

export interface NotifyOutcome {
  id: string | null;
  requested: Level;
  delivered: Level;
  state: string;
  suppressed: boolean;
  reasons: string[];
}

export interface NotificationRow {
  id: string;
  agent: string;
  event_type: string;
  requested_level: Level;
  delivered_level: Level;
  title: string;
  body: string;
  related_ref: string | null;
  dedupe_key: string;
  state_hash: string;
  state: string;
  demoted_reason: string | null;
  flagged_for_brief: number;
  duplicates: number;
  scheduled_for: string | null;
  sent_at: string | null;
  channel: string | null;
  error: string | null;
  created_at: string;
}

export interface NotifyOptions {
  genericText: boolean;
  defaultTimezone: string;
}

const DEFAULT_CHANNELS: Record<Level, string[]> = { critical: ['push', 'mac'], important: ['push', 'mac'], routine: ['brief'], background: [] };
const RETRY_MINUTES = 10;
const RETRY_WINDOW_HOURS = 6;

function hhmmToday(date: string, hhmm: string, tz: string): number {
  return Date.parse(localToUtc(`${date}T${hhmm}`, tz));
}

/**
 * One service decides everything about interruptions. Agents only REQUEST a level; the rules below (not the agents)
 * decide the delivered level: type caps, mutes, duplicates, daily/weekly budgets, quiet hours, channels.
 */
export class NotificationService {
  private db: Db;
  private clock: Clock;
  private ctx: ContextService;
  private adapters: DeliveryAdapter[];
  private log: Logger;
  private opts: NotifyOptions;

  constructor(db: Db, clock: Clock, ctx: ContextService, adapters: DeliveryAdapter[], log: Logger, opts: NotifyOptions) {
    this.db = db;
    this.clock = clock;
    this.ctx = ctx;
    this.adapters = adapters;
    this.log = log;
    this.opts = opts;
  }

  private tz(): string {
    return this.ctx.value<string>('profile', 'home_timezone') ?? this.opts.defaultTimezone;
  }
  private nowIso(): string {
    return this.clock.now().toISOString();
  }
  private localDate(ms: number): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.tz() }).format(new Date(ms));
  }

  // ---------- quiet hours ----------

  quietHours(): { start: string; end: string } {
    return this.ctx.value<{ start: string; end: string }>('notifications', 'quiet_hours') ?? { start: '22:00', end: '06:30' };
  }

  inQuietHours(at: Date = this.clock.now()): boolean {
    const q = this.quietHours();
    const hm = new Intl.DateTimeFormat('en-GB', { timeZone: this.tz(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
    return q.start <= q.end ? hm >= q.start && hm < q.end : hm >= q.start || hm < q.end;
  }

  /** The next moment quiet hours end. */
  quietEnd(at: Date = this.clock.now()): Date {
    const q = this.quietHours();
    const today = this.localDate(at.getTime());
    let end = hhmmToday(today, q.end, this.tz());
    if (end <= at.getTime()) {
      const [y, m, d] = today.split('-').map(Number) as [number, number, number];
      end = hhmmToday(new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10), q.end, this.tz());
    }
    return new Date(end);
  }

  // ---------- budgets ----------

  budgets(): { importantToday: number; importantMax: number; criticalWeek: number; criticalMax: number } {
    const now = this.clock.now().getTime();
    const dayStart = hhmmToday(this.localDate(now), '00:00', this.tz());
    const exempt = Object.entries(EVENT_TYPES).filter(([, r]) => r.budgetExempt).map(([k]) => k);
    const ph = exempt.map(() => '?').join(',') || "''";
    const live = "state IN ('queued','sent','acknowledged','dismissed','expired')";
    const imp = this.db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE delivered_level='important' AND ${live} AND created_at >= ? AND event_type NOT IN (${ph})`).get(new Date(dayStart).toISOString(), ...exempt) as { n: number };
    const crit = this.db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE delivered_level='critical' AND ${live} AND created_at >= ?`).get(new Date(now - 7 * 86400_000).toISOString()) as { n: number };
    return {
      importantToday: imp.n,
      importantMax: this.ctx.value<number>('notifications', 'max_important_per_day') ?? 3,
      criticalWeek: crit.n,
      criticalMax: this.ctx.value<number>('notifications', 'max_critical_per_week') ?? 2,
    };
  }

  // ---------- the decision ----------

  async request(req: NotifyRequest): Promise<NotifyOutcome> {
    const reasons: string[] = [];
    const rule = ruleFor(req.eventType);
    const requested = req.level;
    let level: Level = minLevel(requested, rule.max);
    if (level !== requested) reasons.push(`"${req.eventType}" events are capped at ${rule.max}`);
    const hash = req.stateHash ?? '';
    const id = crypto.randomUUID();
    const now = this.nowIso();

    const insert = (state: string, delivered: Level, extra: { scheduledFor?: string | null; flagged?: boolean; channel?: string | null } = {}): void => {
      this.db
        .prepare(
          `INSERT INTO notifications (id, agent, event_type, requested_level, delivered_level, title, body, related_ref, dedupe_key, state_hash, state,
             demoted_reason, flagged_for_brief, scheduled_for, channel, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(id, req.agent, req.eventType, requested, delivered, req.title.slice(0, 200), req.body.slice(0, 1000), req.relatedRef ?? null, req.dedupeKey, hash, state,
          reasons.join('; ') || null, extra.flagged ? 1 : 0, extra.scheduledFor ?? null, extra.channel ?? null, now);
    };

    // 1. muted by you -> recorded only
    const muted = this.db.prepare('SELECT id FROM notification_rules WHERE active = 1 AND kind = ? AND event_type = ?').get('mute', req.eventType);
    if (muted) {
      reasons.push('muted by you');
      insert('muted', 'background');
      return { id, requested, delivered: 'background', state: 'muted', suppressed: false, reasons };
    }

    // 2. same thing already told and nothing changed -> suppressed
    const recent = this.db
      .prepare("SELECT id, state_hash FROM notifications WHERE dedupe_key = ? AND created_at >= ? AND state IN ('queued','sent','queued_brief','included','recorded') ORDER BY created_at DESC LIMIT 1")
      .get(req.dedupeKey, new Date(this.clock.now().getTime() - 24 * 3600_000).toISOString()) as { id: string; state_hash: string } | undefined;
    if (recent && recent.state_hash === hash) {
      this.db.prepare('UPDATE notifications SET duplicates = duplicates + 1 WHERE id = ?').run(recent.id);
      return { id: recent.id, requested, delivered: level, state: 'suppressed', suppressed: true, reasons: ['already told; nothing has changed'] };
    }
    if (recent) this.db.prepare("UPDATE notifications SET state='expired' WHERE id = ? AND state IN ('queued','queued_brief')").run(recent.id);

    // 3. budgets: overflow is demoted one level and flagged for the next brief
    let flagged = false;
    const b = this.budgets();
    if (level === 'critical' && b.criticalWeek >= b.criticalMax) {
      level = 'important';
      flagged = true;
      reasons.push(`weekly Critical budget (${b.criticalMax}) used up`);
    }
    if (level === 'important' && !rule.budgetExempt && b.importantToday >= b.importantMax) {
      level = 'routine';
      flagged = true;
      reasons.push(`daily Important budget (${b.importantMax}) used up`);
    }

    // 4. quiet hours
    if ((level === 'critical' || level === 'important') && this.inQuietHours()) {
      const overrides = this.ctx.value<boolean>('notifications', 'critical_overrides_quiet') ?? true;
      if (level === 'critical' && rule.criticalAllowListed && overrides) {
        reasons.push('breaks through quiet hours (allow-listed)');
      } else {
        if (level === 'critical') { level = 'important'; reasons.push('Critical may not break quiet hours for this kind of event'); }
        const when = this.quietEnd();
        reasons.push(`held until quiet hours end`);
        insert('queued', level, { scheduledFor: when.toISOString(), flagged });
        return { id, requested, delivered: level, state: 'queued', suppressed: false, reasons };
      }
    }

    // 5. routine -> next brief; background -> recorded only; the rest goes out now
    if (level === 'background') { insert('recorded', level); return { id, requested, delivered: level, state: 'recorded', suppressed: false, reasons }; }
    if (level === 'routine') { insert('queued_brief', level, { flagged }); return { id, requested, delivered: level, state: 'queued_brief', suppressed: false, reasons }; }
    insert('queued', level, { flagged });
    const state = await this.deliver(id);
    return { id, requested, delivered: level, state, suppressed: false, reasons };
  }

  // ---------- delivery ----------

  private channelsFor(level: Level): string[] {
    const set = this.ctx.value<Record<string, string[]>>('notifications', 'channels_by_level');
    return set?.[level] ?? DEFAULT_CHANNELS[level];
  }

  private genericBody(type: string, level: Level): { title: string; body: string } {
    if (type === 'brief_ready') return { title: 'Personal AI Hub', body: 'Your brief is ready.' };
    return { title: 'Personal AI Hub', body: level === 'critical' ? 'Something needs your attention now.' : 'You have something that needs your attention.' };
  }

  /** Send one queued notification. Returns its new state. */
  async deliver(id: string): Promise<string> {
    const row = this.db.prepare('SELECT * FROM notifications WHERE id = ?').get(id) as NotificationRow | undefined;
    if (!row || row.state !== 'queued') return row?.state ?? 'missing';
    const wanted = this.channelsFor(row.delivered_level);
    const usable = this.adapters.filter((a) => wanted.includes(a.channel) && a.configured());
    const now = this.nowIso();
    if (usable.length === 0) {
      // nothing set up for this level: it still reaches you in the next brief
      this.db.prepare("UPDATE notifications SET state='queued_brief', demoted_reason = COALESCE(demoted_reason || '; ', '') || 'no delivery channel is set up', flagged_for_brief = 1 WHERE id = ?").run(id);
      return 'queued_brief';
    }
    const sentOn: string[] = [];
    const errors: string[] = [];
    let retryable = false;
    for (const a of usable) {
      const text = (a.channel === 'push' && this.opts.genericText) || ruleFor(row.event_type).sensitive ? this.genericBody(row.event_type, row.delivered_level) : { title: row.title, body: row.body };
      const r = await a.send({ title: text.title, body: text.body, level: row.delivered_level });
      if (r.ok) sentOn.push(a.name);
      else { errors.push(`${a.name}: ${r.error ?? 'failed'}`); if (r.retryable) retryable = true; }
    }
    if (sentOn.length) {
      this.db.prepare("UPDATE notifications SET state='sent', sent_at=?, channel=?, error=? WHERE id=?").run(now, sentOn.join('+'), errors.join(' | ') || null, id);
      return 'sent';
    }
    const age = this.clock.now().getTime() - Date.parse(row.created_at);
    if (retryable && age < RETRY_WINDOW_HOURS * 3600_000) {
      this.db.prepare("UPDATE notifications SET scheduled_for=?, error=? WHERE id=?").run(new Date(this.clock.now().getTime() + RETRY_MINUTES * 60_000).toISOString(), errors.join(' | '), id);
      return 'queued';
    }
    this.db.prepare("UPDATE notifications SET state='failed', error=?, flagged_for_brief=1 WHERE id=?").run(errors.join(' | '), id);
    this.log.warn('notification could not be delivered', { id, level: row.delivered_level });
    return 'failed';
  }

  /** Send everything that was held (quiet hours) or is waiting to retry. Several held items go out as ONE summary. */
  async flushDue(): Promise<number> {
    const due = this.db.prepare("SELECT * FROM notifications WHERE state='queued' AND scheduled_for IS NOT NULL AND scheduled_for <= ? ORDER BY created_at").all(this.nowIso()) as unknown as NotificationRow[];
    if (!due.length) return 0;
    const batch = due.filter((d) => d.delivered_level === 'important' && d.error === null);
    if (batch.length > 1) {
      // one summary instead of several pings
      const keep = batch[batch.length - 1]!;
      for (const o of batch.slice(0, -1)) this.db.prepare("UPDATE notifications SET state='included', demoted_reason = COALESCE(demoted_reason || '; ', '') || 'merged into one summary' WHERE id = ?").run(o.id);
      this.db.prepare('UPDATE notifications SET title = ?, body = ? WHERE id = ?').run(`${batch.length} items need your attention`, batch.map((b) => `• ${b.title}`).join('\n').slice(0, 900), keep.id);
      const others = due.filter((d) => !batch.includes(d));
      for (const d of [keep, ...others]) await this.deliver(d.id);
      return due.length;
    }
    for (const d of due) await this.deliver(d.id);
    return due.length;
  }

  // ---------- reading and managing ----------

  list(limit = 30): NotificationRow[] {
    return this.db.prepare('SELECT * FROM notifications ORDER BY created_at DESC, rowid DESC LIMIT ?').all(limit) as unknown as NotificationRow[];
  }

  acknowledge(id: string): boolean {
    return Number(this.db.prepare("UPDATE notifications SET state='acknowledged', ack_at=? WHERE id=? AND state IN ('sent','queued')").run(this.nowIso(), id).changes) === 1;
  }

  /** Routine items, flagged overflow and failed deliveries since the last brief. Marks them as shown. */
  takeBriefDigest(): NotificationRow[] {
    const rows = this.db.prepare("SELECT * FROM notifications WHERE state = 'queued_brief' OR (state = 'failed' AND flagged_for_brief = 1) OR (state IN ('sent','queued') AND flagged_for_brief = 1) ORDER BY created_at").all() as unknown as NotificationRow[];
    for (const r of rows) {
      if (r.state === 'queued_brief') this.db.prepare("UPDATE notifications SET state='included' WHERE id=?").run(r.id);
      else this.db.prepare('UPDATE notifications SET flagged_for_brief = 0 WHERE id=?').run(r.id);
    }
    return rows;
  }

  mute(eventType: string, reason: string | null): string {
    const ex = this.db.prepare('SELECT id FROM notification_rules WHERE active=1 AND kind=? AND event_type=?').get('mute', eventType) as { id: string } | undefined;
    if (ex) return ex.id;
    const id = crypto.randomUUID();
    this.db.prepare('INSERT INTO notification_rules (id, kind, event_type, reason, created_at) VALUES (?,?,?,?,?)').run(id, 'mute', eventType, reason, this.nowIso());
    return id;
  }

  unmute(id: string): boolean {
    return Number(this.db.prepare("UPDATE notification_rules SET active=0, removed_at=? WHERE id=? AND active=1").run(this.nowIso(), id).changes) === 1;
  }

  mutes(): { id: string; event_type: string; reason: string | null; created_at: string }[] {
    return this.db.prepare('SELECT id, event_type, reason, created_at FROM notification_rules WHERE active = 1 ORDER BY created_at').all() as never;
  }

  /** Old sent items fade out; the Hub keeps the record but they stop counting as "open". */
  expireOld(): number {
    const cutoff = new Date(this.clock.now().getTime() - 48 * 3600_000).toISOString();
    return Number(this.db.prepare("UPDATE notifications SET state='expired' WHERE state='sent' AND sent_at < ?").run(cutoff).changes);
  }

  channelsConfigured(): { name: string; configured: boolean }[] {
    return this.adapters.map((a) => ({ name: a.name, configured: a.configured() }));
  }
}

export { LEVEL_RANK, lower };
