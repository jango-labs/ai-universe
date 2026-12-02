import type { AssembledContext } from '../../core/context/assemble.ts';
import type { PermClass, ToolDef } from '../../core/permissions/registry.ts';
import { toolsFor } from '../scope.ts';
import { AGENT1_PROMPT_TEMPLATE } from './prompt-template.ts';

export const AGENT_NAME = 'schedule';

const LEVEL: Record<PermClass, string> = {
  READ: 'READ',
  PREPARE: 'PREPARE (stores a draft/proposal; nothing outside changes)',
  CONFIRM: 'EXECUTE WITH CONFIRMATION (may run by itself only if a matching standing permission exists)',
  CONFIRM_ALWAYS: 'ALWAYS CONFIRM (never automatic)',
  DISABLED: 'DISABLED',
};

/** Tools Agent 1 may call: everything the Hub registers except throwaway demo tools. */
export function agentTools(all: ToolDef[]): ToolDef[] {
  return toolsFor('schedule', all);
}

export function toolListText(tools: ToolDef[]): string {
  return tools
    .map((t) => {
      const dyn = t.classify ? ' [level depends on the item: edits to things you did not create, repeating events, or events with other people always need confirmation]' : '';
      return `- ${t.name} — ${LEVEL[t.permClass]}${dyn}: ${t.description}`;
    })
    .join('\n');
}

/** Fill the design's prompt with the live context. Nothing else is added or removed. */
export function buildAgent1Prompt(ctx: AssembledContext, tools: ToolDef[], orchestratorFraming = ''): string {
  const pref = JSON.stringify(ctx.preferences, null, 1);
  const state = Object.keys(ctx.state).length ? JSON.stringify(ctx.state) : 'normal (no away period or special mode set)';
  const relevant = JSON.stringify({ profile: ctx.profile, household: ctx.household, memory: ctx.memory, events: ctx.events ?? '(call agent_context or calendar_get_events for events)' }, null, 1);
  const text = AGENT1_PROMPT_TEMPLATE
    .replace('{{date_time_timezone}}', `${ctx.today} (${ctx.timezone})`)
    .replace('{{current_state_flags}}', state)
    .replace('{{preferences_block}}', pref)
    .replace('{{assembled_context}}', relevant)
    .replace('{{tool_list_with_permission_levels}}', toolListText(tools));
  return orchestratorFraming ? `${text}\n\n# Task framing from the Orchestrator\n${orchestratorFraming}` : text;
}
