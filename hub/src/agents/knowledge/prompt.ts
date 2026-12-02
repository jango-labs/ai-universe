import type { AssembledContext } from '../../core/context/assemble.ts';
import type { ToolDef } from '../../core/permissions/registry.ts';
import { toolListText } from '../schedule/prompt.ts';
import { toolsFor } from '../scope.ts';
import { AGENT4_PROMPT_TEMPLATE } from './prompt-template.ts';

export const KNOWLEDGE_AGENT_NAME = 'knowledge';

export function knowledgeTools(all: ToolDef[]): ToolDef[] {
  return toolsFor('knowledge', all);
}

/** Fill the design's prompt with live context. Nothing else is added or removed. */
export function buildAgent4Prompt(ctx: AssembledContext, tools: ToolDef[], brainStatus: string, orchestratorFraming = ''): string {
  const pref = JSON.stringify(Object.fromEntries(Object.entries(ctx.preferences).filter(([k]) => k.startsWith('knowledge.'))), null, 1);
  const state = Object.keys(ctx.state).length ? JSON.stringify(ctx.state) : 'normal (no away period or special mode set)';
  const relevant = JSON.stringify({ profile: { timezone: ctx.timezone }, memory: ctx.memory }, null, 1);
  const text = AGENT4_PROMPT_TEMPLATE
    .replace('{{date_time_timezone}}', `${ctx.today} (${ctx.timezone})`)
    .replace('{{current_state_flags}}', state)
    .replace('{{preferences_block}}', pref)
    .replace('{{brain_status}}', brainStatus)
    .replace('{{assembled_context}}', relevant)
    .replace('{{tool_list_with_permission_levels}}', toolListText(tools));
  return orchestratorFraming ? `${text}\n\n# Task framing from the Orchestrator\n${orchestratorFraming}` : text;
}
