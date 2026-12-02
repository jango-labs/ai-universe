import crypto from 'node:crypto';
import type { Clock } from '../../core/clock.ts';
import type { Db } from '../../core/db/index.ts';
import type { Logger } from '../../core/log.ts';
import { ModelUnavailableError, type ChatModel } from '../../core/model/index.ts';
import type { NotificationService } from '../../core/notify/service.ts';
import type { ContextService } from '../../core/context/service.ts';
import { renderDaily, renderWeekly, type DailyPlan, type PlanService, type WeeklyPlan } from './plans.ts';
import type { SweepService } from './sweeps.ts';

export type BriefType = 'daily' | 'evening' | 'weekly';

export interface Briefing {
  id: string;
  type: BriefType;
  for_date: string;
  source: 'ai' | 'fallback';
  text: string;
  stale: number;
  generated_at: string;
  delivered_at: string | null;
  opened_at: string | null;
}

export interface BriefingDeps {
  db: Db;
  clock: Clock;
  log: Logger;
  plans: PlanService;
  sweeps: SweepService;
  notify: NotificationService;
  ctx: ContextService;
  /** The thinking engine for polishing the brief. Optional: without it (or if it fails) the plain brief is used. */
  model: () => ChatModel | null;
  useModel: () => boolean;
}

const BRIEF_SYSTEM = `You write a short, calm morning brief for one person from the FACTS below.
Rules: use ONLY the facts given; do not add, guess or remove events, tasks, times or numbers; keep every event title and time exactly as given;
no greetings, no motivation, no emoji; plain short lists; at most about 180 words; lead with what matters most today.
Reply with the brief text only.`;

/** Every event and due item the plan contains must still be in the text, or the AI version is thrown away. */
export function validateBrief(plan: DailyPlan, text: string): string | null {
  if (text.length < 20 || text.length > 2500) return 'wrong length';
  const t = text.toLowerCase();
  for (const a of plan.agenda) {
    if (!t.includes(a.title.toLowerCase())) return `missing event "${a.title}"`;
    const startTime = a.when.split('–')[0]!.replace(/\s?(AM|PM)$/i, '').toLowerCase();
    if (!t.includes(startTime)) return `missing time ${startTime}`;
  }
  for (const d of plan.dueToday) if (!t.includes(d.title.toLowerCase())) return `missing due item "${d.title}"`;
  for (const o of plan.overdue) if (!t.includes(o.title.toLowerCase())) return `missing overdue item "${o.title}"`;
  for (const c of plan.conflicts) if (!/overlap|conflict|clash|decision/.test(t)) return 'dropped the conflict warning';
  return null;
}

export class BriefingService {
  private d: BriefingDeps;
  constructor(deps: BriefingDeps) {
    this.d = deps;
  }

  get(type: BriefType, forDate: string): Briefing | null {
    return (this.d.db.prepare('SELECT * FROM briefings WHERE type = ? AND for_date = ?').get(type, forDate) as Briefing | undefined) ?? null;
  }

  latest(type?: BriefType): Briefing | null {
    const sql = type ? 'SELECT * FROM briefings WHERE type = ? ORDER BY generated_at DESC LIMIT 1' : 'SELECT * FROM briefings ORDER BY generated_at DESC LIMIT 1';
    return (this.d.db.prepare(sql).get(...(type ? [type] : [])) as Briefing | undefined) ?? null;
  }

  markOpened(id: string): void {
    this.d.db.prepare('UPDATE briefings SET opened_at = COALESCE(opened_at, ?) WHERE id = ?').run(this.d.clock.now().toISOString(), id);
  }

  /**
   * Make (or fetch) the brief for a day. Once per type per day, so a restart never produces a second one.
   * Order: roll overdue tasks forward, build the plan from live data (cached data if the calendar is down),
   * try the AI for wording (verified), otherwise the plain brief.
   */
  async generate(type: BriefType, opts: { deliver: boolean; forDate?: string; force?: boolean } = { deliver: false }): Promise<Briefing> {
    const today = this.d.plans.localDate(this.d.clock.now().getTime());
    let forDate = opts.forDate ?? today;
    if (type === 'evening' && !opts.forDate) forDate = new Date(Date.parse(`${today}T12:00:00Z`) + 86400_000).toISOString().slice(0, 10);
    const existing = this.get(type, forDate);
    if (existing && !opts.force) return existing;
    if (existing) this.d.db.prepare('DELETE FROM briefings WHERE id = ?').run(existing.id);

    let text: string;
    let source: 'ai' | 'fallback' = 'fallback';
    let planJson: string;
    let stale = false;
    let summary = '';
    if (type === 'weekly') {
      const plan: WeeklyPlan = await this.d.plans.weekly({ record: true });
      text = renderWeekly(plan);
      planJson = JSON.stringify(plan);
      stale = plan.stale;
      summary = `${plan.days.filter((x) => x.overloaded).length} tight day(s), ${plan.proposals.length} proposed block(s)`;
    } else {
      if (type === 'daily') this.d.sweeps.rollover();
      const plan: DailyPlan = await this.d.plans.daily({ date: forDate, includeDigest: type === 'daily' ? () => this.d.notify.takeBriefDigest().map((n) => `${n.title}${n.demoted_reason ? ` (${n.demoted_reason})` : ''}`) : null });
      text = renderDaily(plan, type === 'evening' ? 'Tomorrow preview' : 'Morning brief');
      planJson = JSON.stringify(plan);
      stale = plan.stale;
      summary = `${plan.agenda.length} event${plan.agenda.length === 1 ? '' : 's'}, ${plan.dueToday.length} due`;
      const model = this.d.useModel() ? this.d.model() : null;
      if (model && type === 'daily') {
        try {
          const r = await model.complete({ system: BRIEF_SYSTEM, messages: [{ role: 'user', content: [{ type: 'text', text: `FACTS (JSON):\n${JSON.stringify({ ...plan, digest: undefined })}` }] }], tools: [] });
          const ai = r.content.filter((b): b is { type: 'text'; text: string } => b.type === 'text').map((b) => b.text).join('\n').trim();
          const problem = validateBrief(plan, ai);
          if (problem) this.d.log.warn('AI brief rejected; using the plain brief', { problem: problem.slice(0, 60) });
          else {
            // Things that must always be said are added by the Hub itself, never left to the model.
            const must: string[] = [];
            if (plan.stale) must.push('Note: the calendar could not be reached; this may be out of date.');
            if (plan.pendingApprovals) must.push(`${plan.pendingApprovals} item(s) waiting for your approval.`);
            text = [ai, ...must].join('\n\n');
            source = 'ai';
          }
        } catch (e) {
          if (!(e instanceof ModelUnavailableError)) throw e;
          this.d.log.warn('model unavailable for the brief; using the plain brief');
        }
      }
    }

    const id = crypto.randomUUID();
    const nowIso = this.d.clock.now().toISOString();
    this.d.db.prepare('INSERT INTO briefings (id, type, for_date, source, text, plan_json, stale, generated_at) VALUES (?,?,?,?,?,?,?,?)').run(id, type, forDate, source, text, planJson, stale ? 1 : 0, nowIso);

    if (opts.deliver) {
      if (type === 'daily' && (this.d.ctx.value<boolean>('notifications', 'brief_push') ?? true)) {
        await this.d.notify.request({ agent: 'schedule', level: 'important', eventType: 'brief_ready', title: 'Your morning brief is ready', body: `${summary}. Ask the assistant or run "hub brief show".`, dedupeKey: `brief:daily:${forDate}`, stateHash: id });
      } else if (type === 'weekly') {
        await this.d.notify.request({ agent: 'schedule', level: 'important', eventType: 'weekly_planning', title: 'Weekly planning is ready', body: `${summary}. Review it and tell me what to do about the open questions.`, dedupeKey: `brief:weekly:${forDate}`, stateHash: id });
      }
      this.d.db.prepare('UPDATE briefings SET delivered_at = ? WHERE id = ?').run(nowIso, id);
    }
    return this.get(type, forDate)!;
  }
}
