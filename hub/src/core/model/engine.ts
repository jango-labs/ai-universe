import type { App } from '../../app.ts';
import { ClaudeCodeModel } from './claude-code.ts';
import type { ChatModel } from './index.ts';
import { OLLAMA_URL, OllamaModel, ollamaStatus, type OllamaStatus } from './ollama.ts';

export type EnginePref = 'auto' | 'local' | 'cloud';
export interface Engine {
  kind: 'local' | 'cloud';
  model: ChatModel;
  /** Plain-words label for the page. */
  label: string;
  /** Why this one was chosen. */
  why: string;
}

const PREFERRED = ['gemma4:e4b', 'qwen3.5:9b'];
/** Where Ollama listens. Only this Mac's own address is ever accepted (HUB_OLLAMA_URL exists for tests). */
const ollamaUrl = (): string => process.env.HUB_OLLAMA_URL ?? OLLAMA_URL;
let cache: { at: number; status: OllamaStatus } | null = null;

export async function localStatus(force = false, fetchImpl: typeof fetch = fetch): Promise<OllamaStatus> {
  if (!force && cache && Date.now() - cache.at < 15_000) return cache.status;
  const status = await ollamaStatus(ollamaUrl(), fetchImpl);
  cache = { at: Date.now(), status };
  return status;
}
export const forgetLocalStatus = (): void => { cache = null; };

export const enginePref = (app: App): EnginePref => (app.context.value<EnginePref>('ai', 'engine') ?? 'auto');

/** The installed local model to use: the one chosen in Settings, else the first preferred one, else any that can use tools. */
export function pickLocalModel(app: App, st: OllamaStatus): string | null {
  const chosen = app.context.value<string>('ai', 'local_model');
  const names = st.models.map((m) => m.name);
  if (chosen && names.includes(chosen)) return chosen;
  for (const p of PREFERRED) if (names.includes(p)) return p;
  return names[0] ?? null;
}

/**
 * Which thinking engine answers this question. "auto" prefers the local one when it is running (nothing leaves the Mac),
 * and falls back to Claude otherwise. A request can also force one.
 */
export async function chooseEngine(app: App, want: EnginePref = 'auto', cloud: () => ChatModel = () => app.briefModel ?? new ClaudeCodeModel()): Promise<Engine | { error: string }> {
  const pref = want === 'auto' ? enginePref(app) : want;
  if (pref !== 'cloud') {
    const st = await localStatus();
    const name = st.reachable ? pickLocalModel(app, st) : null;
    if (name) return { kind: 'local', model: new OllamaModel({ model: name, url: ollamaUrl() }), label: `On this Mac (${name})`, why: pref === 'local' ? 'you chose the local AI' : 'the local AI is running, so nothing leaves this Mac' };
    if (pref === 'local') return { error: st.reachable ? 'No installed local model can use tools. Pick or install one in Settings > AI engine.' : 'The local AI (Ollama) is not running on this Mac. Open the Ollama app, then try again.' };
  }
  return { kind: 'cloud', model: cloud(), label: 'Claude (cloud)', why: pref === 'cloud' ? 'you chose Claude' : 'the local AI is not available' };
}
