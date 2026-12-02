import { agentTools, AGENT_NAME, buildAgent1Prompt } from '../../agents/schedule/prompt.ts';
import type { App } from '../../app.ts';
import { assembleContext } from '../../core/context/assemble.ts';
import { renderGatewayResult } from '../../core/orchestrator/runner.ts';
import { TOOL_SCHEMAS } from '../../core/permissions/schemas.ts';
import { buildAgent2Prompt, travelTools } from '../../agents/travel/prompt.ts';
import { TRAVEL_SCHEMAS } from '../../agents/travel/schemas.ts';
import { mayCall, ownerOf } from '../../agents/scope.ts';
import { buildAgent7Prompt, healthTools } from '../../agents/health/prompt.ts';
import { HEALTH_SCHEMAS } from '../../agents/health/schemas.ts';
import { buildAgent9Prompt, purchasesTools } from '../../agents/purchases/prompt.ts';
import { PURCHASES_SCHEMAS } from '../../agents/purchases/schemas.ts';
import { buildAgent10Prompt, financeTools } from '../../agents/finance/prompt.ts';
import { FINANCE_SCHEMAS } from '../../agents/finance/schemas.ts';
import { buildAgent3Prompt, homeTools } from '../../agents/home/prompt.ts';
import { HOME_SCHEMAS } from '../../agents/home/schemas.ts';
import { buildAgent8Prompt, adminTools } from '../../agents/admin/prompt.ts';
import { ADMIN_SCHEMAS } from '../../agents/admin/schemas.ts';
import { buildAgent6Prompt, mealsTools } from '../../agents/meals/prompt.ts';
import { MEALS_SCHEMAS } from '../../agents/meals/schemas.ts';
import { buildAgent4Prompt, knowledgeTools } from '../../agents/knowledge/prompt.ts';
import { KNOWLEDGE_SCHEMAS } from '../../agents/knowledge/schemas.ts';
import { buildAgent5Prompt, photographyTools } from '../../agents/photography/prompt.ts';
import { PHOTOGRAPHY_SCHEMAS } from '../../agents/photography/schemas.ts';

export interface McpSession {
  id: string;
  /** Becomes true once this connection has read third-party content (e.g. email). Standing permissions then stop applying. */
  tainted: boolean;
  deviceId?: string;
}

export interface JsonRpc {
  jsonrpc: '2.0';
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

type Reply = { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string } } | null;

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const HOUR = 3600_000;

const ok = (id: JsonRpc['id'], result: unknown): Reply => ({ jsonrpc: '2.0', id: id ?? null, result });
const err = (id: JsonRpc['id'], code: number, message: string): Reply => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function promptText(app: App): Promise<string> {
  const now = app.clock.now();
  const ctx = await assembleContext(AGENT_NAME, { context: app.context, memory: app.memory, calendar: app.calendar, now, defaultTimezone: app.config.timezone }, { eventsFromUtc: now.toISOString(), eventsToUtc: new Date(now.getTime() + 7 * 24 * HOUR).toISOString() });
  return buildAgent1Prompt(ctx, agentTools(app.registry.list()), 'You are connected through the Hub tool server. Call agent_context for fresh context. Approvals happen outside this chat; you cannot approve anything.');
}

async function travelPromptText(app: App): Promise<string> {
  const now = app.clock.now();
  const ctx = await assembleContext('travel', { context: app.context, memory: app.memory, now, defaultTimezone: app.config.timezone });
  const trips = app.travel.listTrips().slice(0, 12).map((t) => `${t.id}: "${t.name}" ${t.status}${t.start_date ? ` ${t.start_date} to ${t.end_date}` : ' (no dates)'}`).join('\n') || '(no trips yet)';
  return buildAgent2Prompt(ctx, travelTools(app.registry.list()), trips, 'You are connected through the Hub tool server. Approvals happen outside this chat; you cannot approve anything.');
}

async function healthPromptText(app: App): Promise<string> {
  const ctx = await assembleContext('health', { context: app.context, memory: app.memory, now: app.clock.now(), defaultTimezone: app.config.timezone });
  const st = app.health.status();
  return buildAgent7Prompt(ctx, healthTools(app.registry.list()), st.hasData ? `Newest data: ${st.latestDataDate}.` : 'No health data has been imported yet.', 'You are connected through the Hub tool server. Approvals happen outside this chat; you cannot approve anything.');
}

async function photographyPromptText(app: App): Promise<string> {
  const ctx = await assembleContext('photography', { context: app.context, memory: app.memory, now: app.clock.now(), defaultTimezone: app.config.timezone });
  const shoots = app.photography.listShoots().slice(0, 12).map((s) => `${s.id}: "${s.name}" ${s.status}, ${s.light}, ${s.duration_min} min`).join('\n') || '(no shoots yet)';
  const home = app.photography.homeLocation() ? 'Home location is set.' : 'Home location is NOT set (needed to work out the light).';
  return buildAgent5Prompt(ctx, photographyTools(app.registry.list()), `${home}\n${shoots}`, 'You are connected through the Hub tool server. Approvals happen outside this chat; you cannot approve anything.');
}

async function knowledgePromptText(app: App): Promise<string> {
  const ctx = await assembleContext('knowledge', { context: app.context, memory: app.memory, now: app.clock.now(), defaultTimezone: app.config.timezone });
  return buildAgent4Prompt(ctx, knowledgeTools(app.registry.list()), await app.knowledge.statusLine(), 'You are connected through the Hub tool server. You only read; nothing you do changes the Second Brain.');
}

async function mealsPromptText(app: App): Promise<string> {
  const ctx = await assembleContext('meals', { context: app.context, memory: app.memory, now: app.clock.now(), defaultTimezone: app.config.timezone });
  const today = app.meals.today();
  const rows = app.meals.listMeals(today, new Date(Date.parse(`${today}T12:00:00Z`) + 9 * 86400_000).toISOString().slice(0, 10));
  return buildAgent6Prompt(ctx, mealsTools(app.registry.list()), rows.map((m) => `${m.id}: ${m.date} ${m.slot}: ${m.title} (${m.kind}, ${m.status})`).join('\n') || '(nothing planned in the next 10 days)', 'You are connected through the Hub tool server. Approvals happen outside this chat; you cannot approve anything.');
}

async function purchasesPromptText(app: App): Promise<string> {
  const ctx = await assembleContext('purchases', { context: app.context, memory: app.memory, now: app.clock.now(), defaultTimezone: app.config.timezone });
  return buildAgent9Prompt(ctx, purchasesTools(app.registry.list()), app.purchases.summaryLine(), 'You are connected through the Hub tool server. Approvals happen outside this chat; you cannot approve anything.');
}
async function financePromptText(app: App): Promise<string> {
  const ctx = await assembleContext('finance', { context: app.context, memory: app.memory, now: app.clock.now(), defaultTimezone: app.config.timezone });
  return buildAgent10Prompt(ctx, financeTools(app.registry.list()), app.finance.summaryLine(), 'You are connected through the Hub tool server, which is a cloud connection: money tools answer only if the owner allowed that under Money > Privacy. Approvals happen outside this chat; you cannot approve anything. Never take an account or card number in this chat.');
}
async function homePromptText(app: App): Promise<string> {
  const ctx = await assembleContext('home', { context: app.context, memory: app.memory, now: app.clock.now(), defaultTimezone: app.config.timezone });
  return buildAgent3Prompt(ctx, homeTools(app.registry.list()), app.home.summaryLine(), 'You are connected through the Hub tool server. Approvals happen outside this chat; you cannot approve anything.');
}
async function adminPromptText(app: App): Promise<string> {
  const ctx = await assembleContext('admin', { context: app.context, memory: app.memory, now: app.clock.now(), defaultTimezone: app.config.timezone });
  return buildAgent8Prompt(ctx, adminTools(app.registry.list()), app.admin.summaryLine(), 'You are connected through the Hub tool server. Approvals happen outside this chat; you cannot approve anything. Never take a policy, licence or passport number in this chat.');
}

const TRAVEL_NOTE = '\n\nThis server also hosts the Travel Manager for personal trips. For trips, flights, hotels and itineraries use the travel_* tools and follow the "travel_manager" prompt. It also hosts the Health Manager (health_* tools, "health_manager" prompt); health tools only answer if the owner switched them on in the dashboard. It also hosts the Photography Planner (photography_* tools, "photography_planner" prompt) for shoots, the light and free windows, and the Knowledge Manager (knowledge_* tools, "knowledge_manager" prompt) for the owner\'s Second Brain; knowledge tools only answer if the owner switched them on in the dashboard. It also hosts the Meal Planner (meals_* tools, "meals_planner" prompt) for the meal plan and shopping list. It also hosts the Home Coordinator (home_* tools, "home_coordinator" prompt) for maintenance, chores and deliveries at the house, and Personal Admin (admin_* tools, "personal_admin" prompt) for passports, insurance, warranties, subscriptions and when they renew; neither one books, buys, pays or renews anything. It also hosts the Purchase Research Assistant (purchases_* tools, "purchase_research" prompt) and the Household Money Assistant (finance_* tools, "household_money" prompt); money tools answer only if the owner switched that on in the dashboard, and neither one buys, orders or pays anything.';

/** The Hub's MCP server logic (transport-agnostic). The AI can list and call tools; there is no tool that approves anything. */
export async function handleMcp(app: App, session: McpSession, req: JsonRpc): Promise<Reply> {
  const id = req.id;
  switch (req.method) {
    case 'initialize': {
      const wanted = String((req.params as { protocolVersion?: string } | undefined)?.protocolVersion ?? '');
      return ok(id, {
        protocolVersion: SUPPORTED.includes(wanted) ? wanted : SUPPORTED[0],
        capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
        serverInfo: { name: 'personal-ai-hub', version: '0.3.0' },
        instructions: (await promptText(app)) + TRAVEL_NOTE,
      });
    }
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null;
    case 'ping':
      return ok(id, {});
    case 'tools/list': {
      const tools = [...agentTools(app.registry.list()), ...travelTools(app.registry.list()).filter((t) => ownerOf(t.name) === 'travel'), ...healthTools(app.registry.list()).filter((t) => ownerOf(t.name) === 'health'), ...photographyTools(app.registry.list()).filter((t) => ownerOf(t.name) === 'photography'), ...knowledgeTools(app.registry.list()).filter((t) => ownerOf(t.name) === 'knowledge'), ...mealsTools(app.registry.list()).filter((t) => ownerOf(t.name) === 'meals'), ...homeTools(app.registry.list()).filter((t) => ownerOf(t.name) === 'home'), ...adminTools(app.registry.list()).filter((t) => ownerOf(t.name) === 'admin'), ...purchasesTools(app.registry.list()).filter((t) => ownerOf(t.name) === 'purchases'), ...financeTools(app.registry.list()).filter((t) => ownerOf(t.name) === 'finance')].map((t) => ({
        name: t.name,
        description: `${t.description}${t.permClass === 'CONFIRM' || t.permClass === 'CONFIRM_ALWAYS' ? ' Changes things: the owner must approve before it happens.' : ''}`,
        inputSchema: TOOL_SCHEMAS[t.name] ?? TRAVEL_SCHEMAS[t.name] ?? HEALTH_SCHEMAS[t.name] ?? PHOTOGRAPHY_SCHEMAS[t.name] ?? KNOWLEDGE_SCHEMAS[t.name] ?? MEALS_SCHEMAS[t.name] ?? HOME_SCHEMAS[t.name] ?? ADMIN_SCHEMAS[t.name] ?? PURCHASES_SCHEMAS[t.name] ?? FINANCE_SCHEMAS[t.name] ?? { type: 'object' },
        annotations: { readOnlyHint: t.permClass === 'READ' || t.permClass === 'PREPARE', destructiveHint: t.permClass === 'CONFIRM_ALWAYS' },
      }));
      return ok(id, { tools });
    }
    case 'tools/call': {
      const name = String(req.params?.name ?? '');
      const def = app.registry.get(name);
      if (!def || name.startsWith('demo_')) return ok(id, { content: [{ type: 'text', text: JSON.stringify({ status: 'not_allowed', reason: `There is no tool called "${name}".` }) }], isError: true });
      const speaker = ownerOf(name);
      if (!mayCall(speaker, name)) return ok(id, { content: [{ type: 'text', text: JSON.stringify({ status: 'not_allowed', reason: `There is no tool called "${name}".` }) }], isError: true });
      const r = await app.gateway.invoke(name, req.params?.arguments ?? {}, { agent: speaker, origin: 'user', tainted: session.tainted, deviceId: session.deviceId });
      if (def.untrustedOutput) session.tainted = true;
      return ok(id, { content: [{ type: 'text', text: renderGatewayResult(r) }], isError: r.status === 'denied' || r.status === 'error' });
    }
    case 'prompts/list':
      return ok(id, { prompts: [{ name: 'schedule_manager', description: 'Schedule & Productivity Manager, with your current context' }, { name: 'travel_manager', description: 'Travel Manager, with your trips and travel preferences' }, { name: 'health_manager', description: 'Health Manager (answers only if you switched health questions on)' }, { name: 'photography_planner', description: 'Photography Planner, with your shoots and photography preferences' }, { name: 'knowledge_manager', description: 'Knowledge Manager for your Second Brain (answers only if you switched it on)' }, { name: 'meals_planner', description: 'Meal Planner & Grocery Concierge, with this week\'s plan and your food preferences' }, { name: 'home_coordinator', description: 'Home Maintenance & Chore Coordinator, with what is due at the house' }, { name: 'personal_admin', description: 'Personal Admin & Documents, with what is expiring or renewing' }, { name: 'purchase_research', description: 'Purchase & Product Research, with your searches and what you bought' }, { name: 'household_money', description: 'Household Money (answers only if you switched money questions on)' }] });
    case 'prompts/get': {
      if (req.params?.name === 'health_manager') return ok(id, { description: 'Health Manager', messages: [{ role: 'user', content: { type: 'text', text: await healthPromptText(app) } }] });
      if (req.params?.name === 'purchase_research') return ok(id, { description: 'Purchase Research', messages: [{ role: 'user', content: { type: 'text', text: await purchasesPromptText(app) } }] });
      if (req.params?.name === 'household_money') return ok(id, { description: 'Household Money', messages: [{ role: 'user', content: { type: 'text', text: await financePromptText(app) } }] });
      if (req.params?.name === 'home_coordinator') return ok(id, { description: 'Home Coordinator', messages: [{ role: 'user', content: { type: 'text', text: await homePromptText(app) } }] });
      if (req.params?.name === 'personal_admin') return ok(id, { description: 'Personal Admin', messages: [{ role: 'user', content: { type: 'text', text: await adminPromptText(app) } }] });
      if (req.params?.name === 'meals_planner') return ok(id, { description: 'Meal Planner', messages: [{ role: 'user', content: { type: 'text', text: await mealsPromptText(app) } }] });
      if (req.params?.name === 'knowledge_manager') return ok(id, { description: 'Knowledge Manager', messages: [{ role: 'user', content: { type: 'text', text: await knowledgePromptText(app) } }] });
      if (req.params?.name === 'photography_planner') return ok(id, { description: 'Photography Planner', messages: [{ role: 'user', content: { type: 'text', text: await photographyPromptText(app) } }] });
      if (req.params?.name === 'travel_manager') return ok(id, { description: 'Travel Manager', messages: [{ role: 'user', content: { type: 'text', text: await travelPromptText(app) } }] });
      if (req.params?.name !== 'schedule_manager') return err(id, -32602, 'Unknown prompt');
      return ok(id, { description: 'Schedule & Productivity Manager', messages: [{ role: 'user', content: { type: 'text', text: await promptText(app) } }] });
    }
    case 'resources/list':
      return ok(id, { resources: [] });
    case 'resources/templates/list':
      return ok(id, { resourceTemplates: [] });
    default:
      if (req.id === undefined) return null; // unknown notification: ignore
      return err(id, -32601, `Method not found: ${req.method}`);
  }
}
