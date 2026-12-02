import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { AGENT6_PROMPT_TEMPLATE } from '../src/agents/meals/prompt-template.ts';
import { buildAgent6Prompt, mealsTools } from '../src/agents/meals/prompt.ts';
import { MEALS_SCHEMAS } from '../src/agents/meals/schemas.ts';
import { mayCall } from '../src/agents/scope.ts';
import { AGENTS } from '../src/agents/registry.ts';
import { makeOrchestrator } from '../src/app.ts';
import { assembleContext } from '../src/core/context/assemble.ts';
import { text, toolUse } from '../src/core/model/index.ts';
import { ScriptedModel } from '../src/core/model/scripted.ts';
import { labelIntent } from '../src/core/orchestrator/index.ts';
import { createDevice, startServer } from '../src/interfaces/http/server.ts';
import { handleMcp } from '../src/interfaces/mcp/protocol.ts';
import { BRAIN_DOMAINS } from '../src/services/knowledge/service.ts';
import { syncAll } from '../src/services/sync.ts';
import { makeHub } from './helpers.ts';

type Hub = ReturnType<typeof makeHub>;
const TZ = 'America/New_York';
const APPROVER = { channel: 'cli' as const, name: 'owner' };
const MEALS = { agent: 'meals', origin: 'user' as const, engine: 'local' as const };
const utc = (l: string) => new Date(Date.parse(l + ':00-04:00')).toISOString();

async function world() {
  const h = makeHub();
  const personal = h.backend.addCalendar('Personal');
  const other = h.backend.addCalendar('Work stuff');
  await h.app.calendar.discover();
  h.app.calendar.setInclusion('Personal', { access: 'write' });
  h.app.calendar.setInclusion('Work stuff', { access: 'read', planning: false });
  await h.app.calendar.setupHub();
  await h.app.tasks.discoverLists();
  h.app.context.setActive({ namespace: 'profile', key: 'home_timezone', value: TZ, decidedBy: 'owner' });
  h.app.context.setActive({ namespace: 'household', key: 'members', value: [{ name: 'Robin', relationship: 'spouse' }, { name: 'Sam', relationship: 'child' }], decidedBy: 'owner' });
  await syncAll(h.app);
  return { h, personal, other };
}
async function doIt(h: Hub, tool: string, args: unknown) {
  const r = await h.app.gateway.invoke(tool, args, MEALS);
  assert.equal(r.status, 'pending_confirmation', `${tool}: ${JSON.stringify(r)}`);
  const d = await h.app.gateway.decide((r as { confirmationId: string }).confirmationId, 'approve', APPROVER);
  assert.equal(d.status, 'approved', JSON.stringify(d));
  assert.equal((d as unknown as { result: { status: string } }).result.status, 'ok', JSON.stringify(d));
  return (d as unknown as { result: { result: Record<string, any> } }).result.result;
}
const read = async (h: Hub, tool: string, args: unknown = {}, ctx: Record<string, unknown> = MEALS) => (await h.app.gateway.invoke(tool, args, ctx as never)) as unknown as { status: string; reason?: string; error?: string; result: any };
const undo = async (h: Hub) => {
  const r = await h.app.gateway.invoke('undo_last', {}, { agent: 'schedule', origin: 'user' });
  assert.equal(r.status, 'pending_confirmation', JSON.stringify(r));
  const d = await h.app.gateway.decide((r as { confirmationId: string }).confirmationId, 'approve', APPROVER);
  assert.equal((d as unknown as { result: { status: string } }).result.status, 'ok', JSON.stringify(d));
};
const salmon = { date: '2026-10-08', title: 'Sheet-pan salmon', kind: 'cook', minutes: 30, servings: 4, ingredients: [{ name: 'Salmon fillets', quantity: '4', category: 'meat_fish' }, { name: 'Broccoli', quantity: '2 heads', category: 'produce' }, { name: 'Olive oil', category: 'pantry' }] };
const tacos = { date: '2026-10-09', title: 'Chicken tacos', kind: 'cook', minutes: 25, servings: 4, ingredients: [{ name: 'broccoli', quantity: '1 head', category: 'produce' }, { name: 'Tortillas', quantity: '8', category: 'bakery' }] };

// ---------- the brief and the walls ----------

test('the Meals prompt is word-for-word the design document, every placeholder is filled, and every tool has a schema and the right level', async () => {
  const doc = fs.readFileSync(path.join(import.meta.dirname, '..', 'docs', 'Agent-6-Meals-Design.md'), 'utf8');
  const i = doc.indexOf('## 9. Agent 6 System Prompt');
  const j = doc.indexOf('```\n', i) + 4;
  assert.equal(AGENT6_PROMPT_TEMPLATE, doc.slice(j, doc.indexOf('\n```', j)));
  const { h } = await world();
  try {
    const ctx = await assembleContext('meals', { context: h.app.context, memory: h.app.memory, now: h.clock.now(), defaultTimezone: TZ });
    const tools = mealsTools(h.app.registry.list());
    const p = buildAgent6Prompt(ctx, tools, 'nothing');
    assert.equal(/\{\{[a-z_0-9]+\}\}/.test(p), false);
    assert.match(p, /meals_week — READ/);
    assert.match(p, /meals_plan_apply — EXECUTE WITH CONFIRMATION/);
    assert.match(p, /Robin/, 'the household is in the context');
    assert.doesNotMatch(p, /calendar_create_event —|tasks_create —|ALWAYS CONFIRM|demo_/);
    const mine = h.app.registry.list().map((t) => t.name).filter((n) => n.startsWith('meals_')).sort();
    assert.deepEqual(Object.keys(MEALS_SCHEMAS).sort(), mine);
    assert.deepEqual(tools.filter((t) => t.name.startsWith('meals_')).map((t) => [t.name, t.permClass]).sort(), [['meals_grocery_list', 'READ'], ['meals_grocery_update', 'CONFIRM'], ['meals_meal_delete', 'CONFIRM'], ['meals_meal_update', 'CONFIRM'], ['meals_plan_apply', 'CONFIRM'], ['meals_preferences', 'READ'], ['meals_recipe_delete', 'CONFIRM'], ['meals_recipe_get', 'READ'], ['meals_recipe_import', 'CONFIRM'], ['meals_recipe_save', 'CONFIRM'], ['meals_recipe_update', 'CONFIRM'], ['meals_recipes_list', 'READ'], ['meals_week', 'READ']]);
    assert.equal(AGENTS.find((a) => a.id === 'meals')!.status, 'live');
  } finally { h.cleanup(); }
});

test('agents are walled off: nobody else can use meals tools; Meals can read the calendar and the Second Brain but cannot change the calendar, tasks, mail, or reach other agents\' tools', async () => {
  const { h } = await world();
  try {
    for (const agent of ['schedule', 'travel', 'health', 'photography', 'knowledge']) assert.equal((await read(h, 'meals_week', {}, { agent, origin: 'user', engine: 'local' })).status, 'denied', agent);
    for (const t of ['calendar_create_event', 'calendar_delete_event', 'tasks_create', 'email_search', 'permissions_grant', 'away_state_set', 'travel_trips_list', 'health_overview', 'photography_shoots_list', 'knowledge_projects', 'knowledge_read_source', 'knowledge_overview', 'data_export']) assert.equal((await read(h, t, {}, MEALS)).status, 'denied', t);
    assert.notEqual((await read(h, 'calendar_get_events', { from: '2026-10-05T00:00', to: '2026-10-06T00:00' })).status, 'denied');
    assert.equal(mayCall('meals', 'knowledge_search'), true);
    assert.equal(mayCall('meals', 'knowledge_get'), true);
    assert.deepEqual(BRAIN_DOMAINS.meals, ['recipe', 'restaurant', 'preference', 'product', 'place', 'event']);
    assert.ok(h.app.db.prepare("SELECT 1 FROM audit_log WHERE agent='meals' AND tool='calendar_create_event' AND result='denied'").get());
  } finally { h.cleanup(); }
});

// ---------- which evenings are busy ----------

test('week: each evening is read from the calendar and away periods: clash, tight, busy day with room, open, free weekend, away; only planning calendars and timed events count', async () => {
  const { h, personal, other } = await world();
  try {
    const ev = (title: string, from: string, to: string, cal = personal.id) => h.backend.phoneAddEvent({ calendarId: cal, title, startUtc: utc(from), endUtc: utc(to) });
    ev('Book club', '2026-10-05T18:00', '2026-10-05T20:00'); // Monday: right at dinner
    ev('Soccer practice', '2026-10-06T16:30', '2026-10-06T17:55'); // Tuesday: ends 35 minutes before dinner
    ev('Dentist', '2026-10-07T15:00', '2026-10-07T16:00'); // Wednesday: earlier in the day
    ev('Work happy hour', '2026-10-08T18:00', '2026-10-08T20:00', other.id); // Thursday: on a calendar not used for planning
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Anniversary', startUtc: '2026-10-08T04:00:00.000Z', endUtc: '2026-10-09T04:00:00.000Z', allDay: true } as never); // an all-day banner is not a commitment at dinner
    h.app.context.setActive({ namespace: 'state', key: 'away:t1', value: { from: '2026-10-11', to: '2026-10-11' }, decidedBy: 'owner' });
    await syncAll(h.app);
    const w = await read(h, 'meals_week', { from: '2026-10-05', days: 7 });
    assert.equal(w.status, 'ok');
    const by = Object.fromEntries(w.result.days.map((d: { date: string }) => [d.date, d]));
    assert.deepEqual(['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-10', '2026-10-11'].map((d) => by[d].level), ['out', 'tight', 'normal', 'normal', 'relaxed', 'away']);
    assert.match(by['2026-10-05'].note, /Book club \(6:00 PM–8:00 PM\) is at dinner time/);
    assert.equal(by['2026-10-05'].evening[0].clashesWithDinner, true);
    assert.equal(by['2026-10-05'].suggestedMaxMinutes, null);
    assert.equal(by['2026-10-06'].cookWindowMinutes, 35);
    assert.equal(by['2026-10-06'].suggestedMaxMinutes, 20);
    assert.equal(by['2026-10-07'].label, 'Busy day, room to cook');
    assert.equal(by['2026-10-07'].cookWindowMinutes, 150, 'from the end of the dentist visit to dinner');
    assert.equal(by['2026-10-07'].suggestedMaxMinutes, 40, 'the weeknight preference, never more than the time there is');
    assert.equal(by['2026-10-08'].label, 'Open evening', 'a work-calendar event and an all-day banner do not count');
    assert.equal(by['2026-10-08'].evening.length, 0);
    assert.equal(by['2026-10-10'].suggestedMaxMinutes, 75, 'a free Saturday takes the weekend preference');
    assert.equal(by['2026-10-11'].away, true);
    assert.equal(by['2026-10-11'].suggestedMaxMinutes, null);
    assert.deepEqual(by['2026-10-05'].bar, { startHour: 16, endHour: 22, dinnerMin: 150 });
    assert.deepEqual(w.result.household.map((m: { name: string }) => m.name), ['Robin', 'Sam']);
    assert.equal(w.result.dinnerTime, '18:30');
    // a later dinner changes the answer
    h.app.context.setActive({ namespace: 'meals', key: 'dinner_time', value: '19:30', decidedBy: 'owner' });
    const late = (await read(h, 'meals_week', { from: '2026-10-05', days: 2 })).result.days;
    assert.equal(late[0].level, 'out', 'book club still runs into an 7:30 dinner');
    assert.equal(late[1].level, 'normal', 'the Tuesday practice now leaves 95 minutes');
    for (const bad of [{ from: 'monday' }, { days: 40 }, { extra: 1 }]) assert.equal((await read(h, 'meals_week', bad)).status, 'denied', JSON.stringify(bad));
  } finally { h.cleanup(); }
});

// ---------- planning and the shopping list ----------

test('plan_apply: one approval adds the whole set with its ingredients, warns about a long recipe on a short evening and a meal on an away day, and refuses mistakes', async () => {
  const { h, personal } = await world();
  try {
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Soccer', startUtc: utc('2026-10-08T16:30'), endUtc: utc('2026-10-08T17:55') });
    h.app.context.setActive({ namespace: 'state', key: 'away:t1', value: { from: '2026-10-09', to: '2026-10-09' }, decidedBy: 'owner' });
    await syncAll(h.app);
    const pend = await h.app.gateway.invoke('meals_plan_apply', { meals: [salmon, tacos, { date: '2026-10-10', title: 'Pizza night', kind: 'takeout', place: 'Local pizzeria' }] }, MEALS);
    assert.equal(pend.status, 'pending_confirmation');
    assert.match((pend as { description: string }).description, /Add 3 meals to your meal plan/);
    assert.match((pend as { description: string }).description, /Thu, Oct 8 dinner: Sheet-pan salmon \(cook, 30 min, serves 4\)/);
    assert.match((pend as { description: string }).description, /adds 5 items to your shopping list/);
    assert.match((pend as { description: string }).description, /Nothing is bought, ordered or booked/);
    assert.equal(h.app.db.prepare('SELECT COUNT(*) n FROM meals').get()!.n, 0, 'nothing yet');
    const d = await h.app.gateway.decide((pend as { confirmationId: string }).confirmationId, 'approve', APPROVER);
    const r = (d as unknown as { result: { result: { meals: any[]; shoppingItemsAdded: number; warnings: string[] } } }).result.result;
    assert.equal(r.meals.length, 3);
    assert.equal(r.shoppingItemsAdded, 5);
    assert.equal(r.warnings.length, 2);
    assert.match(r.warnings.join('\n'), /Thursday, Oct 8: "Sheet-pan salmon" takes about 30 minutes, but this evening allows about 20 \(tight evening\)/);
    assert.match(r.warnings.join('\n'), /Friday, Oct 9: you are marked away/);
    assert.equal(r.meals[0].weekday, 'Thursday');
    assert.equal(r.meals[0].ingredients.length, 3);
    // mistakes are refused with a plain reason
    const refuse = async (args: unknown, why: RegExp) => { const x = await h.app.gateway.invoke('meals_plan_apply', args, MEALS); assert.equal(x.status, 'denied', JSON.stringify(args)); assert.match((x as { reason: string }).reason, why); };
    await refuse({ meals: [{ ...salmon, title: 'Other' }] }, /already planned for dinner on 2026-10-08.*replace/);
    await refuse({ meals: [{ date: '2026-10-01', title: 'Too late' }] }, /has already passed/);
    await refuse({ meals: [{ date: '2026-10-20', title: 'A' }, { date: '2026-10-20', title: 'B' }] }, /Two meals are planned for dinner/);
    await refuse({ meals: [] }, /1 to 14/);
    await refuse({ meals: [{ date: '2026-10-20', title: 'x', bogus: 1 }] }, /Unknown field "bogus"/);
    await refuse({ meals: [{ date: '2026-10-20', title: 'x', kind: 'feast' }] }, /kind must be one of/);
    await refuse({ meals: [{ date: '2026-10-20', title: 'x', ingredients: [{ name: 'y', category: 'candy' }] }] }, /category must be one of/);
    await refuse({ meals: [{ date: '2026-10-20', title: 'x', servings: 0 }] }, /servings must be a whole number/);
    await refuse({ meals: [{ date: '2026-10-20', title: '' }] }, /meal name is required|needs a name/);
    // the whole set is undone with one "undo that"
    await undo(h);
    assert.equal(h.app.db.prepare('SELECT COUNT(*) n FROM meals').get()!.n, 0);
    assert.equal(h.app.db.prepare('SELECT COUNT(*) n FROM grocery_items').get()!.n, 0);
  } finally { h.cleanup(); }
});

test('replace swaps a meal and its ingredients, and undo puts the old one back exactly', async () => {
  const { h } = await world();
  try {
    await doIt(h, 'meals_plan_apply', { meals: [salmon] });
    const r = await doIt(h, 'meals_plan_apply', { meals: [{ date: '2026-10-08', title: 'Leftover chili', kind: 'leftovers' }], replace: true });
    assert.deepEqual(r.replaced, ['Sheet-pan salmon']);
    assert.equal(h.app.meals.mealAt('2026-10-08', 'dinner')!.title, 'Leftover chili');
    assert.equal(h.app.db.prepare('SELECT COUNT(*) n FROM grocery_items').get()!.n, 0, 'the salmon shopping items left with it');
    await undo(h);
    const back = h.app.meals.mealAt('2026-10-08', 'dinner')!;
    assert.equal(back.title, 'Sheet-pan salmon');
    assert.equal(h.app.db.prepare('SELECT COUNT(*) n FROM grocery_items WHERE meal_id = ?').get(back.id)!.n, 3);
  } finally { h.cleanup(); }
});

test('shopping list: merged by ingredient, grouped by aisle, only for meals you will cook, ticking and hand-added items work, cooked or removed meals leave the list, undo restores', async () => {
  const { h } = await world();
  try {
    await doIt(h, 'meals_plan_apply', { meals: [salmon, tacos, { date: '2026-10-10', title: 'Pizza night', kind: 'takeout', ingredients: [{ name: 'Should not be listed' }] }] });
    const g = (await read(h, 'meals_grocery_list', { from: '2026-10-05', to: '2026-10-11' })).result;
    assert.deepEqual(g.categories.map((c: { category: string }) => c.category), ['produce', 'meat_fish', 'pantry', 'bakery']);
    const produce = g.categories[0].items;
    assert.equal(produce.length, 1, 'broccoli on two meals is one line');
    assert.deepEqual([produce[0].quantity, produce[0].forMeals.length], ['2 heads + 1 head', 2]);
    assert.equal(JSON.stringify(g).includes('Should not be listed'), false, 'takeout has no shopping');
    assert.deepEqual(g.mealsCovered, ['Sheet-pan salmon', 'Chicken tacos']);
    assert.equal(g.count, 4);
    // by hand, then tick and untick
    const added = await doIt(h, 'meals_grocery_update', { add: [{ name: 'Paper towels', category: 'household' }] });
    const towelId = added.added[0].id as string;
    const salmonId = g.categories[1].items[0].ids[0] as string;
    await doIt(h, 'meals_grocery_update', { check: [towelId, salmonId] });
    const after = (await read(h, 'meals_grocery_list', { from: '2026-10-05', to: '2026-10-11' })).result;
    assert.equal(after.count, 3, 'ticked items are hidden');
    assert.equal((await read(h, 'meals_grocery_list', { from: '2026-10-05', to: '2026-10-11', includeChecked: true })).result.count, 5);
    await undo(h); // the ticking
    assert.equal((await read(h, 'meals_grocery_list', { from: '2026-10-05', to: '2026-10-11' })).result.count, 5);
    await undo(h); // the hand-added item
    assert.equal((await read(h, 'meals_grocery_list', { from: '2026-10-05', to: '2026-10-11' })).result.count, 4);
    for (const bad of [{}, { check: ['nope'] }, { remove: ['00000000-0000-0000-0000-000000000000'] }, { add: [{ name: 'x', category: 'candy' }] }, { bogus: 1 }]) assert.equal((await h.app.gateway.invoke('meals_grocery_update', bad, MEALS)).status, 'denied', JSON.stringify(bad));
    // cooking a meal or removing it takes its items off
    const salmonMeal = h.app.meals.mealAt('2026-10-08', 'dinner')!;
    await doIt(h, 'meals_meal_update', { mealId: salmonMeal.id, status: 'cooked' });
    const noSalmon = (await read(h, 'meals_grocery_list', { from: '2026-10-05', to: '2026-10-11' })).result;
    assert.equal(JSON.stringify(noSalmon).includes('Salmon'), false);
    assert.deepEqual(noSalmon.mealsCovered, ['Chicken tacos']);
    const tacoMeal = h.app.meals.mealAt('2026-10-09', 'dinner')!;
    await doIt(h, 'meals_meal_delete', { mealId: tacoMeal.id });
    assert.equal(h.app.db.prepare('SELECT COUNT(*) n FROM grocery_items WHERE meal_id = ?').get(tacoMeal.id)!.n, 0);
    await undo(h);
    assert.equal(h.app.meals.getMeal(tacoMeal.id).title, 'Chicken tacos');
    assert.equal(h.app.db.prepare('SELECT COUNT(*) n FROM grocery_items WHERE meal_id = ?').get(tacoMeal.id)!.n, 2);
  } finally { h.cleanup(); }
});

test('changing a meal: move it, change its ingredients, and a clash with another meal is refused', async () => {
  const { h } = await world();
  try {
    await doIt(h, 'meals_plan_apply', { meals: [salmon, tacos] });
    const m = h.app.meals.mealAt('2026-10-08', 'dinner')!;
    const u = await doIt(h, 'meals_meal_update', { mealId: m.id, date: '2026-10-12', minutes: 35, eaters: ['Robin'], ingredients: [{ name: 'Salmon fillets', quantity: '2', category: 'meat_fish' }] });
    assert.deepEqual([u.meal.date, u.meal.weekday, u.meal.minutes, u.meal.eaters, u.meal.ingredients.length], ['2026-10-12', 'Monday', 35, ['Robin'], 1]);
    const clash = await h.app.gateway.invoke('meals_meal_update', { mealId: m.id, date: '2026-10-09' }, MEALS);
    assert.equal(clash.status, 'denied');
    assert.match((clash as { reason: string }).reason, /already planned for dinner on 2026-10-09/);
    for (const bad of [{ mealId: m.id }, { mealId: 'x', title: 'y' }, { mealId: m.id, nope: 1 }, { mealId: '00000000-0000-0000-0000-000000000000', title: 'y' }]) assert.equal((await h.app.gateway.invoke('meals_meal_update', bad, MEALS)).status, 'denied', JSON.stringify(bad));
    await undo(h);
    assert.deepEqual([h.app.meals.getMeal(m.id).date, h.app.db.prepare('SELECT COUNT(*) n FROM grocery_items WHERE meal_id = ?').get(m.id)!.n], ['2026-10-08', 3]);
  } finally { h.cleanup(); }
});

// ---------- preferences, dashboard, chat, Claude connection ----------

const HDR = { 'x-hub-csrf': '1', 'content-type': 'application/json' };
test('dashboard: the week, the list and the settings load for the owner; settings are validated in plain words and audited without the details; the assistant connection is kept out', async () => {
  const { h } = await world();
  const codes: string[] = [];
  const server = await startServer(h.app, 0, { pairing: { show: (c) => codes.push(c) } });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await fetch(base + '/api/pair/start', { method: 'POST', headers: HDR });
    const f = await fetch(base + '/api/pair/finish', { method: 'POST', headers: HDR, body: JSON.stringify({ code: codes.at(-1), deviceName: 'Test browser' }) });
    h.clock.advanceMs(30_000);
    const cookie = f.headers.get('set-cookie')!.split(';')[0]!;
    const get = (p: string) => fetch(base + p, { headers: { cookie } });
    const post = (p: string, body: unknown) => fetch(base + p, { method: 'POST', headers: { ...HDR, cookie }, body: JSON.stringify(body) });
    const mcp = createDevice(h.app, 'claude-mcp', false);
    assert.equal((await fetch(base + '/api/meals/settings', { method: 'POST', headers: { authorization: `Bearer ${mcp.token}`, ...HDR }, body: '{}' })).status, 403);
    assert.equal((await fetch(base + '/api/meals/week')).status, 401);
    const w = (await (await get('/api/meals/week?from=2026-10-05&days=7')).json()) as { days: { level: string }[]; today: string; prefs: { dinnerTime: string } };
    assert.deepEqual([w.days.length, w.today, w.prefs.dinnerTime], [7, '2026-10-02', '18:30']);
    assert.equal((await get('/api/meals/week?from=monday')).status, 400);
    assert.equal((await get('/api/meals/groceries?from=x')).status, 400);
    assert.equal(((await (await get('/api/meals/groceries')).json()) as { count: number }).count, 0);
    // through the approval step, like everything else
    const pend = (await (await post('/api/act', { tool: 'meals_plan_apply', args: { meals: [salmon] } })).json()) as { status: string; confirmationId: string };
    assert.equal(pend.status, 'pending_confirmation');
    await post(`/api/confirmations/${pend.confirmationId}/decide`, { decision: 'approve' });
    assert.equal(((await (await get('/api/meals/groceries?from=2026-10-05&to=2026-10-11')).json()) as { count: number }).count, 3);
    // settings
    assert.equal((await post('/api/meals/settings', { dinnerTime: '25:00' })).status, 400);
    const bad = (await (await post('/api/meals/settings', { weeknightMinutes: 5 })).json()) as { error: string };
    assert.match(bad.error, /Weeknight cooking minutes/);
    const ok = await post('/api/meals/settings', { diet: 'vegetarian', avoid: 'peanuts\nshellfish', dinnerTime: '19:00', weeknightMinutes: 30, weekendMinutes: 90, household: [{ name: 'Robin', relationship: 'spouse' }, { name: ' ' }, { name: 'Sam' }] });
    assert.equal(ok.status, 200);
    const s = (await (await get('/api/meals/settings')).json()) as { diet: string[]; avoid: string[]; dinnerTime: string; household: { name: string }[] };
    assert.deepEqual([s.diet, s.avoid, s.dinnerTime, s.household.map((x) => x.name)], [['vegetarian'], ['peanuts', 'shellfish'], '19:00', ['Robin', 'Sam']]);
    const audit = JSON.stringify(h.app.db.prepare('SELECT * FROM audit_log').all());
    assert.ok(audit.includes('meals_settings'));
    assert.equal(/peanut|shellfish|vegetarian|Robin/.test(audit.replace(/Robin/g, '')), false, 'what you eat and avoid is never written to the activity log');
    // the assistant reads those as preferences, and clearing works
    const prefs = (await read(h, 'meals_preferences')).result;
    assert.deepEqual([prefs.avoid, prefs.diet, prefs.weeknightMinutes], [['peanuts', 'shellfish'], ['vegetarian'], 30]);
    assert.match(prefs.note, /check labels/);
    await post('/api/meals/settings', { avoid: '', household: [] });
    assert.deepEqual(h.app.meals.prefs().avoid, []);
    assert.equal(h.app.meals.prefs().household.length, 0);
    // agents page
    const agents = (await (await get('/api/agents')).json()) as { agents: { id: string; status: string; tools: number }[] };
    const a6 = agents.agents.find((a) => a.id === 'meals')!;
    assert.deepEqual([a6.status, a6.tools >= 7], ['live', true]);
  } finally { server.close(); h.cleanup(); }
});

test('chat: meal questions go to the Meals agent, which proposes a plan in one step and still waits for approval; other routes are unchanged', async () => {
  const { h } = await world();
  try {
    for (const q of ['What should I cook tonight?', 'plan my meals for the week', 'what is for dinner tomorrow', 'make me a grocery list', 'dinner ideas for Friday', 'any recipes with chicken?', 'what can we make with leftovers']) assert.equal(labelIntent(q), 'meals', q);
    for (const [q, intent] of [['Put dinner with Maya on Thursday at 7', 'schedule'], ['Plan a trip to Lisbon Nov 10 to 17', 'travel'], ['How did I sleep', 'health'], ['When is golden hour on Saturday?', 'photography'], ['What do I know about the Cabo trip in my second brain?', 'knowledge'], ['Remind me to call mom', 'task'], ["What's my day look like?", 'planning'], ['Do I have time for dinner with Sam on Friday?', 'schedule']] as const) assert.equal(labelIntent(q), intent, q);
    const seen: { system: string; tools: string[] }[] = [];
    const model = new ScriptedModel([
      (req) => { seen.push({ system: req.system, tools: req.tools.map((t) => t.name) }); return [toolUse('meals_week', { from: '2026-10-05', days: 3 })]; },
      (req) => { assert.match(JSON.stringify(req.messages.at(-1)), /Open evening|Tight evening/); return [toolUse('meals_plan_apply', { meals: [salmon] })]; },
      [text('I have proposed Thursday: sheet-pan salmon. It is waiting for your approval.')],
    ]);
    const r = await makeOrchestrator(h.app, model).orchestrator.handle('plan my meals for the week');
    assert.equal(r.agent, 'meals');
    assert.equal(r.result!.pendingConfirmations.length, 1);
    assert.match(seen[0]!.system, /Meal Planner & Grocery Concierge/);
    assert.match(seen[0]!.system, /Household: Robin, Sam/);
    assert.ok(seen[0]!.tools.includes('meals_week') && seen[0]!.tools.includes('knowledge_search') && seen[0]!.tools.includes('calendar_free_busy'));
    assert.equal(seen[0]!.tools.some((t) => /^(calendar_create|calendar_update|calendar_delete|tasks_|email_|photography_|travel_|health_)/.test(t)), false);
    assert.equal(h.app.db.prepare('SELECT COUNT(*) n FROM meals').get()!.n, 0, 'nothing is planned until approved');
    assert.deepEqual(r.result!.violations, []);
    const r2 = await makeOrchestrator(h.app, new ScriptedModel([[toolUse('tasks_create', { title: 'buy milk' })], [text('no')]])).orchestrator.handle('add milk to my grocery list', { agent: 'meals' });
    assert.equal(r2.result!.trace[0]!.status, 'not_allowed');
  } finally { h.cleanup(); }
});

test('Claude connection and the day summary: meals tools and prompt are offered, and meal changes show up in what happened', async () => {
  const { h } = await world();
  try {
    const session = { id: 's1', deviceId: 'd1', tainted: false };
    const call = async (method: string, params: Record<string, unknown> = {}) => (await handleMcp(h.app, session as never, { jsonrpc: '2.0', id: 1, method, params } as never)) as { result: any };
    const names = ((await call('tools/list')).result.tools as { name: string }[]).map((t) => t.name);
    for (const n of Object.keys(MEALS_SCHEMAS)) assert.ok(names.includes(n), n);
    assert.ok(((await call('prompts/list')).result.prompts as { name: string }[]).some((p) => p.name === 'meals_planner'));
    assert.match((await call('prompts/get', { name: 'meals_planner' })).result.messages[0].content.text, /Meal Planner/);
    const w = (await call('tools/call', { name: 'meals_week', arguments: { days: 2 } })).result;
    assert.equal(w.isError, false);
    assert.match(w.content[0].text, /dinnerTime/);
    const p = (await call('tools/call', { name: 'meals_plan_apply', arguments: { meals: [salmon] } })).result;
    assert.match(p.content[0].text, /pending_confirmation|waiting|approve/i);
    assert.equal(h.app.db.prepare('SELECT COUNT(*) n FROM meals').get()!.n, 0);
    await doIt(h, 'meals_plan_apply', { meals: [salmon] });
    const sum = JSON.stringify(h.app.auditReport.summary());
    assert.match(sum, /Added 1 meal to the meal plan/);
    assert.match(sum, /meal plans? added/);
  } finally { h.cleanup(); }
});
