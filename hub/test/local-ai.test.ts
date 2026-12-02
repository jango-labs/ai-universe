import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { makeOrchestrator } from '../src/app.ts';
import { chooseEngine, forgetLocalStatus, pickLocalModel } from '../src/core/model/engine.ts';
import { ModelUnavailableError, text, toolUse } from '../src/core/model/index.ts';
import { OllamaModel, assertLoopback, ollamaStatus } from '../src/core/model/ollama.ts';
import { ScriptedModel } from '../src/core/model/scripted.ts';
import { makeHub } from './helpers.ts';

/** A pretend Ollama. Answers from a queue and remembers what it was asked. */
async function fakeOllama(models: { name: string; caps: string[] }[] = [{ name: 'gemma4:e4b', caps: ['completion', 'tools'] }, { name: 'nomic-embed-text:latest', caps: ['embedding'] }]) {
  const requests: { path: string; body: any }[] = [];
  const chat: (() => { status?: number; body: unknown })[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      requests.push({ path: req.url!, body });
      const send = (code: number, o: unknown): void => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/api/version') return send(200, { version: '0.35.1' });
      if (req.url === '/api/tags') return send(200, { models: models.map((m) => ({ name: m.name, size: 6.6e9, details: { parameter_size: '7.5B', family: 'x' } })) });
      if (req.url === '/api/ps') return send(200, { models: [] });
      if (req.url === '/api/show') return send(200, { capabilities: models.find((m) => m.name === body.model)?.caps ?? [] });
      if (req.url === '/api/chat') { const next = chat.shift(); return next ? send(next().status ?? 200, next().body) : send(200, { message: { role: 'assistant', content: 'no script' } }); }
      send(404, {});
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, requests, chat, close: () => server.close(), chats: () => requests.filter((r) => r.path === '/api/chat') };
}

test('the local AI address must be this Mac: anything else is refused', () => {
  assert.doesNotThrow(() => assertLoopback('http://127.0.0.1:11434'));
  assert.doesNotThrow(() => assertLoopback('http://localhost:11434'));
  for (const u of ['http://192.168.1.20:11434', 'https://api.example.com', 'http://100.64.0.99:11434', 'http://evil.localhost.example.com']) assert.throws(() => assertLoopback(u), /on this Mac/, u);
  assert.throws(() => new OllamaModel({ model: 'x', url: 'http://example.com:11434' }), /on this Mac/);
});

test('Ollama: what is installed, chat models only, and an unreachable one is reported without crashing', async () => {
  const o = await fakeOllama();
  try {
    const st = await ollamaStatus(o.url);
    assert.equal(st.reachable, true);
    assert.equal(st.version, '0.35.1');
    assert.deepEqual(st.models.map((m) => m.name), ['gemma4:e4b'], 'the embedding-only model is left out');
    assert.equal(st.models[0]!.sizeGB, 6.6);
  } finally { o.close(); }
  assert.deepEqual((await ollamaStatus('http://127.0.0.1:1')).reachable, false);
  assert.deepEqual((await ollamaStatus('http://example.com')).reachable, false, 'never asks a non-local address');
});

test('Ollama model: messages, tool calls and results are translated both ways; thinking text and odd arguments are cleaned', async () => {
  const o = await fakeOllama();
  try {
    const m = new OllamaModel({ model: 'gemma4:e4b', url: o.url, numCtx: 8192 });
    assert.equal(m.local, true);
    o.chat.push(() => ({ body: { message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'health_sleep', arguments: '{"days": 7}' } }] } } }));
    const r1 = await m.complete({ system: 'SYS', messages: [{ role: 'user', content: [text('How did I sleep?')] }], tools: [{ name: 'health_sleep', description: 'Nights of sleep', input_schema: { type: 'object', properties: { days: { type: 'integer' } } } }] });
    assert.equal(r1.stop, 'tool_use');
    assert.deepEqual([r1.content[0]!.type, (r1.content[0] as { name: string }).name, (r1.content[0] as { input: unknown }).input], ['tool_use', 'health_sleep', { days: 7 }], 'string arguments are parsed');
    const sent = o.chats()[0]!.body;
    assert.equal(sent.model, 'gemma4:e4b');
    assert.equal(sent.think, false);
    assert.equal(sent.stream, false);
    assert.equal(sent.options.num_ctx, 8192);
    assert.equal(sent.tools[0].function.name, 'health_sleep');
    assert.deepEqual(sent.messages.map((x: { role: string }) => x.role), ['system', 'user']);
    // the follow-up turn: the assistant's call and the tool's result are both in the conversation
    const call = r1.content[0] as { id: string; name: string; input: unknown };
    o.chat.push(() => ({ body: { message: { role: 'assistant', content: '<think>hmm</think>You slept 7 hours.' } } }));
    const r2 = await m.complete({ system: 'SYS', messages: [{ role: 'user', content: [text('How did I sleep?')] }, { role: 'assistant', content: [r1.content[0]!] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: '{"nights":7}' }] }], tools: [] });
    assert.deepEqual(r2.content, [{ type: 'text', text: 'You slept 7 hours.' }]);
    assert.equal(r2.stop, 'end_turn');
    const msgs = o.chats()[1]!.body.messages;
    assert.deepEqual(msgs.map((x: { role: string }) => x.role), ['system', 'user', 'assistant', 'tool']);
    assert.equal(msgs[2].tool_calls[0].function.name, 'health_sleep');
    assert.deepEqual(msgs[3], { role: 'tool', tool_name: 'health_sleep', content: '{"nights":7}' });
    assert.equal(o.chats()[1]!.body.tools, undefined, 'no tools key when none are offered');
    // an empty answer is turned into plain words, not an empty reply
    o.chat.push(() => ({ body: { message: { role: 'assistant', content: '' } } }));
    assert.match(((await m.complete({ system: 'S', messages: [{ role: 'user', content: [text('hi')] }], tools: [] })).content[0] as { text: string }).text, /did not produce an answer/);
  } finally { o.close(); }
});

test('Ollama model: plain-words errors for a missing model, a server error and a server that is not running', async () => {
  const o = await fakeOllama();
  try {
    const m = new OllamaModel({ model: 'nope:1b', url: o.url });
    o.chat.push(() => ({ status: 404, body: { error: 'model not found' } }));
    await assert.rejects(() => m.complete({ system: 's', messages: [{ role: 'user', content: [text('x')] }], tools: [] }), (e: Error) => e instanceof ModelUnavailableError && /"nope:1b" is not installed.*Settings > AI engine/.test(e.message));
    o.chat.push(() => ({ status: 500, body: { error: 'boom' } }));
    await assert.rejects(() => m.complete({ system: 's', messages: [{ role: 'user', content: [text('x')] }], tools: [] }), /returned an error \(500\)/);
  } finally { o.close(); }
  await assert.rejects(() => new OllamaModel({ model: 'x', url: 'http://127.0.0.1:1' }).complete({ system: 's', messages: [{ role: 'user', content: [text('x')] }], tools: [] }), /not running on this Mac/);
});

test('choosing the engine: automatic prefers the local AI, can be forced either way, and says plainly when it cannot', async () => {
  const o = await fakeOllama([{ name: 'qwen3.5:9b', caps: ['tools'] }, { name: 'gemma4:e4b', caps: ['tools'] }]);
  process.env.HUB_OLLAMA_URL = o.url;
  const h = makeHub();
  try {
    forgetLocalStatus();
    const cloud = new ScriptedModel([]);
    const auto = await chooseEngine(h.app, 'auto', () => cloud);
    assert.ok(!('error' in auto) && auto.kind === 'local');
    assert.match((auto as { label: string }).label, /On this Mac \(gemma4:e4b\)/, 'the preferred model wins');
    const forcedCloud = await chooseEngine(h.app, 'cloud', () => cloud);
    assert.ok(!('error' in forcedCloud) && forcedCloud.kind === 'cloud' && forcedCloud.model === cloud);
    h.app.context.setActive({ namespace: 'ai', key: 'local_model', value: 'qwen3.5:9b', decidedBy: 'owner' });
    forgetLocalStatus();
    assert.match(((await chooseEngine(h.app, 'local', () => cloud)) as { label: string }).label, /qwen3\.5:9b/);
    assert.equal(pickLocalModel(h.app, { reachable: true, version: '', running: [], models: [{ name: 'other:1b', sizeGB: 1, params: null, family: null }] }), 'other:1b', 'a configured model that is gone falls back');
    h.app.context.setActive({ namespace: 'ai', key: 'engine', value: 'cloud', decidedBy: 'owner' });
    assert.equal(((await chooseEngine(h.app, 'auto', () => cloud)) as { kind: string }).kind, 'cloud', 'the owner\'s setting is respected');
    h.app.context.setActive({ namespace: 'ai', key: 'engine', value: 'auto', decidedBy: 'owner' });
    o.close();
    forgetLocalStatus();
    assert.equal(((await chooseEngine(h.app, 'auto', () => cloud)) as { kind: string }).kind, 'cloud', 'automatic falls back to Claude when the local AI is down');
    const forced = (await chooseEngine(h.app, 'local', () => cloud)) as { error: string };
    assert.match(forced.error, /not running on this Mac/);
    assert.throws(() => h.app.context.setActive({ namespace: 'ai', key: 'engine', value: 'maybe', decidedBy: 'owner' }), /one of/);
  } finally { delete process.env.HUB_OLLAMA_URL; forgetLocalStatus(); h.cleanup(); }
});

test('health questions: a local model answers with no permission needed; a cloud model stays blocked; the agent still only reads', async () => {
  const o = await fakeOllama();
  const h = makeHub();
  try {
    h.app.context.setActive({ namespace: 'profile', key: 'home_timezone', value: 'America/New_York', decidedBy: 'owner' });
    h.app.health.importer.importJson(JSON.stringify({ format: 'hub-health', sleep: [{ start: '2026-10-01T23:00:00-04:00', end: '2026-10-02T06:30:00-04:00', stage: 'asleep' }] }), 's.json');
    assert.equal(h.app.context.value('health', 'assistant_access'), false);
    const local = new OllamaModel({ model: 'gemma4:e4b', url: o.url });
    o.chat.push(() => ({ body: { message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'health_sleep', arguments: { days: 7 } } }] } } }));
    o.chat.push(() => ({ body: { message: { role: 'assistant', content: 'You slept about 7 hours 30 minutes on the night ending Oct 2.' } } }));
    const r = await makeOrchestrator(h.app, local).orchestrator.handle('How have I been sleeping?');
    assert.equal(r.agent, 'health');
    assert.equal(r.blocked, undefined);
    assert.equal(r.result!.trace[0]!.status, 'ok', JSON.stringify(r.result!.trace));
    assert.match(r.result!.final, /7 hours 30 minutes/);
    const first = o.chats()[0]!.body;
    assert.ok(first.tools.some((t: { function: { name: string } }) => t.function.name === 'health_sleep'));
    assert.equal(first.tools.some((t: { function: { name: string } }) => /^(calendar_|tasks_|email_|travel_|routines_)/.test(t.function.name)), false);
    assert.match(first.messages[0].content, /small model running on the owner's Mac/);
    // the tool result (the data) went to the local model only
    assert.match(JSON.stringify(o.chats()[1]!.body.messages), /asleepMin/);
    // the same question to a cloud model is stopped before anything is sent
    const cloud = new ScriptedModel([[text('should not be asked')]]);
    const blocked = await makeOrchestrator(h.app, cloud).orchestrator.handle('How have I been sleeping?');
    assert.match(blocked.blocked ?? '', /switched off for the cloud AI/);
    assert.equal(cloud.requests.length, 0);
    // and a direct call that claims to be cloud is refused by the tool itself
    const direct = await h.app.gateway.invoke('health_sleep', {}, { agent: 'health', origin: 'user', engine: 'cloud' });
    assert.equal(direct.status, 'error');
    assert.equal((await h.app.gateway.invoke('health_sleep', {}, { agent: 'health', origin: 'user' })).status, 'error', 'an unknown caller counts as cloud');
    assert.equal((await h.app.gateway.invoke('health_sleep', {}, { agent: 'health', origin: 'user', engine: 'local' })).status, 'ok');
  } finally { o.close(); h.cleanup(); }
});

test('a small local model is offered a short tool list that fits the question; the cloud model keeps the full list', async () => {
  const o = await fakeOllama();
  const h = makeHub();
  try {
    const local = new OllamaModel({ model: 'gemma4:e4b', url: o.url });
    const names = async (q: string): Promise<string[]> => { o.chat.push(() => ({ body: { message: { role: 'assistant', content: 'ok' } } })); await makeOrchestrator(h.app, local).orchestrator.handle(q); return o.chats().at(-1)!.body.tools.map((t: { function: { name: string } }) => t.function.name); };
    const sched = await names('Put dinner with Maya on Thursday at 7');
    assert.ok(sched.includes('calendar_create_event'));
    assert.ok(sched.length < 20, `${sched.length} tools`);
    assert.equal(sched.some((n) => n.startsWith('routines_') || n.startsWith('email_')), false);
    const unknown = await names('hmm what');
    assert.ok(unknown.length > 0 && unknown.every((n) => h.app.registry.get(n)!.permClass === 'READ'), 'an unclear question gets read-only tools');
    const plan = await names('Plan my week');
    assert.ok(plan.includes('plan_weekly') && plan.includes('calendar_find_slots'));
    const cloud = new ScriptedModel([[text('ok')]]);
    await makeOrchestrator(h.app, cloud).orchestrator.handle('Put dinner with Maya on Thursday at 7');
    assert.ok(cloud.requests[0]!.tools.length > 40, 'the cloud model is offered everything, as before');
  } finally { o.close(); h.cleanup(); }
});

void toolUse;
