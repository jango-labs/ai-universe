import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { AddressInfo } from 'node:net';
import { agentTools } from '../src/agents/schedule/prompt.ts';
import { travelTools } from '../src/agents/travel/prompt.ts';
import { TRAVEL_SCHEMAS } from '../src/agents/travel/schemas.ts';
import { ownerOf } from '../src/agents/scope.ts';
import { healthTools } from '../src/agents/health/prompt.ts';
import { HEALTH_SCHEMAS } from '../src/agents/health/schemas.ts';
import { photographyTools } from '../src/agents/photography/prompt.ts';
import { mealsTools } from '../src/agents/meals/prompt.ts';
import { MEALS_SCHEMAS } from '../src/agents/meals/schemas.ts';
import { knowledgeTools } from '../src/agents/knowledge/prompt.ts';
import { KNOWLEDGE_SCHEMAS } from '../src/agents/knowledge/schemas.ts';
import { PHOTOGRAPHY_SCHEMAS } from '../src/agents/photography/schemas.ts';
import { homeTools } from '../src/agents/home/prompt.ts';
import { HOME_SCHEMAS } from '../src/agents/home/schemas.ts';
import { adminTools } from '../src/agents/admin/prompt.ts';
import { ADMIN_SCHEMAS } from '../src/agents/admin/schemas.ts';
import { purchasesTools } from '../src/agents/purchases/prompt.ts';
import { PURCHASES_SCHEMAS } from '../src/agents/purchases/schemas.ts';
import { financeTools } from '../src/agents/finance/prompt.ts';
import { FINANCE_SCHEMAS } from '../src/agents/finance/schemas.ts';
import { ClaudeCodeModel, findClaudeBinary, parseModelOutput, renderTranscript } from '../src/core/model/claude-code.ts';
import { ModelUnavailableError } from '../src/core/model/index.ts';
import { TOOL_SCHEMAS } from '../src/core/permissions/schemas.ts';
import { MCP_TOKEN_SECRET, runBridge } from '../src/interfaces/mcp/bridge.ts';
import { handleMcp, type McpSession } from '../src/interfaces/mcp/protocol.ts';
import { createDevice, startServer } from '../src/interfaces/http/server.ts';
import { makeHub, USER } from './helpers.ts';

const rpc = (id: number | undefined, method: string, params: Record<string, unknown> = {}) => ({ jsonrpc: '2.0' as const, ...(id !== undefined ? { id } : {}), method, params });
const textOf = (r: unknown): string => ((r as { result: { content: { text: string }[] } }).result.content[0]!.text);

test('MCP: initialize hands the assistant its role and live context; tools/list matches the permitted tools exactly', async () => {
  const h = makeHub();
  try {
    const s: McpSession = { id: 's', tainted: false };
    const init = (await handleMcp(h.app, s, rpc(1, 'initialize', { protocolVersion: '2025-03-26' }))) as { result: { protocolVersion: string; instructions: string; serverInfo: { name: string } } };
    assert.equal(init.result.protocolVersion, '2025-03-26');
    assert.match(init.result.instructions, /Schedule & Productivity Manager/);
    assert.match(init.result.instructions, /Approvals happen outside this chat; you cannot approve anything/);
    assert.equal(/\{\{[a-z_]+\}\}/.test(init.result.instructions), false);
    const odd = (await handleMcp(h.app, s, rpc(2, 'initialize', { protocolVersion: '1999-01-01' }))) as { result: { protocolVersion: string } };
    assert.equal(odd.result.protocolVersion, '2025-06-18');
    assert.equal(await handleMcp(h.app, s, rpc(undefined, 'notifications/initialized')), null);
    const list = (await handleMcp(h.app, s, rpc(3, 'tools/list'))) as { result: { tools: { name: string; inputSchema: unknown; annotations: { destructiveHint: boolean } }[] } };
    const names = list.result.tools.map((t) => t.name).sort();
    const own = [...travelTools(h.app.registry.list()).filter((t) => ownerOf(t.name) === 'travel'), ...healthTools(h.app.registry.list()).filter((t) => ownerOf(t.name) === 'health'), ...photographyTools(h.app.registry.list()).filter((t) => ownerOf(t.name) === 'photography'), ...knowledgeTools(h.app.registry.list()).filter((t) => ownerOf(t.name) === 'knowledge'), ...mealsTools(h.app.registry.list()).filter((t) => ownerOf(t.name) === 'meals'), ...homeTools(h.app.registry.list()).filter((t) => ownerOf(t.name) === 'home'), ...adminTools(h.app.registry.list()).filter((t) => ownerOf(t.name) === 'admin'), ...purchasesTools(h.app.registry.list()).filter((t) => ownerOf(t.name) === 'purchases'), ...financeTools(h.app.registry.list()).filter((t) => ownerOf(t.name) === 'finance')].map((t) => t.name);
    assert.deepEqual(names, [...agentTools(h.app.registry.list()).map((t) => t.name), ...own].sort());
    assert.deepEqual(names, [...Object.keys(TOOL_SCHEMAS), ...Object.keys(TRAVEL_SCHEMAS), ...Object.keys(HEALTH_SCHEMAS), ...Object.keys(PHOTOGRAPHY_SCHEMAS), ...Object.keys(KNOWLEDGE_SCHEMAS), ...Object.keys(MEALS_SCHEMAS), ...Object.keys(HOME_SCHEMAS), ...Object.keys(ADMIN_SCHEMAS), ...Object.keys(PURCHASES_SCHEMAS), ...Object.keys(FINANCE_SCHEMAS)].sort());
    for (const bad of ['confirmations_decide', 'email_send', 'demo_read', 'approve']) assert.equal(names.includes(bad), false);
    assert.equal(list.result.tools.find((t) => t.name === 'calendar_delete_event')!.annotations.destructiveHint, true);
    assert.deepEqual(((await handleMcp(h.app, s, rpc(4, 'ping'))) as { result: unknown }).result, {});
    const p = (await handleMcp(h.app, s, rpc(5, 'prompts/get', { name: 'schedule_manager' }))) as { result: { messages: unknown[] } };
    assert.equal(p.result.messages.length, 1);
    assert.equal(((await handleMcp(h.app, s, rpc(6, 'nope'))) as { error: { code: number } }).error.code, -32601);
  } finally { h.cleanup(); }
});

test('MCP: tool calls go through the Gateway; pending changes say NOT DONE; the assistant cannot approve or call hidden tools', async () => {
  const h = makeHub();
  try {
    const s: McpSession = { id: 's', tainted: false };
    h.backend.addCalendar('Personal');
    await h.app.calendar.discover();
    await h.app.calendar.setupHub();
    const ok = await handleMcp(h.app, s, rpc(1, 'tools/call', { name: 'hub_status', arguments: {} }));
    assert.equal(JSON.parse(textOf(ok)).status, 'ok');
    const p = await handleMcp(h.app, s, rpc(2, 'tools/call', { name: 'calendar_create_event', arguments: { title: 'X', start: '2026-10-08T19:00', end: '2026-10-08T20:00' } }));
    assert.equal(JSON.parse(textOf(p)).status, 'pending_confirmation');
    assert.match(textOf(p), /NOT DONE YET/);
    assert.equal((p as { result: { isError: boolean } }).result.isError, false);
    assert.equal(h.backend.events.length, 0);
    for (const name of ['confirmations_decide', 'demo_read', 'permissions_decide']) {
      const r = (await handleMcp(h.app, s, rpc(3, 'tools/call', { name, arguments: {} }))) as { result: { isError: boolean } };
      assert.equal(r.result.isError, true, name);
    }
    const bad = (await handleMcp(h.app, s, rpc(4, 'tools/call', { name: 'calendar_create_event', arguments: { title: 'X', start: 'tomorrow', end: 'later' } }))) as { result: { isError: boolean } };
    assert.equal(bad.result.isError, true);
    assert.equal(h.app.db.prepare("SELECT COUNT(*) AS n FROM pending_confirmations WHERE status='approved'").get()!.n, 0);
  } finally { h.cleanup(); }
});

test('MCP over HTTP: needs a device token; sessions are tracked; a session that read untrusted content loses standing permissions', async () => {
  const h = makeHub();
  const server = await startServer(h.app, 0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  try {
    h.app.registry.register<Record<string, never>>({ name: 'email_peek', description: 'test', permClass: 'READ', untrustedOutput: true, handler: () => ({ result: { snippet: 'hello' } }) });
    const dev = createDevice(h.app, 'claude-mcp', false);
    const post = (body: unknown, extra: Record<string, string> = {}, token = dev.token) =>
      fetch(base, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...extra }, body: JSON.stringify(body) });
    assert.equal((await fetch(base, { method: 'POST', body: '{}' })).status, 401);
    const init = await post(rpc(1, 'initialize', { protocolVersion: '2025-06-18' }));
    assert.equal(init.status, 200);
    const sid = init.headers.get('mcp-session-id')!;
    assert.ok(sid);
    assert.equal((await post(rpc(undefined, 'notifications/initialized'), { 'mcp-session-id': sid })).status, 202);
    const batch = (await (await post([rpc(2, 'ping'), rpc(3, 'tools/list')], { 'mcp-session-id': sid })).json()) as unknown[];
    assert.equal(batch.length, 2);
    // a standing permission exists, but only for sessions that have not read third-party content
    const g = await h.app.gateway.invoke('permissions_grant', { description: 'tasks', agent: 'schedule', tool: 'tasks_create', scope: [{ field: 'list', op: 'eq', value: 'inbox' }] }, USER);
    await h.app.gateway.decide((g as { confirmationId: string }).confirmationId, 'approve', { channel: 'cli', name: 'o' });
    h.backend.addCalendar('P');
    await h.app.calendar.discover();
    await h.app.calendar.setupHub();
    const call = async (s: string, name: string, args: unknown) => JSON.parse(textOf(await (await post(rpc(9, 'tools/call', { name, arguments: args }), { 'mcp-session-id': s })).json())).status;
    assert.equal(await call(sid, 'tasks_create', { title: 'one' }), 'ok');
    assert.equal(await call(sid, 'email_peek', {}), 'ok');
    assert.equal(await call(sid, 'tasks_create', { title: 'two' }), 'pending_confirmation');
    const sid2 = (await post(rpc(1, 'initialize', {}))).headers.get('mcp-session-id')!;
    assert.equal(await call(sid2, 'tasks_create', { title: 'three' }), 'ok', 'a fresh session is not tainted');
    // this connection cannot approve anything over HTTP either
    const conf = await fetch(base.replace('/mcp', '/confirmations'), { headers: { authorization: `Bearer ${dev.token}` } });
    assert.equal(conf.status, 403);
    assert.equal((await post(rpc(1, 'ping'), {}, dev.token.slice(0, -2) + 'zz')).status, 401);
  } finally { server.close(); h.cleanup(); }
});

test('stdio bridge forwards messages with the Keychain token and explains problems in plain words', async () => {
  const h = makeHub();
  const server = await startServer(h.app, 0);
  const port = (server.address() as AddressInfo).port;
  try {
    const dev = createDevice(h.app, 'claude-mcp', false);
    const run = async (secretsToken: string | null, lines: object[]): Promise<{ id?: number; result?: unknown; error?: { message: string } }[]> => {
      if (secretsToken) h.secrets.set(MCP_TOKEN_SECRET, secretsToken); else h.secrets.delete(MCP_TOKEN_SECRET);
      const input = new PassThrough();
      const output = new PassThrough();
      const chunks: string[] = [];
      output.on('data', (d: Buffer) => chunks.push(d.toString()));
      const done = runBridge(h.app.config, h.secrets, { input, output, port });
      for (const l of lines) input.write(JSON.stringify(l) + '\n');
      input.end();
      await done;
      return chunks.join('').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    };
    const good = await run(dev.token, [rpc(1, 'initialize', {}), rpc(undefined, 'notifications/initialized'), rpc(2, 'tools/list')]);
    assert.equal(good.length, 2, 'notifications get no reply');
    assert.ok(good[0]!.result && good[1]!.result);
    const none = await run(null, [rpc(1, 'ping')]);
    assert.match(none[0]!.error!.message, /hub mcp setup/);
    const rejected = await run(dev.token.slice(0, -2) + 'zz', [rpc(1, 'ping')]);
    assert.match(rejected[0]!.error!.message, /rejected/);
    server.close();
    const down = await run(dev.token, [rpc(1, 'ping')]);
    assert.match(down[0]!.error!.message, /not running/);
    assert.equal(JSON.stringify(down).includes(dev.token), false, 'the token never appears in output');
  } finally { server.close(); h.cleanup(); }
});

// ---------- the Claude Code model adapter (with a fake program) ----------

function fakeClaude(dir: string, body: string): string {
  const f = path.join(dir, 'claude');
  fs.writeFileSync(f, `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  return f;
}
const req = (secret = 'CANARY-PERSONAL-DETAIL') => ({ system: `You are the scheduler. ${secret}`, messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'Put dinner at 7' }] }], tools: [{ name: 'tasks_list', description: 'List', input_schema: { type: 'object' } }] });

test('Claude Code adapter: tools switched off, personal context sent on stdin only, replies parsed', async () => {
  const h = makeHub();
  try {
    const argsFile = path.join(h.dir, 'args.txt');
    const stdinFile = path.join(h.dir, 'stdin.txt');
    const bin = fakeClaude(h.dir, `printf '%s\\n' "$@" > '${argsFile}'\ncat > '${stdinFile}'\necho '{"type":"result","is_error":false,"result":"{\\"tool_calls\\":[{\\"name\\":\\"tasks_list\\",\\"input\\":{}}]}"}'`);
    const m = new ClaudeCodeModel({ bin });
    const r = await m.complete(req());
    assert.equal(r.stop, 'tool_use');
    assert.deepEqual(r.content.map((b) => b.type === 'tool_use' && b.name), ['tasks_list']);
    const args = fs.readFileSync(argsFile, 'utf8').split('\n');
    assert.ok(args.includes('-p') && args.includes('--no-session-persistence') && args.includes('--strict-mcp-config'));
    const t = args.indexOf('--tools');
    assert.ok(t >= 0 && args[t + 1] === '', 'every built-in tool is switched off');
    assert.equal(args.join(' ').includes('CANARY-PERSONAL-DETAIL'), false, 'personal context never on the command line');
    const stdin = fs.readFileSync(stdinFile, 'utf8');
    assert.match(stdin, /CANARY-PERSONAL-DETAIL/);
    assert.match(stdin, /Put dinner at 7/);
    assert.match(stdin, /"name":"tasks_list"/);
    // final text
    const b2 = fakeClaude(h.dir, `cat >/dev/null\necho '{"type":"result","is_error":false,"result":"{\\"final\\":\\"All good.\\"}"}'`);
    const f = await new ClaudeCodeModel({ bin: b2 }).complete(req());
    assert.deepEqual(f.content, [{ type: 'text', text: 'All good.' }]);
    assert.equal(f.stop, 'end_turn');
  } finally { h.cleanup(); }
});

test('Claude Code adapter: every failure becomes a plain "model unavailable", never a crash or a guess', async () => {
  const h = makeHub();
  try {
    await assert.rejects(new ClaudeCodeModel({ bin: null }).complete(req()), ModelUnavailableError);
    await assert.rejects(new ClaudeCodeModel({ bin: fakeClaude(h.dir, 'cat >/dev/null; echo oops >&2; exit 3') }).complete(req()), /error \(code 3\)/);
    await assert.rejects(new ClaudeCodeModel({ bin: fakeClaude(h.dir, 'cat >/dev/null; echo "not json"') }).complete(req()), /unreadable/);
    await assert.rejects(new ClaudeCodeModel({ bin: fakeClaude(h.dir, 'cat >/dev/null; echo \'{"is_error":true,"result":"rate limit"}\'') }).complete(req()), ModelUnavailableError);
    await assert.rejects(new ClaudeCodeModel({ bin: fakeClaude(h.dir, 'sleep 5'), timeoutMs: 200 }).complete(req()), /too long/);
    // the exact situation found on this Mac: signed out
    await assert.rejects(new ClaudeCodeModel({ bin: fakeClaude(h.dir, 'cat >/dev/null; echo \'{"is_error":true,"result":"Not logged in · Please run /login"}\'; exit 1') }).complete(req()), /not signed in.*hub model login/);
    await assert.rejects(new ClaudeCodeModel({ bin: fakeClaude(h.dir, 'cat >/dev/null; echo \'{"is_error":true,"result":"Claude usage limit reached"}\'; exit 1') }).complete(req()), /usage limit/);
  } finally { h.cleanup(); }
});

test('model output parsing is forgiving about wrapping text but strict about shape', () => {
  assert.deepEqual(parseModelOutput('Sure! {"final":"Hi"}'), [{ type: 'text', text: 'Hi' }]);
  assert.equal(parseModelOutput('{"tool_calls":[{"name":"a","input":{"x":1}},{"name":"b"}]}').length, 2);
  assert.deepEqual(parseModelOutput('plain words, no json'), [{ type: 'text', text: 'plain words, no json' }]);
  assert.throws(() => parseModelOutput('{"tool_calls":[{"input":{}}]}'), ModelUnavailableError);
  const t = renderTranscript(req('S'));
  assert.match(t, /\{"final":/);
  assert.match(t, /NO tools of your own/);
});

test('the real Claude Code program is found on this Mac (informational)', () => {
  const b = findClaudeBinary();
  assert.ok(b === null || fs.existsSync(b));
});
