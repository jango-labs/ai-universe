import type { AssembledContext } from '../../core/context/assemble.ts';
import type { ToolDef } from '../../core/permissions/registry.ts';
import { toolListText } from '../schedule/prompt.ts';
import { toolsFor } from '../scope.ts';
import { AGENT9_PROMPT_TEMPLATE } from './prompt-template.ts';

export const PURCHASES_AGENT_NAME = 'purchases';

export function purchasesTools(all: ToolDef[]): ToolDef[] {
  return toolsFor('purchases', all);
}

/** Fill the design's prompt with live context. Nothing else is added or removed. */
export function buildAgent9Prompt(ctx: AssembledContext, tools: ToolDef[], purchasesSummary: string, orchestratorFraming = ''): string {
  const pref = JSON.stringify(Object.fromEntries(Object.entries(ctx.preferences).filter(([k]) => k.startsWith('purchases.'))), null, 1);
  const state = Object.keys(ctx.state).length ? JSON.stringify(ctx.state) : 'normal (no away period or special mode set)';
  const relevant = JSON.stringify({ profile: { timezone: ctx.timezone }, memory: ctx.memory }, null, 1);
  const text = AGENT9_PROMPT_TEMPLATE
    .replace('{{date_time_timezone}}', `${ctx.today} (${ctx.timezone})`)
    .replace('{{current_state_flags}}', state)
    .replace('{{preferences_block}}', pref)
    .replace('{{purchases_summary}}', purchasesSummary)
    .replace('{{assembled_context}}', relevant)
    .replace('{{tool_list_with_permission_levels}}', toolListText(tools));
  return orchestratorFraming ? `${text}\n\n# Task framing from the Orchestrator\n${orchestratorFraming}` : text;
}
