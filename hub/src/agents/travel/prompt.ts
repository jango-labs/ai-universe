import type { AssembledContext } from '../../core/context/assemble.ts';
import type { ToolDef } from '../../core/permissions/registry.ts';
import { toolListText } from '../schedule/prompt.ts';
import { toolsFor } from '../scope.ts';
import { AGENT2_PROMPT_TEMPLATE } from './prompt-template.ts';

export const TRAVEL_AGENT_NAME = 'travel';

export function travelTools(all: ToolDef[]): ToolDef[] {
  return toolsFor('travel', all);
}

/** Fill the design's prompt with live context. Nothing else is added or removed. */
export function buildAgent2Prompt(ctx: AssembledContext, tools: ToolDef[], tripsSummary: string, orchestratorFraming = ''): string {
  const pref = JSON.stringify(Object.fromEntries(Object.entries(ctx.preferences).filter(([k]) => k.startsWith('travel.'))), null, 1);
  const state = Object.keys(ctx.state).length ? JSON.stringify(ctx.state) : 'normal (no away period or special mode set)';
  const relevant = JSON.stringify({ profile: ctx.profile, household: ctx.household, memory: ctx.memory }, null, 1);
  const text = AGENT2_PROMPT_TEMPLATE
    .replace('{{date_time_timezone}}', `${ctx.today} (${ctx.timezone})`)
    .replace('{{current_state_flags}}', state)
    .replace('{{preferences_block}}', pref)
    .replace('{{trips_summary}}', tripsSummary)
    .replace('{{assembled_context}}', relevant)
    .replace('{{tool_list_with_permission_levels}}', toolListText(tools));
  return orchestratorFraming ? `${text}\n\n# Task framing from the Orchestrator\n${orchestratorFraming}` : text;
}
