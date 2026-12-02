import { AGENT_NAME } from '../../agents/schedule/prompt.ts';
import { TRAVEL_AGENT_NAME } from '../../agents/travel/prompt.ts';
import { HEALTH_AGENT_NAME } from '../../agents/health/prompt.ts';
import { MEALS_AGENT_NAME } from '../../agents/meals/prompt.ts';
import { KNOWLEDGE_AGENT_NAME } from '../../agents/knowledge/prompt.ts';
import { PHOTOGRAPHY_AGENT_NAME } from '../../agents/photography/prompt.ts';
import { HOME_AGENT_NAME } from '../../agents/home/prompt.ts';
import { ADMIN_AGENT_NAME } from '../../agents/admin/prompt.ts';
import { PURCHASES_AGENT_NAME } from '../../agents/purchases/prompt.ts';
import { FINANCE_AGENT_NAME } from '../../agents/finance/prompt.ts';
import type { Msg } from '../model/index.ts';
import { ModelUnavailableError } from '../model/index.ts';
import type { AgentRunner, RunResult } from './runner.ts';

export type Intent = 'schedule' | 'task' | 'planning' | 'hub' | 'memory' | 'travel' | 'health' | 'photography' | 'knowledge' | 'meals' | 'home' | 'admin' | 'purchases' | 'finance' | 'mail' | 'unknown';

const RULES: [Intent, RegExp][] = [
  ['memory', /\b(what do you (know|remember)|forget|remember that|memory|export my data|proposed (memory|updates?))\b/i],
  ['hub', /\b(what did (my agents|you) do|is everything connected|(?:hub|system|connection|integration|sync) status|audit|why is this on my calendar|undo)\b/i],
  ['task', /\bremind me\b/i],
  ['knowledge', /\b(second brain|my brain|my notes?|my vault|obsidian|knowledge base|what do i know about|what have i (?:saved|written|noted|captured)|what did i (?:decide|write|note|save|capture)|(?:in|from|on) my (?:notes|brain|vault))\b/i],
  ['meals', /\b(meal ?plan(?:ning|s)?|meal prep|what(?:'s| is| should (?:i|we)) (?:for )?(?:dinner|lunch|breakfast|supper)|what (?:should|shall|can) (?:i|we) (?:cook|make|eat|have for)|what to (?:cook|eat|make)|(?:dinner|lunch|breakfast|supper) (?:ideas?|plans?|menu)|plan (?:my |our |the )?(?:meals|dinners|lunches|week'?s (?:meals|dinners))|groceries|grocery (?:list|shopping|run)|shopping list|recipes?|leftovers|cook(?:ing)? (?:tonight|tomorrow|this week)|menu for)\b/i],
  ['photography', /\b(photograph\w*|photo ?(?:shoots?|outings?|sessions?|spots?)|golden hour|blue hour|magic hour|sunrises?|sunsets?|astro ?photo\w*|milky way|night sky|camera|shoots? (?:at|in|on|for|this|next|tomorrow|tonight)|(?:a|the|my|plan|schedule|book) shoots?)\b/i],
  ['purchases', /\b(should i (?:buy|get|upgrade)|thinking (?:of|about) (?:buying|getting)|shortlist|short-list|researching (?:a|an|the|which)|pros and cons|compare (?:the )?(?:[\w\-]+ ){0,3}(?:and|vs\.?|versus|with|to) |what did i (?:buy|pay for)|why did i (?:choose|pick|reject|rule out)|(?:which|what) (?:[\w\-]+ ){0,3}(?:should i|to) (?:buy|get)|price (?:history|i saw)|return (?:window|deadline)|purchase history|things i(?:'ve| have) bought|worth (?:buying|upgrading)|alternatives? to)\b/i],
  ['finance', /\b(my (?:bills?|budgets?|spending|expenses|money|finances)|bills (?:due|coming up|this (?:week|month))|what bills|how much (?:did|have|do) (?:i|we) (?:spend|spent|pay|owe)|spent (?:on|this|last)|spending (?:this|last|on)|household (?:spending|expenses|budget)|cash ?flow|(?:pay|paid|log|record) (?:the |my |a )?(?:bill|electric\w*|rent|mortgage|utilit\w+)|budget (?:left|status)|(?:trip|travel|grocery|dining|monthly) budget|over budget|under budget|expenses? (?:this|last) month)\b/i],
  ['admin', /\b(warrant(?:y|ies)|insurance|subscriptions?|memberships?|paperwork|(?:vehicle|car) registration|registration (?:expires?|renewal|is due)|driver'?s? licen[sc]e|licen[sc]e (?:expires?|expiry|renewal)|service contracts?|passports?\b.{0,40}\b(?:expires?|expiry|renew\w*)|(?:what(?:'s| is)|which things are) (?:expiring|up for renewal|coming up for renewal)|renewals? (?:coming|due|list)|(?:my|the) (?:documents|records) (?:vault|folder))\b/i],
  ['home', /\b(hvac|furnace|boiler|water heater|dishwasher|washing machine|washer and dryer|dryer vent|refrigerator|garbage disposal|gutters?|smoke (?:detectors?|alarms?)|carbon monoxide|plumber|electrician|handyman|roofer|chores?|(?:home|house) maintenance|maintenance (?:jobs?|tasks?|schedule)|(?:air|home|furnace) filters?|deliver(?:y|ies) (?:today|tomorrow|this week|expected)|am i expecting|any packages?|around the house)\b/i],
  ['travel', /\b(?:(?:when|where) (?:did|have|was|were) (?:i|we) (?:go|went|gone|been|travel\w*|visit\w*|fl[yew]\w*|driv\w*|stay\w*)|(?:last|previous|most recent) trip|how many trips|places i(?:'ve| have) (?:been|visited))\b|\b(trips?|travel(?:ling|ing)?|flights?|flying|hotels?|airbnb|airports?|itinerar(?:y|ies)|layovers?|boarding pass|vacations?|holidays? (?:in|to|abroad)|jet ?lag|rental car|abroad|overseas|passports?|visas?|check-?in online|packing list)\b/i],
  ['health', /\b(sleep(?:ing)?|slept|insomnia|steps?|heart rate|resting heart|hrv|blood pressure|blood (?:sugar|glucose|oxygen)|spo2|vo2|vaccin\w*|immuni[sz]\w*|shots?|lab (?:results?|work|tests?)|blood ?work|cholesterol|a1c|medications?|meds|prescriptions?|allerg\w*|my (?:health|vitals|weight|bmi)|weight (?:trend|loss|gain)|workouts? (?:history|stats|summary|trend)|how (?:are|were|have) my workouts|how active|activity (?:levels?|trends?)|fitness (?:level|trend)|calories burned|visit summary|medical records?)\b/i],
  ['mail', /\b(e-?mails?|inbox|offers?|promo(?:tion)?s?|coupons?|bills?|invoices?|receipts?|orders?|shipments?|tracking number|newsletters?|unsubscribe|status match|statements?|(?:email|message)s? from)\b/i],
  ['planning', /\b(plan my|my day|my week|what('s| is) my (day|week)|weekly plan|brief|what do i have time|when can i|find (a )?time|free (time|slot))\b/i],
  ['task', /\b(remind me|to-?do|task|deadline|due|by the \d)/i],
  ['schedule', /\b(meeting|appointment|dinner|lunch|call|event|calendar|move|reschedule|cancel|put|schedule|add)\b/i],
];

/** Questions about where or when the owner has been. Finished trips are hidden unless asked for. */
const PAST_TRAVEL = /\b(when|where) (did|have|was|were) (i|we)\b|\b(last|previous|most recent) trip\b|\bhow many trips\b|\bplaces i(?:'ve| have) (been|visited)\b/i;

export function labelIntent(text: string): Intent {
  for (const [intent, re] of RULES) if (re.test(text)) return intent;
  return 'unknown';
}

export interface Reply {
  intent: Intent;
  agent: string;
  result: RunResult | null;
  /** Set when the model could not be reached; the caller shows this instead and nothing is lost. */
  unavailable?: string;
  /** Set when the request was stopped before reaching the model (for example health questions are switched off). */
  blocked?: string;
}

/**
 * Minimum orchestrator: label the request, hand it to Agent 1 (schedule) or Agent 2 (travel) with a short framing, and report model
 * outages plainly instead of guessing. Agents never read each other's data; they pass messages.
 */
export class Orchestrator {
  private runner: AgentRunner;
  constructor(runner: AgentRunner) {
    this.runner = runner;
  }

  /** Does the model that will answer run on this Mac? */
  isLocal(): boolean {
    return this.runner.isLocal();
  }

  /**
   * `agent` forces a particular agent (the Ask box lets you pick one); otherwise the request is labelled and routed.
   * Health questions are stopped before anything is sent if the model is in the cloud and you have not allowed that.
   */
  async handle(text: string, opts: { history?: Msg[]; deviceId?: string; agent?: 'schedule' | 'travel' | 'health' | 'photography' | 'knowledge' | 'meals' | 'home' | 'admin' | 'purchases' | 'finance' } = {}): Promise<Reply> {
    const labelled = labelIntent(text);
    const intent: Intent = opts.agent === 'health' ? 'health' : opts.agent === 'travel' ? 'travel' : opts.agent === 'photography' ? 'photography' : opts.agent === 'knowledge' ? 'knowledge' : opts.agent === 'meals' ? 'meals' : opts.agent === 'home' ? 'home' : opts.agent === 'admin' ? 'admin' : opts.agent === 'purchases' ? 'purchases' : opts.agent === 'finance' ? 'finance' : opts.agent === 'schedule' && (labelled === 'health' || labelled === 'travel' || labelled === 'photography' || labelled === 'knowledge' || labelled === 'meals' || labelled === 'home' || labelled === 'admin' || labelled === 'purchases' || labelled === 'finance') ? 'unknown' : labelled;
    const agent = intent === 'purchases' ? PURCHASES_AGENT_NAME : intent === 'finance' ? FINANCE_AGENT_NAME : intent === 'home' ? HOME_AGENT_NAME : intent === 'admin' ? ADMIN_AGENT_NAME : intent === 'health' ? HEALTH_AGENT_NAME : intent === 'photography' ? PHOTOGRAPHY_AGENT_NAME : intent === 'knowledge' ? KNOWLEDGE_AGENT_NAME : intent === 'meals' ? MEALS_AGENT_NAME : intent === 'travel' ? TRAVEL_AGENT_NAME : AGENT_NAME;
    if (intent === 'health' && !this.runner.healthAllowed()) {
      return { intent, agent, result: null, blocked: 'Health questions are switched off for the cloud AI, so nothing was sent. Use the local AI on this Mac (Settings > AI engine), which needs no permission because nothing leaves the Mac, or allow Claude to read your health data under Health > Privacy. Your charts, records and imports work without either.' };
    }
    if (intent === 'finance' && !this.runner.financeAllowed()) {
      return { intent, agent, result: null, blocked: 'Money questions are switched off for the cloud AI, so nothing was sent. Use the local AI on this Mac (Settings > AI engine), which needs no permission because nothing leaves the Mac, or allow Claude to read your money records under Money > Privacy. The Money page works without either.' };
    }
    const local = this.runner.isLocal() ? ' You are a small model running on the owner\'s Mac: always get facts from the tools, never from memory; keep the answer short and plain; if a tool returns an error or no data, say exactly that. For anything about an email, offer, bill, order, sender or message, call email_search (and review_queue_list with state "dismissed" or "accepted" as well as the default) before you answer, and never say you cannot access something without trying the tool.' : '';
    const names = ' If a name could mean more than one company or person (for example United Airlines and United Electric), decide from the sender, address or details in the tool results; never combine two. Only name companies, people and places that appear in the tool results; if unsure, ask one short question.';
    const mailHint = intent === 'mail' ? ' This is about something in the owner\'s email. Search with email_search (try the company or sender name and the key words, and a longer time window if nothing is found) and ALWAYS also call review_queue_list with state "all" and query set to the company or key word, because offers and deadlines found in email are recorded there even when a search finds nothing; quote the sender and the date. Do not ask the user for permission to check it, just check. If two senders share a word, decide from the sender address, and never combine them.' : '';
    const framing = (intent === 'health' ? 'Intent label: health. Use the health tools. You are not a clinician: describe the data, never diagnose or advise on treatment.' : intent === 'purchases' ? 'Intent label: purchases. Use the purchases tools: look with purchases_overview, purchases_project_get or purchases_compare before answering and never state a price without the day it was seen. You keep research only: nothing is bought, ordered or paid, and you have no live prices. If the request is really about money, the house, paperwork or a trip, use orchestrator_handoff.' : intent === 'finance' ? 'Intent label: finance. Use the finance tools: look with finance_overview, finance_upcoming or finance_spending before answering and never add numbers up yourself. You record and add up only: you pay nothing, give no financial advice, and never ask for or accept an account or card number. Never pass an amount to another agent.' : intent === 'home' ? 'Intent label: home. Use the home tools: look with home_overview, home_items_list or home_maintenance_list before answering and never work a date out yourself. You keep records and reminders only: nothing is booked, bought, repaired or sent, and you never give instructions for gas, mains electrical, roof or structural work. If the request is really scheduling, a trip, or paperwork such as a warranty or manual, use orchestrator_handoff.' : intent === 'admin' ? 'Intent label: admin. Use the admin tools: look with admin_overview, admin_expiring or admin_records_list before answering and never work a date out yourself. You keep records and reminders only: nothing is renewed, paid, cancelled or sent, and you give no legal, tax or insurance advice. Never ask for or accept a policy, licence or passport number in chat; tell the owner to add it privately on the Paperwork page. If the request is really scheduling, a trip, or something about the house, use orchestrator_handoff.' : intent === 'meals' ? 'Intent label: meals. Use the meals tools: look at the week with meals_week (never guess how busy an evening is) and the preferences, then propose the plan in one meals_plan_apply. You suggest only: nothing is ordered or bought, and you never say a food is safe for an allergy. If the request is really scheduling or trips, use orchestrator_handoff.' : intent === 'knowledge' ? 'Intent label: knowledge. Use the knowledge tools to look in the owner\'s Second Brain; answer only from what they return and say where each fact came from. If the request is really an action (a reminder, calendar entry, trip change), use orchestrator_handoff.' : intent === 'photography' ? 'Intent label: photography. Use the photography tools: look up the light and the best windows with the tools, never work times out yourself. If the request is really about everyday scheduling or trips, use orchestrator_handoff.' : intent === 'travel' ? 'Intent label: travel. Use the trip tools; if the request is really about everyday scheduling, use orchestrator_handoff.' + (PAST_TRAVEL.test(text) ? ' This asks about the PAST (where or when the owner went somewhere). Call travel_trips_list with includeFinished true first and match the place by name or destination; if no trip matches, also look through calendar_get_events for earlier dates (at most 62 days per call) before saying you cannot find it.' : '') : `Intent label: ${intent}. ${intent === 'unknown' ? 'If this is outside personal scheduling, say so and use orchestrator_handoff.' : ''}`.trim()) + mailHint + names + local;
    try {
      const result = await this.runner.run({ userText: text, history: opts.history, deviceId: opts.deviceId, framing, agent, intent });
      return { intent, agent, result };
    } catch (e) {
      if (e instanceof ModelUnavailableError) return { intent, agent, result: null, unavailable: e.message };
      throw e;
    }
  }
}
