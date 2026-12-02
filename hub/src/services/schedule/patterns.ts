import crypto from 'node:crypto';
import type { Clock } from '../../core/clock.ts';
import type { ContextService } from '../../core/context/service.ts';
import type { Db } from '../../core/db/index.ts';

const DAY = 86400_000;
const MIN_WEEKS = 3;

interface Candidate {
  key: string;
  description: string;
  evidence: number;
  namespace: 'scheduling' | 'notifications';
  prefKey: string;
  value: unknown;
  reason: string;
}

/**
 * W13: notice habits in what you actually do and PROPOSE them as preferences. Proposals only: nothing here changes how the
 * Hub behaves until you approve it, a rejected idea is never raised again, and at most a few are raised per week.
 */
export class PatternService {
  private db: Db;
  private clock: Clock;
  private ctx: ContextService;
  private tz: () => string;
  constructor(db: Db, clock: Clock, ctx: ContextService, tz: () => string) {
    this.db = db;
    this.clock = clock;
    this.ctx = ctx;
    this.tz = tz;
  }

  private local(iso: string): { date: string; hm: string; dow: string } {
    const d = new Date(iso);
    const tz = this.tz();
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);
    const hm = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
    const dow = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(d).toLowerCase();
    return { date, hm, dow };
  }

  private detect(): Candidate[] {
    const now = this.clock.now().getTime();
    const out: Candidate[] = [];
    const from = new Date(now - 56 * DAY).toISOString();
    const events = (this.db.prepare("SELECT start_utc FROM events_index WHERE deleted_flag = 0 AND all_day = 0 AND created_by = 'user' AND start_utc >= ? AND start_utc < ?").all(from, new Date(now + 30 * DAY).toISOString()) as { start_utc: string }[]).map((e) => this.local(e.start_utc));
    const weeks = new Set(events.map((e) => this.weekKey(e.date)));
    const windows = this.ctx.value<{ name: string; days: string[]; start: string; end: string }[]>('scheduling', 'protected_windows') ?? [];
    const allDays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
    if (events.length >= 15 && weeks.size >= MIN_WEEKS) {
      const early = events.filter((e) => e.hm < '09:00').length;
      if (early === 0 && !windows.some((w) => w.start <= '06:00' && w.end >= '09:00')) {
        out.push({ key: 'protected:early-mornings', description: `None of your last ${events.length} events start before 9:00 AM.`, evidence: events.length, namespace: 'scheduling', prefKey: 'protected_windows',
          value: [...windows, { name: 'Early mornings', days: allDays, start: '06:00', end: '09:00' }], reason: `None of your last ${events.length} events (over ${weeks.size} weeks) started before 9:00 AM. Make 6:00-9:00 AM protected?` });
      }
      const late = events.filter((e) => e.hm >= '18:30').length;
      if (late === 0 && !windows.some((w) => w.start <= '18:30' && w.end >= '21:00')) {
        out.push({ key: 'protected:evenings', description: `None of your last ${events.length} events start after 6:30 PM.`, evidence: events.length, namespace: 'scheduling', prefKey: 'protected_windows',
          value: [...windows, { name: 'Evenings', days: allDays, start: '18:30', end: '21:00' }], reason: `None of your last ${events.length} events (over ${weeks.size} weeks) started after 6:30 PM. Make 6:30-9:00 PM protected?` });
      }
    }
    // when approved focus blocks happen
    const blocks = (this.db.prepare("SELECT e.start_utc FROM time_blocks b JOIN events_index e ON e.id = b.event_id WHERE b.status IN ('active','completed') AND b.purpose IN ('task','focus')").all() as { start_utc: string }[]).map((b) => this.local(b.start_utc));
    const energy = this.ctx.value<{ demanding?: string }>('scheduling', 'energy_windows');
    if (blocks.length >= 6 && !energy?.demanding) {
      const am = blocks.filter((b) => b.hm < '12:00').length;
      if (am / blocks.length >= 0.7) {
        out.push({ key: 'energy:demanding-morning', description: `${am} of your ${blocks.length} approved focus blocks are in the morning.`, evidence: blocks.length, namespace: 'scheduling', prefKey: 'energy_windows',
          value: { ...(energy ?? {}), demanding: 'morning' }, reason: `${am} of the ${blocks.length} focus blocks you approved were in the morning. Treat mornings as your best time for demanding work?` });
      }
    }
    // errands on one day
    const errands = (this.db.prepare("SELECT e.start_utc FROM time_blocks b JOIN events_index e ON e.id = b.event_id JOIN tasks t ON t.id = b.linked_task_id WHERE t.context = 'errand' AND b.status IN ('active','completed')").all() as { start_utc: string }[]).map((x) => this.local(x.start_utc));
    const notes = this.ctx.value<string[]>('scheduling', 'notes') ?? [];
    if (errands.length >= 4) {
      const byDay = new Map<string, number>();
      for (const x of errands) byDay.set(`${x.dow}|${x.hm < '12:00' ? 'morning' : 'afternoon'}`, (byDay.get(`${x.dow}|${x.hm < '12:00' ? 'morning' : 'afternoon'}`) ?? 0) + 1);
      const [top, n] = [...byDay.entries()].sort((a, b) => b[1] - a[1])[0]!;
      const [dow, part] = top.split('|') as [string, string];
      const line = `Errands on ${dow[0]!.toUpperCase()}${dow.slice(1)} ${part}`;
      if (n / errands.length >= 0.7 && !notes.includes(line)) {
        out.push({ key: `note:errands-${dow}-${part}`, description: `${n} of your ${errands.length} errand blocks are on ${dow} ${part}.`, evidence: errands.length, namespace: 'scheduling', prefKey: 'notes', value: [...notes, line],
          reason: `${n} of the ${errands.length} errand blocks you approved were on ${dow} ${part}. Note "${line}" as a preference?` });
      }
    }
    return out;
  }

  private weekKey(date: string): string {
    const [y, m, d] = date.split('-').map(Number) as [number, number, number];
    const dow = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
    return new Date(Date.UTC(y, m - 1, d - dow)).toISOString().slice(0, 10);
  }

  /** Bring pattern status in line with what you decided about the proposals, so a decided idea is never raised again. */
  private syncStatus(): void {
    const rows = this.db.prepare("SELECT id, proposal_fact_id FROM scheduling_patterns WHERE status = 'proposed' AND proposal_fact_id IS NOT NULL").all() as { id: string; proposal_fact_id: string }[];
    for (const r of rows) {
      const f = this.ctx.getFact(r.proposal_fact_id);
      const next = !f ? 'rejected' : f.status === 'active' || f.status === 'superseded' ? 'approved' : f.status === 'rejected' ? 'rejected' : null;
      if (next) this.db.prepare('UPDATE scheduling_patterns SET status = ?, updated_at = ? WHERE id = ?').run(next, this.clock.now().toISOString(), r.id);
    }
  }

  /** At most `max` new proposals, and not more often than weekly. Returns what was proposed. */
  run(opts: { max?: number; force?: boolean } = {}): { proposed: { key: string; reason: string }[]; skipped: string | null } {
    if (this.ctx.value<boolean>('scheduling', 'learning_enabled') === false) return { proposed: [], skipped: 'learning is switched off' };
    this.syncStatus();
    const now = this.clock.now();
    const last = this.db.prepare("SELECT value FROM meta WHERE key = 'patterns_last_run'").get() as { value: string } | undefined;
    if (!opts.force && last && now.getTime() - Date.parse(last.value) < 6 * DAY) return { proposed: [], skipped: 'already ran this week' };
    this.db.prepare("INSERT INTO meta(key,value) VALUES('patterns_last_run',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(now.toISOString());
    const proposed: { key: string; reason: string }[] = [];
    for (const c of this.detect()) {
      if (proposed.length >= (opts.max ?? 3)) break;
      const ex = this.db.prepare('SELECT status FROM scheduling_patterns WHERE pattern_key = ?').get(c.key) as { status: string } | undefined;
      if (ex) continue; // already proposed, approved, or rejected: never nag
      const r = this.ctx.propose({ namespace: c.namespace, key: c.prefKey, value: c.value, source: 'observed', confidence: Math.min(0.9, 0.5 + c.evidence / 100), reason: c.reason, agent: 'schedule' });
      if (r.noChange) continue;
      this.db.prepare('INSERT INTO scheduling_patterns (id, pattern_key, description, evidence_count, details, status, proposal_fact_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(crypto.randomUUID(), c.key, c.description, c.evidence, JSON.stringify({ prefKey: c.prefKey }), 'proposed', r.id, now.toISOString(), now.toISOString());
      proposed.push({ key: c.key, reason: c.reason });
    }
    return { proposed, skipped: null };
  }

  list(): { key: string; description: string; evidence: number; status: string }[] {
    this.syncStatus();
    return this.db.prepare('SELECT pattern_key AS key, description, evidence_count AS evidence, status FROM scheduling_patterns ORDER BY created_at').all() as never;
  }
}
