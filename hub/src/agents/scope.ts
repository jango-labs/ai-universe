import type { ToolDef } from '../core/permissions/registry.ts';

/**
 * Which agent may call which tool. Enforced in the Gateway, so an agent cannot reach another agent's tools
 * even if it is tricked into trying. The owner (dashboard, terminal) and the Hub itself are not agents and are not limited here.
 */
export const AGENT_IDS = ['schedule', 'travel', 'health', 'photography', 'knowledge', 'meals', 'home', 'admin', 'purchases', 'finance'] as const;
export type AgentId = (typeof AGENT_IDS)[number];

/** Tools every agent may use. These only look at things or make notes; none of them can change your calendar by itself. */
const TRAVEL_BORROWED = new Set([
  'hub_status', 'agent_context', 'context_get', 'context_search', 'context_propose_update', 'memory_list', 'memory_search',
  'calendar_list_calendars', 'calendar_get_events', 'calendar_free_busy', 'tasks_list',
  'email_search', 'email_read_transient', 'email_list_attachments', 'review_queue_list', 'orchestrator_handoff',
]);

const isTravelOwn = (n: string): boolean => n.startsWith('travel_') || n.startsWith('documents_');
/** `health_check` is Agent 1's "is everything connected?" tool, not part of the Health agent. */
const isHealthOwn = (n: string): boolean => n.startsWith('health_') && n !== 'health_check';

/** Read-only and note-taking tools the Health agent may borrow. It gets no calendar, task or email access at all. */
const HEALTH_BORROWED = new Set(['hub_status', 'context_get', 'context_search', 'context_propose_update', 'memory_list', 'memory_search', 'orchestrator_handoff']);
/** Photography reads the calendar to find free time but can never change it itself: only its own tools write (and they ask you first). */
const isPhotoOwn = (n: string): boolean => n.startsWith('photography_');
const PHOTO_BORROWED = new Set([
  'knowledge_search', 'knowledge_get', 'hub_status', 'agent_context', 'context_get', 'context_search', 'context_propose_update', 'memory_list', 'memory_search',
  'calendar_list_calendars', 'calendar_get_events', 'calendar_free_busy', 'orchestrator_handoff',
]);
/** The Second Brain reader. Everything it returns is the owner's personal notes, so nobody else gets these tools (Photography borrows two, limited to its own kinds of note). */
const isKnowledgeOwn = (n: string): boolean => n.startsWith('knowledge_');
const KNOWLEDGE_BORROWED = new Set(['hub_status', 'context_get', 'context_search', 'context_propose_update', 'memory_list', 'memory_search', 'orchestrator_handoff']);
/** Meal plan and shopping list. Meals may read the calendar and look in the Second Brain (recipes, restaurants and the like) but can never change either. */
const isMealsOwn = (n: string): boolean => n.startsWith('meals_');
const MEALS_BORROWED = new Set([
  'knowledge_search', 'knowledge_get', 'hub_status', 'agent_context', 'context_get', 'context_search', 'context_propose_update', 'memory_list', 'memory_search',
  'calendar_list_calendars', 'calendar_get_events', 'calendar_free_busy', 'orchestrator_handoff',
]);
/**
 * Home keeps the house; Personal Admin keeps the paperwork. Each reads the calendar's free time and the Review Queue (to draft a delivery or a
 * renewal), looks in the Second Brain for its own kinds of note, and lists tasks; neither can touch mail itself, the calendar, or the other's records.
 * Personal Admin also borrows the shared document vault's listings (names and dates, never contents).
 */
const isHomeOwn = (n: string): boolean => n.startsWith('home_');
const isAdminOwn = (n: string): boolean => n.startsWith('admin_');
const HOME_BORROWED = new Set([
  'knowledge_search', 'knowledge_get', 'hub_status', 'agent_context', 'context_get', 'context_search', 'context_propose_update', 'memory_list', 'memory_search',
  'calendar_list_calendars', 'calendar_get_events', 'calendar_free_busy', 'tasks_list', 'review_queue_list', 'orchestrator_handoff',
]);
const ADMIN_BORROWED = new Set([
  'knowledge_search', 'knowledge_get', 'hub_status', 'agent_context', 'context_get', 'context_search', 'context_propose_update', 'memory_list', 'memory_search',
  'calendar_list_calendars', 'calendar_get_events', 'tasks_list', 'review_queue_list', 'documents_list', 'documents_expiring', 'orchestrator_handoff',
]);
/**
 * Purchases keeps research and what you bought; it may look in the Second Brain for its own kinds of note and read the Review Queue to draft a purchase.
 * Finance is the most protected compartment: it has no calendar, task, mail or Second Brain tools at all, only its own and the Review Queue (to draft a bill).
 * Nobody else can call a finance tool, and Finance cannot call anyone else's.
 */
const isPurchasesOwn = (n: string): boolean => n.startsWith('purchases_');
const isFinanceOwn = (n: string): boolean => n.startsWith('finance_');
const PURCHASES_BORROWED = new Set([
  'knowledge_search', 'knowledge_get', 'hub_status', 'agent_context', 'context_get', 'context_search', 'context_propose_update', 'memory_list', 'memory_search', 'review_queue_list', 'orchestrator_handoff',
]);
const FINANCE_BORROWED = new Set(['hub_status', 'context_get', 'context_search', 'context_propose_update', 'memory_list', 'memory_search', 'review_queue_list', 'orchestrator_handoff']);
const isDemo = (n: string): boolean => n.startsWith('demo_');

export function mayCall(agent: string, tool: string): boolean {
  if (agent === 'schedule') return !isTravelOwn(tool) && !isHealthOwn(tool) && !isPhotoOwn(tool) && !isKnowledgeOwn(tool) && !isMealsOwn(tool) && !isHomeOwn(tool) && !isAdminOwn(tool) && !isPurchasesOwn(tool) && !isFinanceOwn(tool);
  if (agent === 'travel') return isTravelOwn(tool) || TRAVEL_BORROWED.has(tool);
  if (agent === 'health') return isHealthOwn(tool) || HEALTH_BORROWED.has(tool);
  if (agent === 'meals') return isMealsOwn(tool) || MEALS_BORROWED.has(tool);
  if (agent === 'knowledge') return isKnowledgeOwn(tool) || KNOWLEDGE_BORROWED.has(tool);
  if (agent === 'photography') return isPhotoOwn(tool) || PHOTO_BORROWED.has(tool);
  if (agent === 'home') return isHomeOwn(tool) || HOME_BORROWED.has(tool);
  if (agent === 'purchases') return isPurchasesOwn(tool) || PURCHASES_BORROWED.has(tool);
  if (agent === 'finance') return isFinanceOwn(tool) || FINANCE_BORROWED.has(tool);
  if (agent === 'admin') return isAdminOwn(tool) || ADMIN_BORROWED.has(tool);
  return true; // owner, Hub, system: not agents
}

/** Which agent speaks for a tool when a shared connection (such as the Claude app) calls it. */
export function ownerOf(tool: string): AgentId {
  return isPurchasesOwn(tool) ? 'purchases' : isFinanceOwn(tool) ? 'finance' : isHomeOwn(tool) ? 'home' : isAdminOwn(tool) ? 'admin' : isMealsOwn(tool) ? 'meals' : isKnowledgeOwn(tool) ? 'knowledge' : isPhotoOwn(tool) ? 'photography' : isHealthOwn(tool) ? 'health' : isTravelOwn(tool) ? 'travel' : 'schedule';
}

export function toolsFor(agent: AgentId, all: ToolDef[]): ToolDef[] {
  return all.filter((t) => !isDemo(t.name) && mayCall(agent, t.name));
}
