import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Block, ChatModel, ModelRequest, ModelResponse, Msg } from './index.ts';
import { ModelUnavailableError } from './index.ts';

/** Find the Claude Code program: HUB_CLAUDE_BIN, the PATH, or the copy bundled with the Claude desktop app. */
export function findClaudeBinary(): string | null {
  if (process.env.HUB_CLAUDE_BIN && fs.existsSync(process.env.HUB_CLAUDE_BIN)) return process.env.HUB_CLAUDE_BIN;
  for (const dir of (process.env.PATH ?? '').split(':')) {
    const p = path.join(dir, 'claude');
    if (dir && fs.existsSync(p)) return p;
  }
  const root = path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude-code');
  if (fs.existsSync(root)) {
    const versions = fs.readdirSync(root).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const v of versions) {
      for (const h of fs.readdirSync(path.join(root, v))) {
        const p = path.join(root, v, h, 'claude.app', 'Contents', 'MacOS', 'claude');
        if (fs.existsSync(p)) return p;
      }
    }
  }
  return null;
}

const PROTOCOL = `You are the reasoning engine for a personal assistant program. You have NO tools of your own. The program runs tools for you.
Reply with ONE JSON object and nothing else, in exactly one of these shapes:
  {"tool_calls":[{"name":"<tool name>","input":{...}}]}      to ask the program to run tools (it will reply with their results)
  {"final":"<your reply to the user>"}                         when you are finished
Use only the tools listed below, with arguments that match their schemas. Never claim an action is done unless a tool result in the transcript says so.`;

export function renderTranscript(req: ModelRequest): string {
  const tools = req.tools.map((t) => JSON.stringify({ name: t.name, description: t.description, input_schema: t.input_schema })).join('\n');
  const turns = req.messages.map((m: Msg) => {
    const parts = m.content.map((b: Block) => {
      if (b.type === 'text') return b.text;
      if (b.type === 'tool_use') return `[you asked for tool ${b.name} with ${JSON.stringify(b.input)}]`;
      return `[tool result${b.is_error ? ' (error)' : ''}: ${b.content}]`;
    });
    return `${m.role === 'user' ? 'USER/PROGRAM' : 'YOU'}:\n${parts.join('\n')}`;
  });
  return `${PROTOCOL}\n\n===== INSTRUCTIONS FOR THE ASSISTANT ROLE =====\n${req.system}\n\n===== TOOLS =====\n${tools}\n\n===== CONVERSATION SO FAR =====\n${turns.join('\n\n')}\n\nYOUR NEXT REPLY (one JSON object):`;
}

export function parseModelOutput(raw: string): Block[] {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return [{ type: 'text', text: raw.trim() }];
  let obj: unknown;
  try {
    obj = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return [{ type: 'text', text: raw.trim() }];
  }
  const o = obj as { final?: unknown; tool_calls?: unknown };
  if (Array.isArray(o.tool_calls) && o.tool_calls.length) {
    const blocks: Block[] = [];
    for (const c of o.tool_calls as { name?: unknown; input?: unknown }[]) {
      if (typeof c?.name !== 'string') throw new ModelUnavailableError('The model asked for a tool without a name.');
      blocks.push({ type: 'tool_use', id: `cc_${Math.random().toString(36).slice(2, 10)}`, name: c.name, input: c.input ?? {} });
    }
    return blocks;
  }
  if (typeof o.final === 'string') return [{ type: 'text', text: o.final }];
  return [{ type: 'text', text: raw.trim() }];
}

/** Turn a failed run into something a person can act on. */
export function explainFailure(code: number | null, stdout: string, stderr: string): string {
  let said = '';
  try {
    const j = JSON.parse(stdout) as { result?: unknown };
    if (typeof j.result === 'string') said = j.result;
  } catch {
    /* not JSON */
  }
  const all = `${said} ${stderr}`;
  if (/not logged in|\/login|please run .*login/i.test(all)) return 'Claude Code is not signed in. In your own Terminal run: hub model login (once), then try again.';
  if (/rate limit|usage limit|overloaded|quota/i.test(all)) return `Your Claude plan has hit a usage limit for now: ${said || 'try again later'}`;
  return `The model program stopped with an error (code ${code}). ${(said || stderr).trim().split('\n')[0] ?? ''}`.trim();
}

/**
 * Runs the Claude Code program headless, signed in with your own Claude subscription, with ALL its own tools switched off.
 * It only thinks; the Hub's Gateway is the only thing that acts. Personal context is sent over stdin, never on the command line.
 */
export class ClaudeCodeModel implements ChatModel {
  readonly name = 'claude-code';
  private bin: string | null;
  private timeoutMs: number;
  private model: string | undefined;
  constructor(opts: { bin?: string | null; timeoutMs?: number; model?: string } = {}) {
    this.bin = opts.bin === undefined ? findClaudeBinary() : opts.bin;
    this.timeoutMs = opts.timeoutMs ?? 180_000;
    this.model = opts.model;
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    if (!this.bin) throw new ModelUnavailableError('The Claude Code program was not found. Set HUB_CLAUDE_BIN or install Claude Code.');
    const args = ['-p', '--output-format', 'json', '--tools', '', '--no-session-persistence', '--strict-mcp-config', '--disable-slash-commands',
      '--system-prompt', 'You are a JSON-only reasoning engine. Follow the protocol in the user message exactly.'];
    if (this.model) args.push('--model', this.model);
    const stdout = await new Promise<string>((resolve, reject) => {
      // Run somewhere neutral so no project files or notes are picked up.
      const child = spawn(this.bin!, args, { cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new ModelUnavailableError('The model took too long to answer.')); }, this.timeoutMs);
      child.stdout.on('data', (d: Buffer) => (out += d.toString()));
      child.stderr.on('data', (d: Buffer) => (err += d.toString()));
      child.on('error', (e) => { clearTimeout(timer); reject(new ModelUnavailableError(`Could not start the model: ${e.message}`)); });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) return resolve(out);
        reject(new ModelUnavailableError(explainFailure(code, out, err)));
      });
      child.stdin.end(renderTranscript(req));
    });
    let reply: string;
    try {
      const j = JSON.parse(stdout) as { result?: unknown; is_error?: boolean };
      if (j.is_error || typeof j.result !== 'string') throw new Error('bad result');
      reply = j.result;
    } catch {
      throw new ModelUnavailableError('The model program returned something unreadable.');
    }
    const content = parseModelOutput(reply);
    return { content, stop: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn' };
  }
}
