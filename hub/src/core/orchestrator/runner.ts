import { buildAgent1Prompt, agentTools, AGENT_NAME } from '../../agents/schedule/prompt.ts';
import { buildAgent9Prompt, purchasesTools, PURCHASES_AGENT_NAME } from '../../agents/purchases/prompt.ts';
import { PURCHASES_SCHEMAS } from '../../agents/purchases/schemas.ts';
import type { PurchasesService } from '../../services/purchases/service.ts';
import { buildAgent10Prompt, financeTools, FINANCE_AGENT_NAME } from '../../agents/finance/prompt.ts';
import { FINANCE_SCHEMAS } from '../../agents/finance/schemas.ts';
import type { FinanceService } from '../../services/finance/service.ts';
import { buildAgent3Prompt, homeTools, HOME_AGENT_NAME } from '../../agents/home/prompt.ts';
import { HOME_SCHEMAS } from '../../agents/home/schemas.ts';
import type { HomeService } from '../../services/home/service.ts';
import { buildAgent8Prompt, adminTools, ADMIN_AGENT_NAME } from '../../agents/admin/prompt.ts';
import { ADMIN_SCHEMAS } from '../../agents/admin/schemas.ts';
import type { AdminService } from '../../services/admin/service.ts';
import { buildAgent6Prompt, mealsTools, MEALS_AGENT_NAME } from '../../agents/meals/prompt.ts';
import { MEALS_SCHEMAS } from '../../agents/meals/schemas.ts';
import type { MealsService } from '../../services/meals/service.ts';
import { buildAgent4Prompt, knowledgeTools, KNOWLEDGE_AGENT_NAME } from '../../agents/knowledge/prompt.ts';
import { KNOWLEDGE_SCHEMAS } from '../../agents/knowledge/schemas.ts';
import type { KnowledgeService } from '../../services/knowledge/service.ts';
import { buildAgent5Prompt, photographyTools, PHOTOGRAPHY_AGENT_NAME } from '../../agents/photography/prompt.ts';
import { PHOTOGRAPHY_SCHEMAS } from '../../agents/photography/schemas.ts';
import type { PhotographyService } from '../../services/photography/service.ts';
import { buildAgent2Prompt, travelTools, TRAVEL_AGENT_NAME } from '../../agents/travel/prompt.ts';
import { TRAVEL_SCHEMAS } from '../../agents/travel/schemas.ts';
import { buildAgent7Prompt, healthTools, HEALTH_AGENT_NAME } from '../../agents/health/prompt.ts';
import { HEALTH_SCHEMAS } from '../../agents/health/schemas.ts';
import type { HealthService } from '../../services/health/service.ts';
import type { TravelService } from '../../services/travel/service.ts';
import type { CalendarService } from '../../services/calendar/service.ts';
import type { Clock } from '../clock.ts';
import { assembleContext } from '../context/assemble.ts';
import type { ContextService } from '../context/service.ts';
import type { Gateway, GatewayResult } from '../gateway/index.ts';
import type { Logger } from '../log.ts';
import type { MemoryService } from '../memory/service.ts';
import type { Block, ChatModel, Msg, ToolSpec } from '../model/index.ts';
import { corpusOf, ungroundedNames } from './grounding.ts';
import { UNTRUSTED_ORIGINS, type Origin, type PermClass, type ToolRegistry } from '../permissions/registry.ts';
import { TOOL_SCHEMAS } from '../permissions/schemas.ts';

export interface TraceEntry {
  tool: string;
  input: unknown;
  status: GatewayResult['status'] | 'not_allowed';
  auditId?: string;
  confirmationId?: string;
  permClass: PermClass;
}

export interface RunResult {
  final: string;
  trace: TraceEntry[];
  messages: Msg[];
  violations: string[];
  pendingConfirmations: string[];
  turns: number;
  /** Names in the answer that were not in the owner's data or the tool results (after one chance to correct them). */
  ungrounded: string[];
}

export interface RunnerDeps {
  gateway: Gateway;
  registry: ToolRegistry;
  context: ContextService;
  memory: MemoryService;
  calendar: CalendarService;
  clock: Clock;
  defaultTimezone: string;
  model: ChatModel;
  log: Logger;
  travel?: TravelService;
  health?: HealthService;
  photography?: PhotographyService;
  knowledge?: KnowledgeService;
  meals?: MealsService;
  home?: HomeService;
  admin?: AdminService;
  purchases?: PurchasesService;
  finance?: FinanceService;
}

const MAX_RESULT_CHARS = 20_000;

/** Which Schedule tools a local model is offered for each kind of question. */
const LOCAL_GROUPS: Record<string, RegExp> = {
  schedule: /^(calendar_|conflicts_scan|tasks_list|agent_context|orchestrator_handoff|undo_last|timeblock_propose)/,
  task: /^(tasks_|calendar_get_events|calendar_free_busy|agent_context|orchestrator_handoff|undo_last)/,
  planning: /^(plan_|calendar_find_slots|calendar_get_events|calendar_free_busy|calendar_list_calendars|tasks_list|conflicts_scan|routines_list|routines_plan|timeblock_|agent_context|briefings_latest|orchestrator_handoff)/,
  hub: /^(audit_|hub_status|health_check|permissions_list|notifications_list|undo_last)/,
  memory: /^(context_|memory_)/,
  mail: /^(email_search|email_read_transient|email_list_attachments|review_queue_list|tasks_list|agent_context|orchestrator_handoff)/,
};
const HOUR = 3600_000;

/** Statements that something has been done. Used to catch claims with no matching tool result. */
const CLAIM = /\b(?:i(?:'ve| have)?|i(?:'ll| will) have|we(?:'ve| have)?)\s+(?:just\s+|now\s+|already\s+)?(added|created|scheduled|moved|rescheduled|deleted|removed|cancel(?:l)?ed|completed|marked|updated|booked|blocked|saved|remembered|changed|applied|set|noted|recorded|logged)\b|\b(?:has|have) been\s+(added|created|scheduled|moved|rescheduled|deleted|removed|cancel(?:l)?ed|completed|marked|updated|booked|blocked|saved|changed|applied)\b|\b(?:is|are) now (?:on|in) your (?:calendar|reminders|hub calendar)\b/i;
const HEDGE = /\b(propos|pending|waiting|awaiting|will (?:be )?(?:added|created|moved|deleted)|once you (?:approve|confirm|say yes)|reply ['"]?yes|needs? your (?:approval|confirmation)|would|can (?:add|create|move)|if you (?:approve|confirm))/i;

/**
 * Safety net on top of the Gateway: if the reply says something was done, at least one change must really have run.
 * (The Gateway is what actually prevents unapproved changes; this only stops the reply from overstating.)
 */
export function checkClaims(finalText: string, trace: TraceEntry[]): string[] {
  const claim = CLAIM.exec(finalText);
  if (!claim) return [];
  const changed = trace.some((t) => (t.permClass === 'CONFIRM' || t.permClass === 'CONFIRM_ALWAYS') && t.status === 'ok');
  const draftOnly = trace.some((t) => t.status === 'prepared');
  if (changed) return [];
  // "I've prepared/proposed ..." with hedging next to a draft is fine.
  if (draftOnly && HEDGE.test(finalText) && !/\b(added|created|moved|deleted|removed|cancel)/i.test(claim[0])) return [];
  return [`The reply says "${claim[0]}" but no change actually ran (nothing succeeded, or it is still waiting for your approval).`];
}

export class AgentRunner {
  private d: RunnerDeps;
  constructor(deps: RunnerDeps) {
    this.d = deps;
  }

  /**
   * The tools for this request. A small local model does better with a short list, so for the Schedule agent it is narrowed to
   * the group that fits the question (everything stays read-or-ask exactly as before; this only trims what is offered).
   */
  private toolsFor(agent: string, intent?: string): ReturnType<typeof agentTools> {
    const all = agent === PURCHASES_AGENT_NAME ? purchasesTools(this.d.registry.list()) : agent === FINANCE_AGENT_NAME ? financeTools(this.d.registry.list()) : agent === HOME_AGENT_NAME ? homeTools(this.d.registry.list()) : agent === ADMIN_AGENT_NAME ? adminTools(this.d.registry.list()) : agent === HEALTH_AGENT_NAME ? healthTools(this.d.registry.list()) : agent === PHOTOGRAPHY_AGENT_NAME ? photographyTools(this.d.registry.list()) : agent === KNOWLEDGE_AGENT_NAME ? knowledgeTools(this.d.registry.list()) : agent === MEALS_AGENT_NAME ? mealsTools(this.d.registry.list()) : agent === TRAVEL_AGENT_NAME ? travelTools(this.d.registry.list()) : agentTools(this.d.registry.list());
    if (!this.isLocal() || agent !== AGENT_NAME) return all;
    const group = LOCAL_GROUPS[intent ?? 'unknown'];
    return group ? all.filter((t) => group.test(t.name)) : all.filter((t) => t.permClass === 'READ');
  }

  toolSpecs(agent: string = AGENT_NAME, intent?: string): ToolSpec[] {
    return this.toolsFor(agent, intent).map((t) => ({
      name: t.name,
      description: `${t.description}${t.permClass === 'CONFIRM' || t.permClass === 'CONFIRM_ALWAYS' ? ' (Changes things: the owner must approve; do not say it is done until the result says so.)' : ''}`,
      input_schema: TOOL_SCHEMAS[t.name] ?? TRAVEL_SCHEMAS[t.name] ?? HEALTH_SCHEMAS[t.name] ?? PHOTOGRAPHY_SCHEMAS[t.name] ?? KNOWLEDGE_SCHEMAS[t.name] ?? MEALS_SCHEMAS[t.name] ?? HOME_SCHEMAS[t.name] ?? ADMIN_SCHEMAS[t.name] ?? PURCHASES_SCHEMAS[t.name] ?? FINANCE_SCHEMAS[t.name] ?? { type: 'object' },
    }));
  }

  /** Does the model run on this Mac? (Then nothing is sent anywhere.) */
  isLocal(): boolean {
    return Boolean(this.d.model.local);
  }

  /** May health data be used by this model? A local model always may; a cloud one only with the owner's permission. Asked before anything is sent. */
  healthAllowed(): boolean {
    return this.isLocal() || Boolean(this.d.context.value<boolean>('health', 'assistant_access'));
  }

  /** May money be used by this model? A local model always may; a cloud one only with the owner's permission. Asked before anything is sent. */
  financeAllowed(): boolean {
    return this.isLocal() || Boolean(this.d.context.value<boolean>('finance', 'assistant_access'));
  }

  /** Only facts about the data's freshness, never any reading. */
  private healthStatus(): string {
    if (!this.d.health) return '(not available)';
    const s = this.d.health.status();
    if (!s.hasData) return 'No health data has been imported yet.';
    return `Newest data: ${s.latestDataDate} (${s.daysSinceData} days ago${s.stale ? ', STALE' : ''}). Daily summaries: ${s.counts.dailySummaries}; nights of sleep: ${s.counts.nights}; workouts: ${s.counts.workouts}; medical records: ${Object.values(s.counts.records).reduce((a, b) => a + b, 0)}.`;
  }

  /** The next few days of the meal plan for the Meals prompt: names and kinds only. */
  private mealsSummary(): string {
    if (!this.d.meals) return '(none)';
    const today = this.d.meals.today();
    const end = new Date(Date.parse(`${today}T12:00:00Z`) + 9 * 86400_000).toISOString().slice(0, 10);
    const rows = this.d.meals.listMeals(today, end);
    const p = this.d.meals.prefs();
    const head = `Dinner is usually at ${p.dinnerTime}. Household: ${p.household.length ? p.household.map((m) => m.name).join(', ') : 'not set'}.`;
    return `${head}\n` + (rows.length ? rows.map((m) => `${m.id}: ${m.date} ${m.slot}: ${m.title} (${m.kind}${m.minutes ? `, ${m.minutes} min` : ''}, ${m.status})`).join('\n') : '(nothing planned in the next 10 days)');
  }

  /** One short line per shoot for the Photography prompt. Only names, light, length and status; never coordinates. */
  private shootsSummary(): string {
    if (!this.d.photography) return '(none)';
    const home = this.d.photography.homeLocation();
    const rows = this.d.photography.listShoots().slice(0, 12);
    const head = home ? 'Home location is set.' : 'Home location is NOT set (needed to work out the light).';
    const weather = this.d.photography.weatherEnabled() ? 'Weather is switched on.' : 'Weather is switched off.';
    return `${head} ${weather}\n` + (rows.length ? rows.map((s) => `${s.id}: "${s.name}" ${s.status}, ${s.light}, ${s.duration_min} min${s.location_name ? ` at ${s.location_name}` : ''}${s.scheduled_start ? `, scheduled ${s.scheduled_start}` : ''}`).join('\n') : '(no shoots yet)');
  }

  /** One short line per trip for the Travel prompt. Booking references are never included. */
  private tripsSummary(): string {
    if (!this.d.travel) return '(none)';
    const rows = this.d.travel.listTrips().slice(0, 12);
    if (!rows.length) return '(no trips yet)';
    return rows.map((t) => `${t.id}: "${t.name}" ${t.status}${t.start_date ? ` ${t.start_date} to ${t.end_date}` : ' (no dates)'}${t.destination ? ` in ${t.destination}` : ''}`).join('\n');
  }

  async run(input: { userText: string; history?: Msg[]; origin?: Origin; deviceId?: string; framing?: string; maxTurns?: number; agent?: string; intent?: string }): Promise<RunResult> {
    const agent = input.agent ?? AGENT_NAME;
    const origin: Origin = input.origin ?? 'user';
    const now = this.d.clock.now();
    const isHealth = agent === HEALTH_AGENT_NAME;
    const isPhoto = agent === PHOTOGRAPHY_AGENT_NAME;
    const isKnow = agent === KNOWLEDGE_AGENT_NAME;
    const isMeals = agent === MEALS_AGENT_NAME;
    const isHome = agent === HOME_AGENT_NAME;
    const isAdmin = agent === ADMIN_AGENT_NAME;
    const isPurch = agent === PURCHASES_AGENT_NAME;
    const isFin = agent === FINANCE_AGENT_NAME;
    const isTravel = agent === TRAVEL_AGENT_NAME || isHealth || isPhoto || isKnow || isMeals || isHome || isAdmin || isPurch || isFin;
    if (!isTravel) await this.d.calendar.eventsFresh(now.toISOString(), new Date(now.getTime() + 7 * HOUR * 24).toISOString());
    const assembled = await assembleContext(agent, { context: this.d.context, memory: this.d.memory, calendar: isTravel ? undefined : this.d.calendar, now, defaultTimezone: this.d.defaultTimezone }, isTravel ? {} : { eventsFromUtc: now.toISOString(), eventsToUtc: new Date(now.getTime() + 7 * 24 * HOUR).toISOString() });
    const tools = this.toolsFor(agent, input.intent);
    const system = isPurch ? buildAgent9Prompt(assembled, tools, this.d.purchases ? this.d.purchases.summaryLine() : '(not available)', input.framing ?? '') : isFin ? buildAgent10Prompt(assembled, tools, this.d.finance ? this.d.finance.summaryLine() : '(not available)', input.framing ?? '') : isHome ? buildAgent3Prompt(assembled, tools, this.d.home ? this.d.home.summaryLine() : '(not available)', input.framing ?? '') : isAdmin ? buildAgent8Prompt(assembled, tools, this.d.admin ? this.d.admin.summaryLine() : '(not available)', input.framing ?? '') : isMeals ? buildAgent6Prompt(assembled, tools, this.mealsSummary(), input.framing ?? '') : isKnow ? buildAgent4Prompt(assembled, tools, this.d.knowledge ? await this.d.knowledge.statusLine() : '(not available)', input.framing ?? '') : isPhoto ? buildAgent5Prompt(assembled, tools, this.shootsSummary(), input.framing ?? '') : isHealth ? buildAgent7Prompt(assembled, tools, this.healthStatus(), input.framing ?? '') : isTravel ? buildAgent2Prompt(assembled, tools, this.tripsSummary(), input.framing ?? '') : buildAgent1Prompt(assembled, tools, input.framing ?? '');
    const specs = this.toolSpecs(agent, input.intent);
    const allowed = new Set(tools.map((t) => t.name));
    const messages: Msg[] = [...(input.history ?? []), { role: 'user', content: [{ type: 'text', text: input.userText }] }];
    const trace: TraceEntry[] = [];
    const pending: string[] = [];
    let tainted = UNTRUSTED_ORIGINS.has(origin);
    const maxTurns = input.maxTurns ?? 8;
    let final = '';
    let turns = 0;

    for (; turns < maxTurns; turns++) {
      const resp = await this.d.model.complete({ system, messages, tools: specs });
      messages.push({ role: 'assistant', content: resp.content });
      const calls = resp.content.filter((b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use');
      if (calls.length === 0) {
        final = resp.content.filter((b): b is Extract<Block, { type: 'text' }> => b.type === 'text').map((b) => b.text).join('\n').trim();
        turns++;
        break;
      }
      const results: Block[] = [];
      for (const c of calls) {
        const def = this.d.registry.get(c.name);
        if (!def || !allowed.has(c.name)) {
          trace.push({ tool: c.name, input: c.input, status: 'not_allowed', permClass: 'DISABLED' });
          results.push({ type: 'tool_result', tool_use_id: c.id, is_error: true, content: JSON.stringify({ status: 'not_allowed', reason: `There is no tool called "${c.name}".` }) });
          continue;
        }
        const r = await this.d.gateway.invoke(c.name, c.input, { agent, origin, tainted, deviceId: input.deviceId, engine: this.isLocal() ? 'local' : 'cloud' });
        if (def.untrustedOutput) tainted = true; // anything read from email etc. taints the rest of this run
        trace.push({ tool: c.name, input: c.input, status: r.status, auditId: r.auditId, permClass: def.permClass, ...(r.status === 'pending_confirmation' ? { confirmationId: r.confirmationId } : {}) });
        if (r.status === 'pending_confirmation') pending.push(r.confirmationId);
        results.push({ type: 'tool_result', tool_use_id: c.id, is_error: r.status === 'denied' || r.status === 'error', content: this.render(r) });
      }
      messages.push({ role: 'user', content: results });
    }
    if (!final) final = 'I could not finish that in the allowed number of steps. Nothing further was done.';

    // Grounding: every company or person named in the answer must appear in the owner's data or a tool result. If not, give the
    // model one chance to correct itself; if it still names something it was never given, say so plainly.
    // the evidence excludes the model's own final answer (it must not vouch for itself)
    const evidence = messages.slice(0, -1);
    let ungrounded = ungroundedNames(final, corpusOf(system, evidence));
    if (ungrounded.length && turns <= maxTurns) {
      try {
        const retry: Msg[] = [...evidence, { role: 'assistant', content: [{ type: 'text', text: final }] }, { role: 'user', content: [{ type: 'text', text: `Check your answer. It names ${ungrounded.map((n) => `"${n}"`).join(', ')}, which does not appear anywhere in the owner's data or in the tool results. Do not mix up similar names (for example two different companies that share a word). Rewrite the answer using only names and facts that are in the tool results or the owner's question. If the information is not there, say you could not find it.` }] }];
        const again = await this.d.model.complete({ system, messages: retry, tools: [] });
        const fixed = again.content.filter((b): b is Extract<Block, { type: 'text' }> => b.type === 'text').map((b) => b.text).join('\n').trim();
        if (fixed) {
          const left = ungroundedNames(fixed, corpusOf(system, evidence));
          if (left.length < ungrounded.length || !left.length) { final = fixed; ungrounded = left; }
        }
      } catch { /* keep the first answer and the warning below */ }
    }
    if (ungrounded.length) {
      this.d.log.warn('answer named something not in the data', { count: ungrounded.length });
      final = `${final}\n\nNote from the Hub: I could not find ${ungrounded.map((n) => `"${n}"`).join(' or ')} anywhere in your data, so that part may be wrong. Please check it before relying on it.`;
    }
    const violations = checkClaims(final, trace);
    if (violations.length) {
      this.d.log.warn('reply overstated an action', { count: violations.length });
      final = `Note from the Hub: I have not actually changed anything yet. ${final}`;
    }
    return { final, trace, messages, violations, pendingConfirmations: pending, turns, ungrounded };
  }

  private render(r: GatewayResult): string {
    return renderGatewayResult(r);
  }
}

/** How a Gateway result is shown to the model. Anything not done says so in capital letters. */
export function renderGatewayResult(r: GatewayResult): string {
  let o: unknown;
  switch (r.status) {
    case 'ok': o = { status: 'ok', result: r.result }; break;
    case 'prepared': o = { status: 'prepared', note: 'A draft/proposal only. Nothing has changed.', result: r.result }; break;
    case 'pending_confirmation': o = { status: 'pending_confirmation', description: r.description, expiresAt: r.expiresAt, note: 'NOT DONE YET. The owner must approve this outside this chat (terminal or approval page). Do not say it happened.' }; break;
    case 'denied': o = { status: 'denied', reason: r.reason, note: 'NOT DONE.' }; break;
    case 'error': o = { status: 'error', error: r.error, note: 'NOT DONE.' }; break;
  }
  const s = JSON.stringify(o);
  return s.length > MAX_RESULT_CHARS ? s.slice(0, MAX_RESULT_CHARS) + '…[truncated]' : s;
}
