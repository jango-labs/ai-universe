import type { CalendarService } from '../../services/calendar/service.ts';
import { presentEvent } from '../../services/calendar/tools.ts';
import type { ContextService } from './service.ts';
import type { MemoryService } from '../memory/service.ts';
import { formatLocal } from '../time.ts';

export interface AssembledContext {
  agent: string;
  generatedAt: string;
  today: string;
  timezone: string;
  profile: Record<string, unknown>;
  household: Record<string, unknown>;
  preferences: Record<string, unknown>;
  state: Record<string, unknown>;
  memory: { summary: string; id: string }[];
  events?: Record<string, unknown>[];
}

/**
 * The slice of context an agent is allowed to use for a task. Tags are enforced here, in code:
 * protected data, other agents' areas, and personal fields the agent has no need for are simply not included.
 */
export async function assembleContext(
  agent: string,
  deps: { context: ContextService; memory: MemoryService; calendar?: CalendarService; now: Date; defaultTimezone: string },
  opts: { eventsFromUtc?: string; eventsToUtc?: string } = {},
): Promise<AssembledContext> {
  const tz = (deps.context.value<string>('profile', 'home_timezone') ?? deps.defaultTimezone);
  const out: AssembledContext = {
    agent,
    generatedAt: deps.now.toISOString(),
    today: formatLocal(deps.now.toISOString(), tz),
    timezone: tz,
    profile: {},
    household: {},
    preferences: {},
    state: {},
    memory: deps.memory.visibleTo(agent).map((m) => ({ id: m.id, summary: m.summary })),
  };
  for (const e of deps.context.effective(agent)) {
    const target = e.namespace === 'profile' ? out.profile : e.namespace === 'household' ? out.household : e.namespace === 'state' ? out.state : out.preferences;
    target[`${e.namespace}.${e.key}`] = e.value;
  }
  if (deps.calendar && opts.eventsFromUtc && opts.eventsToUtc) {
    const cals = new Map(deps.calendar.visibleCalendars().map((c) => [c.id, c]));
    out.events = deps.calendar.getEvents(opts.eventsFromUtc, opts.eventsToUtc).map((e) => presentEvent(e, cals.get(e.calendar_id), tz));
  }
  return out;
}
