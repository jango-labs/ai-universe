import type { Block, ChatModel, ModelRequest, ModelResponse, Msg } from './index.ts';
import { ModelUnavailableError } from './index.ts';

export const OLLAMA_URL = 'http://127.0.0.1:11434';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** The local AI must really be local: anything but this Mac's own address is refused, so health data can never be sent elsewhere by a typo. */
export function assertLoopback(url: string): URL {
  const u = new URL(url);
  if (!LOOPBACK.has(u.hostname)) throw new Error('The local AI address must be on this Mac (127.0.0.1).');
  return u;
}

type Json = Record<string, any>;

export interface OllamaOptions {
  model: string;
  url?: string;
  numCtx?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Remove a model's "thinking" text if it leaked into the answer. */
const stripThinking = (t: string): string => t.replace(/<think>[\s\S]*?<\/think>/g, '').trim();

/**
 * The replaceable thinking engine, running on this Mac through Ollama. Nothing leaves the machine.
 * Like every engine here it holds no data and acts on nothing: the Gateway still decides what runs.
 */
export class OllamaModel implements ChatModel {
  readonly name: string;
  readonly local = true;
  private opts: Required<Omit<OllamaOptions, 'fetchImpl'>> & { fetchImpl: typeof fetch };
  constructor(o: OllamaOptions) {
    assertLoopback(o.url ?? OLLAMA_URL);
    this.name = `ollama:${o.model}`;
    this.opts = { model: o.model, url: (o.url ?? OLLAMA_URL).replace(/\/+$/, ''), numCtx: o.numCtx ?? 16384, timeoutMs: o.timeoutMs ?? 240_000, fetchImpl: o.fetchImpl ?? fetch };
  }

  /** Our messages -> Ollama's. Tool results become "tool" messages tied to the call they answer. */
  static messages(req: ModelRequest): Json[] {
    const out: Json[] = [{ role: 'system', content: req.system }];
    const names = new Map<string, string>();
    for (const m of req.messages as Msg[]) {
      if (m.role === 'assistant') {
        const text = m.content.filter((b): b is Extract<Block, { type: 'text' }> => b.type === 'text').map((b) => b.text).join('\n');
        const calls = m.content.filter((b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use');
        for (const c of calls) names.set(c.id, c.name);
        out.push({ role: 'assistant', content: text, ...(calls.length ? { tool_calls: calls.map((c) => ({ function: { name: c.name, arguments: c.input ?? {} } })) } : {}) });
      } else {
        const text = m.content.filter((b): b is Extract<Block, { type: 'text' }> => b.type === 'text').map((b) => b.text).join('\n');
        for (const b of m.content) if (b.type === 'tool_result') out.push({ role: 'tool', tool_name: names.get(b.tool_use_id) ?? 'tool', content: b.content });
        if (text) out.push({ role: 'user', content: text });
      }
    }
    return out;
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    const body = {
      model: this.opts.model, stream: false, think: false, keep_alive: '15m',
      options: { num_ctx: this.opts.numCtx, temperature: 0.2 },
      messages: OllamaModel.messages(req),
      ...(req.tools.length ? { tools: req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description.slice(0, 900), parameters: t.input_schema } })) } : {}),
    };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.opts.timeoutMs);
    let res: Response;
    try {
      res = await this.opts.fetchImpl(`${this.opts.url}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
    } catch (e) {
      throw new ModelUnavailableError((e as Error).name === 'AbortError' ? 'The local AI took too long to answer (over 4 minutes).' : 'The local AI (Ollama) is not running on this Mac. Open the Ollama app, then try again.');
    } finally { clearTimeout(timer); }
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      if (res.status === 404) throw new ModelUnavailableError(`The local model "${this.opts.model}" is not installed. Pick another in Settings > AI engine.`);
      throw new ModelUnavailableError(`The local AI returned an error (${res.status}). ${detail}`.trim());
    }
    const data = (await res.json()) as { message?: { content?: string; tool_calls?: { function?: { name?: string; arguments?: unknown } }[] } };
    const msg = data.message ?? {};
    const blocks: Block[] = [];
    const text = stripThinking(typeof msg.content === 'string' ? msg.content : '');
    const calls = (msg.tool_calls ?? []).filter((c) => typeof c.function?.name === 'string');
    if (text && !calls.length) blocks.push({ type: 'text', text });
    for (const c of calls) {
      let input: unknown = c.function!.arguments ?? {};
      if (typeof input === 'string') { try { input = JSON.parse(input); } catch { input = {}; } }
      blocks.push({ type: 'tool_use', id: `ol_${Math.random().toString(36).slice(2, 10)}`, name: c.function!.name!, input });
    }
    if (!blocks.length) blocks.push({ type: 'text', text: text || 'The local AI did not produce an answer. Try asking again, or in other words.' });
    return { content: blocks, stop: calls.length ? 'tool_use' : 'end_turn' };
  }
}

export interface OllamaStatus {
  reachable: boolean;
  version: string | null;
  /** Chat models that can use tools (embedding-only models are left out). */
  models: { name: string; sizeGB: number; params: string | null; family: string | null }[];
  running: string[];
}

/** What Ollama has installed. Quick, cached by the caller; never throws. */
export async function ollamaStatus(url = OLLAMA_URL, fetchImpl: typeof fetch = fetch, timeoutMs = 2500): Promise<OllamaStatus> {
  const empty: OllamaStatus = { reachable: false, version: null, models: [], running: [] };
  try {
    assertLoopback(url);
    const get = async (p: string, init?: RequestInit): Promise<Json> => {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), timeoutMs);
      try { const r = await fetchImpl(`${url.replace(/\/+$/, '')}${p}`, { ...init, signal: ctl.signal }); if (!r.ok) throw new Error(String(r.status)); return (await r.json()) as Json; } finally { clearTimeout(t); }
    };
    const [ver, tags, ps] = await Promise.all([get('/api/version').catch(() => ({})), get('/api/tags'), get('/api/ps').catch(() => ({ models: [] }))]);
    const models: OllamaStatus['models'] = [];
    for (const m of (tags.models ?? []) as Json[]) {
      const info = await get('/api/show', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: m.name }) }).catch(() => ({}));
      const caps = (info.capabilities ?? []) as string[];
      if (!caps.includes('tools')) continue;
      models.push({ name: String(m.name), sizeGB: Math.round((Number(m.size) / 1e9) * 10) / 10, params: m.details?.parameter_size ?? null, family: m.details?.family ?? null });
    }
    return { reachable: true, version: typeof ver.version === 'string' ? ver.version : null, models, running: ((ps.models ?? []) as Json[]).map((x) => String(x.name)) };
  } catch { return empty; }
}
