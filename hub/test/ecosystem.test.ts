import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { makeOrchestrator } from '../src/app.ts';
import { AGENTS } from '../src/agents/registry.ts';
import { HANDSHAKES, handshake, handshakeUsage, messagesFor } from '../src/core/handshake.ts';
import { text, toolUse } from '../src/core/model/index.ts';
import { ScriptedModel } from '../src/core/model/scripted.ts';
import { startServer } from '../src/interfaces/http/server.ts';
import { handleMcp, type McpSession } from '../src/interfaces/mcp/protocol.ts';
import { makeHub } from './helpers.ts';

const SRC = path.join(import.meta.dirname, '..', 'src');
function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith('.ts') ? [path.join(dir, d.name)] : []));
}

test('every handshake is declared once, between real agents, and every one the code performs is declared', () => {
  const ids = HANDSHAKES.map((h) => h.id);
  assert.equal(new Set(ids).size, ids.length, 'no duplicate ids');
  const agents = new Set(AGENTS.map((a) => a.id));
  for (const h of HANDSHAKES) {
    assert.ok(agents.has(h.from), `${h.id}: "${h.from}" is an agent`);
    assert.ok(agents.has(h.to), `${h.id}: "${h.to}" is an agent`);
    assert.notEqual(AGENTS.find((a) => a.id === h.to)!.status, 'planned', `${h.id} ends at a built agent`);
    assert.ok(h.label && h.detail, `${h.id} says what it does in words`);
    assert.equal(/[<>{}]/.test(h.detail), false);
  }
  // every id the code writes to the message log is in the list (a hand-over that is not written down does not exist)
  const used = new Set<string>();
  for (const f of walk(SRC)) {
    const t = fs.readFileSync(f, 'utf8');
    for (const m of t.matchAll(/recordHandshake\([^,]+,\s*[^,]+,\s*'([a-z_.]+)'/g)) used.add(m[1]!);
  }
  for (const u of used) assert.ok(ids.includes(u), `the code performs "${u}" but it is not declared`);
  // and every new hand-over has code that performs it
  for (const id of ['home.tasks', 'tasks.home_done', 'home.away_impact', 'home.records', 'home.supplies', 'home.review', 'admin.tasks', 'tasks.admin_done', 'admin.passport', 'admin.review', 'purchases.home', 'purchases.admin', 'purchases.return', 'purchases.review', 'finance.purchases', 'finance.admin', 'finance.trips', 'finance.tasks', 'tasks.finance_done', 'finance.review']) assert.ok(used.has(id), `${id} is performed somewhere`);
  assert.throws(() => handshake('nonsense'), /Unknown handshake/);
});

test('the map: /api/ecosystem lists every agent, every hand-over with how often it was used, and what is shared', async () => {
  const h = makeHub();
  const codes: string[] = [];
  const server = await startServer(h.app, 0, { pairing: { show: (c) => codes.push(c) } });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const HDR = { 'x-hub-csrf': '1', 'content-type': 'application/json' };
  try {
    h.app.admin.save({ kind: 'passport', title: 'Passport', country: 'US', expiresOn: '2031-01-01' }, 'owner');
    h.app.home.saveItem({ name: 'Dishwasher' }, 'owner');
    h.app.home.presentItem(h.app.home.listItems()[0]!, true); // looking up an appliance's paperwork is a hand-over
    await fetch(base + '/api/pair/start', { method: 'POST', headers: HDR });
    const f = await fetch(base + '/api/pair/finish', { method: 'POST', headers: HDR, body: JSON.stringify({ code: codes.at(-1), deviceName: 'T' }) });
    const cookie = f.headers.get('set-cookie')!.split(';')[0]!;
    h.clock.advanceMs(30_000);
    const eco = (await (await fetch(base + '/api/ecosystem', { headers: { cookie } })).json()) as { agents: { id: string }[]; handshakes: { id: string; uses7d: number; from: string; to: string }[]; shared: { name: string }[] };
    assert.equal(eco.agents.length, 10);
    assert.ok(eco.agents.every((a: { status: string }) => (a as { status: string }).status === 'live'), 'all ten agents are built');
    assert.equal(eco.handshakes.length, HANDSHAKES.length);
    assert.equal(eco.handshakes.find((x) => x.id === 'home.records')!.uses7d, 1);
    assert.equal(eco.handshakes.find((x) => x.id === 'home.tasks')!.uses7d, 0);
    assert.ok(eco.shared.some((s) => /Reminders/.test(s.name)) && eco.shared.some((s) => /vault/.test(s.name)));
    assert.equal(handshakeUsage(h.app.db, h.clock, 7).find((u) => u.id === 'home.records')!.lastSummary?.includes('Dishwasher'), true);
    // each agent's page also shows what other agents have left for it
    h.app.db.prepare('INSERT INTO agent_messages (id, from_agent, to_agents, type, subject, payload, privacy_tags, created_at) VALUES (?,?,?,?,?,?,?,?)').run('m1', 'home', '["admin"]', 'REQUEST', 'Warranty for the dishwasher', '{"itemId":"x"}', '["general"]', h.clock.now().toISOString());
    assert.equal(messagesFor(h.app.db, h.clock, 'admin').length, 1);
    assert.equal(messagesFor(h.app.db, h.clock, 'home').length, 0);
    const detail = (await (await fetch(base + '/api/agents/admin', { headers: { cookie } })).json()) as { inbox: { subject: string }[] };
    assert.equal(detail.inbox[0]!.subject, 'Warranty for the dishwasher');
  } finally { server.close(); h.cleanup(); }
});

test('chat: house questions reach Home and paperwork questions reach Personal Admin, each with only its own tools', async () => {
  const h = makeHub();
  try {
    h.backend.addCalendar('Personal'); await h.app.calendar.discover(); await h.app.calendar.setupHub(); await h.app.tasks.discoverLists();
    const seen: { system: string; tools: string[] }[] = [];
    const model = new ScriptedModel([
      (req) => { seen.push({ system: req.system, tools: req.tools.map((t) => t.name) }); return [toolUse('home_maintenance_save', { title: 'Replace the filter', cadence: { every: 3, unit: 'months' } })]; },
      [text('I proposed the job. It is waiting for your approval.')],
      (req) => { seen.push({ system: req.system, tools: req.tools.map((t) => t.name) }); return [toolUse('admin_record_save', { kind: 'warranty', title: 'Dishwasher warranty', expiresOn: '2028-02-01' })]; },
      [text('I proposed the record. It is waiting for your approval.')],
      [toolUse('travel_trips_list', {})], [text('no')],
    ]);
    const { orchestrator } = makeOrchestrator(h.app, model);
    const r1 = await orchestrator.handle('When is the furnace filter due?');
    assert.equal(r1.agent, 'home');
    assert.equal(r1.result!.pendingConfirmations.length, 1);
    assert.match(seen[0]!.system, /Home Coordinator/);
    assert.ok(seen[0]!.tools.includes('home_tasks_sync') && seen[0]!.tools.includes('knowledge_search'));
    assert.equal(seen[0]!.tools.includes('calendar_create_event'), false);
    assert.equal(seen[0]!.tools.some((t) => t.startsWith('admin_')), false);
    assert.equal(h.app.home.listMaint().length, 0, 'waiting for approval changed nothing');
    const r2 = await orchestrator.handle('When does the warranty on the dishwasher end?');
    assert.equal(r2.agent, 'admin');
    assert.match(seen[1]!.system, /Personal Admin Manager/);
    assert.ok(seen[1]!.tools.includes('documents_list') && seen[1]!.tools.includes('admin_record_renewed'));
    assert.equal(seen[1]!.tools.some((t) => t.startsWith('home_') || t.startsWith('travel_')), false);
    // a forced agent cannot reach another's tools even if the model asks
    const r3 = await orchestrator.handle('what is due', { agent: 'admin' });
    assert.equal(r3.result!.trace[0]!.status, 'not_allowed');
  } finally { h.cleanup(); }
});

test('the Claude-app connection offers both agents\' tools and prompts, and a cloud assistant cannot approve anything', async () => {
  const h = makeHub();
  try {
    const s: McpSession = { id: 's', tainted: false };
    const list = (await handleMcp(h.app, s, { jsonrpc: '2.0', id: 1, method: 'tools/list' } as never)) as { result: { tools: { name: string }[] } };
    const names = list.result.tools.map((t) => t.name);
    for (const n of ['home_overview', 'home_tasks_sync', 'admin_overview', 'admin_record_save', 'admin_tasks_sync']) assert.ok(names.includes(n), n);
    for (const n of ['confirmations_decide', 'admin_reveal', 'admin_number']) assert.equal(names.includes(n), false, n);
    const prompts = (await handleMcp(h.app, s, { jsonrpc: '2.0', id: 2, method: 'prompts/list' } as never)) as { result: { prompts: { name: string }[] } };
    assert.ok(prompts.result.prompts.some((p) => p.name === 'home_coordinator') && prompts.result.prompts.some((p) => p.name === 'personal_admin'));
    for (const name of ['home_coordinator', 'personal_admin']) {
      const p = (await handleMcp(h.app, s, { jsonrpc: '2.0', id: 3, method: 'prompts/get', params: { name } } as never)) as { result: { messages: { content: { text: string } }[] } };
      assert.equal(/\{\{[a-z_]+\}\}/.test(p.result.messages[0]!.content.text), false);
    }
    const call = (await handleMcp(h.app, s, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'admin_record_save', arguments: { kind: 'passport', title: 'Passport', number: 'X1234567Q' } } } as never)) as { result: { content: { text: string }[]; isError: boolean } };
    assert.equal(call.result.isError, true);
    assert.match(call.result.content[0]!.text, /never taken through chat/);
    assert.equal(h.app.admin.list().length, 0);
  } finally { h.cleanup(); }
});
