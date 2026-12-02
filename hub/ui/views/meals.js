import { h, card, empty, pill, levelPill, field, toast, when } from '../lib.js';
import { api, post, act, button } from '../api.js';

const reload = () => window.dispatchEvent(new Event('hub-refresh'));
const TABS = [['plan', 'Plan'], ['recipes', 'Recipes'], ['groceries', 'Shopping list'], ['settings', 'Settings']];
const LEVEL = { away: ['✈️ Away', 'gray'], out: ['🚫 Dinner clash', 'red'], tight: ['⏱️ Tight evening', 'amber'], normal: ['🍳 Room to cook', 'blue'], relaxed: ['🌿 Free evening', 'green'] };
const KIND = { cook: ['🍳', 'Cook'], leftovers: ['♻️', 'Leftovers'], takeout: ['🥡', 'Takeout'], restaurant: ['🍽️', 'Restaurant'], other: ['🥣', 'Other'] };
const SLOT = { breakfast: '🌅 Breakfast', lunch: '🥪 Lunch', dinner: '🌙 Dinner', snack: '🍎 Snack' };
const CATS = [['produce', 'Produce'], ['meat_fish', 'Meat and fish'], ['dairy_eggs', 'Dairy and eggs'], ['pantry', 'Pantry'], ['frozen', 'Frozen'], ['bakery', 'Bakery'], ['drinks', 'Drinks'], ['household', 'Household'], ['other', 'Other']];
const BAR = { amber: '#f5b52e', green: '#2fbf7a', red: '#e5534b', blue: '#5b8def' };

/** The Meals page: the week with each evening's situation, the shopping list, and settings. */
export async function render(el, { tab }) {
  const cur = TABS.some((t) => t[0] === tab) ? tab : 'plan';
  el.append(h('h1', {}, 'Meals'), h('p', { class: 'muted' }, 'Plan what to eat around your evenings and who is home, and keep the shopping list that follows. It suggests: nothing here orders, buys or books anything.'));
  el.append(h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([id, label]) => h('button', { class: id === cur ? 'on' : '', role: 'tab', onclick: () => { location.hash = `#/meals/${id}`; } }, label))));
  const body = h('div', {});
  el.append(body);
  await { plan, recipes, groceries, settings }[cur](body);
}

/** Tabs for the agent's own page under Agents. */
export function tabs() {
  return [{ id: 'overview', label: 'Overview', render: overview }, { id: 'permissions', label: 'Permissions', render: permissions }, { id: 'activity', label: 'Activity', render: activity }];
}
function overview(el, { agent, tools }) {
  el.append(h('p', {}, h('a', { class: 'btn primary', href: '#/meals' }, 'Open my meal plan'), ' ', h('a', { class: 'btn', href: '#/chat' }, 'Talk to the Meals agent')),
    h('div', { class: 'grid' }, card('What it does', h('ul', {}, agent.responsibilities.map((r) => h('li', {}, r)))), card('What it will never do', h('ul', {}, agent.notResponsible.map((r) => h('li', {}, r)))),
      card('What it works with', h('p', {}, agent.relies), h('p', { class: 'muted small' }, `${tools.length} tools, all going through the Hub's safety checks. It can look at your calendar and notes but cannot change them.`))));
}
function permissions(el, { tools }) {
  el.append(card('Everything it can do', h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Action'), h('th', {}, 'What happens'))),
    h('tbody', {}, tools.filter((t) => t.name.startsWith('meals_')).map((t) => h('tr', {}, h('td', {}, h('code', {}, t.name)), h('td', {}, levelPill(t.level), h('div', { class: 'muted small' }, t.description))))))));
}
function activity(el, { recent }) {
  const mine = recent.filter((r) => r.tool.startsWith('meals_'));
  el.append(card('Recent meals activity', mine.length ? h('ul', { class: 'list' }, mine.map((r) => h('li', {}, h('span', { class: 'muted small' }, when(r.at)), '  ', h('code', {}, r.tool), ' ', pill(r.result, r.result === 'success' ? 'green' : 'gray')))) : empty('Nothing yet.')));
}

// ---------- the plan ----------

let offset = 0; // weeks from this week

async function plan(el) {
  const base = new Date();
  const holder = h('div', {});
  el.append(holder);
  async function draw() {
    let from;
    const first = await api('/api/meals/week?days=1');
    const d0 = new Date(`${first.today}T12:00:00Z`);
    d0.setUTCDate(d0.getUTCDate() + offset * 7);
    from = d0.toISOString().slice(0, 10);
    const w = await api(`/api/meals/week?from=${from}&days=7`);
    const nav = h('div', { class: 'row between' },
      h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: () => { offset -= 1; button(nav, draw); } }, '◀ Earlier'), h('button', { class: 'btn small', onclick: () => { offset = 0; button(nav, draw); } }, 'This week'), h('button', { class: 'btn small', onclick: () => { offset += 1; button(nav, draw); } }, 'Later ▶')),
      h('span', { class: 'muted small' }, `${w.from} to ${w.to}${w.prefs.household.length ? ` · at the table: ${w.prefs.household.map((m) => m.name).join(', ')}` : ''} · dinner around ${clock12(w.prefs.dinnerTime)}`));
    holder.replaceChildren(nav, ...w.notes.map((n) => h('div', { class: 'banner amber' }, n)), h('div', { class: 'ml-week' }, w.days.map((d) => dayCard(d, w))),
      !w.prefs.household.length ? h('p', { class: 'muted small' }, 'Tip: add who is in your household under Settings so plans and quantities fit.') : null);
  }
  await draw();
}

const clock12 = (hhmm) => { const [hh, mm] = hhmm.split(':').map(Number); return `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${hh >= 12 ? 'PM' : 'AM'}`; };

/** A small picture of the evening: the 4 to 10 PM track, your commitments in amber, the cooking window, and dinner. */
function eveningBar(d) {
  const NS = 'http://www.w3.org/2000/svg';
  const mk = (tag, a = {}, ...kids) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a)) e.setAttribute(k, String(v)); for (const k of kids) e.append(k); return e; };
  const W = 240, H = 34, total = (d.bar.endHour - d.bar.startHour) * 60;
  const x = (min) => Math.max(0, Math.min(W, (min / total) * W));
  const [, tone] = LEVEL[d.level];
  const svg = mk('svg', { viewBox: `0 0 ${W} ${H}`, class: 'ml-bar', role: 'img', 'aria-label': `${d.label}. ${d.note}` });
  svg.append(mk('rect', { x: 0, y: 10, width: W, height: 12, rx: 6, class: 'ml-track' }));
  if (d.level === 'away') svg.append(mk('rect', { x: 0, y: 10, width: W, height: 12, rx: 6, class: 'ml-away' }));
  if (d.cookWindowMinutes) svg.append(mk('rect', { x: x(d.bar.dinnerMin - d.cookWindowMinutes), y: 10, width: x(d.bar.dinnerMin) - x(d.bar.dinnerMin - d.cookWindowMinutes), height: 12, rx: 3, fill: BAR[tone] || BAR.blue, opacity: 0.55 }));
  for (const e of d.evening) svg.append(mk('rect', { x: x(e.fromMin), y: 7, width: Math.max(4, x(e.toMin) - x(e.fromMin)), height: 18, rx: 3, class: e.clashesWithDinner ? 'ml-busy ml-clash' : 'ml-busy' }, mk('title', {}, document.createTextNode(`${e.title} ${e.start}–${e.end}`))));
  svg.append(mk('line', { x1: x(d.bar.dinnerMin), x2: x(d.bar.dinnerMin), y1: 3, y2: 29, class: 'ml-dinner' }), mk('text', { x: x(d.bar.dinnerMin), y: 33, 'text-anchor': 'middle', class: 'ml-tick' }, document.createTextNode('🍽')));
  [16, 18, 20, 22].forEach((hr) => svg.append(mk('text', { x: x((hr - 16) * 60), y: 8, class: 'ml-tick', 'text-anchor': hr === 16 ? 'start' : hr === 22 ? 'end' : 'middle' }, document.createTextNode(`${((hr + 11) % 12) + 1}${hr >= 12 ? 'p' : 'a'}`))));
  return svg;
}

function dayCard(d, w) {
  const [label, tone] = LEVEL[d.level];
  const isToday = d.date === w.today;
  const out = h('div', {});
  const meals = d.meals.map((m) => mealRow(m));
  const add = h('button', { class: 'btn small', onclick: () => out.replaceChildren(addForm(d)) }, d.meals.some((m) => m.slot === 'dinner') ? '+ Add another meal' : '+ Add dinner');
  return h('section', { class: `card ml-day${isToday ? ' today' : ''}` },
    h('div', { class: 'row between' }, h('strong', {}, `${d.weekday.slice(0, 3)} ${d.date.slice(5).replace('-', '/')}`), pill(label, tone)),
    eveningBar(d), h('p', { class: 'muted small' }, d.note),
    d.evening.length ? h('ul', { class: 'ml-ev' }, d.evening.map((e) => h('li', { class: e.clashesWithDinner ? 'clash' : '' }, `${e.title} ${e.start}–${e.end}`))) : null,
    ...meals, h('div', { class: 'row' }, add), out);
}

function mealRow(m) {
  const [ic, kindLabel] = KIND[m.kind] || KIND.other;
  const done = m.status !== 'planned';
  const act1 = (label, args, cls = '') => h('button', { class: `btn small ${cls}`, onclick: (e) => button(e.target, async () => { const r = await act(args.tool, args.args); if (r?.status === 'ok') reload(); }) }, label);
  return h('div', { class: `ml-meal${done ? ' done' : ''}` },
    h('div', { class: 'row between' }, h('span', {}, h('span', { class: 'muted small' }, `${SLOT[m.slot] || m.slot} `), h('strong', {}, `${ic} ${m.title}`)), m.status !== 'planned' ? pill(m.status, m.status === 'cooked' ? 'green' : 'gray') : null),
    h('p', { class: 'muted small' }, [kindLabel, m.minutes ? `${m.minutes} min` : null, m.servings ? `serves ${m.servings}` : null, m.place, m.eaters.length ? `for ${m.eaters.join(', ')}` : null].filter(Boolean).join(' · ')),
    m.ingredients.length ? h('details', { class: 'small' }, h('summary', {}, `${m.ingredients.length} ingredient${m.ingredients.length === 1 ? '' : 's'}`), h('ul', {}, m.ingredients.map((g) => h('li', {}, `${g.quantity ? `${g.quantity} ` : ''}${g.name}`)))) : null,
    h('div', { class: 'row' }, m.status === 'planned' ? [act1('✓ Cooked', { tool: 'meals_meal_update', args: { mealId: m.id, status: 'cooked' } }), act1('Skip', { tool: 'meals_meal_update', args: { mealId: m.id, status: 'skipped' } })] : act1('Plan again', { tool: 'meals_meal_update', args: { mealId: m.id, status: 'planned' } }),
      act1('Remove', { tool: 'meals_meal_delete', args: { mealId: m.id } }, 'danger')));
}

function addForm(d) {
  const mine = h('select', { 'aria-label': 'Use a saved recipe' }, h('option', { value: '' }, 'Choose from my recipes (optional)'));
  api('/api/meals/recipes').then((r) => r.recipes.forEach((x) => mine.append(h('option', { value: x.id }, `${x.title}${x.minutes ? ` · ${x.minutes} min` : ''}`)))).catch(() => {});
  const title = h('input', { placeholder: 'e.g. Sheet-pan salmon' });
  const slot = h('select', {}, Object.entries(SLOT).map(([v, t]) => h('option', { value: v }, t)));
  slot.value = 'dinner';
  const kind = h('select', {}, Object.entries(KIND).map(([v, [i, t]]) => h('option', { value: v }, `${i} ${t}`)));
  const minutes = h('input', { type: 'number', min: '0', max: '480', placeholder: d.suggestedMaxMinutes ? `up to ${d.suggestedMaxMinutes}` : 'minutes' });
  const servings = h('input', { type: 'number', min: '1', max: '30', placeholder: 'serves' });
  const place = h('input', { placeholder: 'Restaurant or takeout place (optional)' });
  const ing = h('textarea', { placeholder: 'One per line: name, quantity (optional). e.g.\\nSalmon fillets, 4\\nBroccoli, 2 heads' });
  const brainQ = h('input', { placeholder: 'Search my notes for a recipe or restaurant' });
  const brainOut = h('div', { class: 'row' });
  const recipe = { ref: null };
  const find = h('button', { class: 'btn small', onclick: () => button(find, async () => {
    const r = await api(`/api/knowledge/search?q=${encodeURIComponent(brainQ.value)}&types=recipe,restaurant`).catch((e) => { throw new Error(`Your notes could not be searched: ${e.message}`); });
    brainOut.replaceChildren(...(r.results.length ? r.results.slice(0, 6).map((x) => h('button', { class: 'btn small', onclick: () => { title.value = x.title; recipe.ref = x.type === 'recipe' ? x.ref : null; if (x.type === 'restaurant') { place.value = x.title; kind.value = 'restaurant'; } brainOut.replaceChildren(pill(`Using “${x.title}” from your notes`, 'green')); } }, `${x.type === 'recipe' ? '🍳' : '🍽️'} ${x.title}`)) : [h('span', { class: 'muted small' }, 'Nothing found in your notes.')]));
  }) }, 'Search');
  const ingBox = field('Ingredients for the shopping list', ing);
  mine.addEventListener('change', () => { ingBox.style.display = mine.value ? 'none' : ''; if (mine.value) kind.value = 'cook'; });
  const go = h('button', { class: 'btn primary', onclick: () => button(go, async () => {
    if (mine.value) {
      const m = { date: d.date, slot: slot.value, recipeId: mine.value, ...(title.value ? { title: title.value } : {}), ...(minutes.value ? { minutes: Number(minutes.value) } : {}), ...(servings.value ? { servings: Number(servings.value) } : {}) };
      const r0 = await act('meals_plan_apply', { meals: [m] });
      if (r0?.status === 'ok') reload();
      return;
    }
    const meal = { date: d.date, slot: slot.value, title: title.value, kind: kind.value };
    if (minutes.value) meal.minutes = Number(minutes.value);
    if (servings.value) meal.servings = Number(servings.value);
    if (place.value) meal.place = place.value;
    if (recipe.ref) meal.recipeRef = recipe.ref;
    const lines = ing.value.split('\n').map((x) => x.trim()).filter(Boolean);
    if (lines.length) meal.ingredients = lines.map((l) => { const [name, ...q] = l.split(','); return { name: name.trim(), ...(q.join(',').trim() ? { quantity: q.join(',').trim() } : {}) }; });
    const r = await act('meals_plan_apply', { meals: [meal] });
    if (r?.status === 'ok') reload();
  }) }, 'Add to plan');
  return h('div', { class: 'ml-form' }, mine, h('p', { class: 'muted small' }, 'With a saved recipe, its name, time and ingredients are filled in (scaled if you change how many it serves).'), h('div', { class: 'row' }, brainQ, find), brainOut, h('div', { class: 'grid' }, field('Meal', title), field('When', slot), field('Kind', kind)), h('div', { class: 'grid' }, field('Cooking minutes', minutes, d.suggestedMaxMinutes ? `This evening allows about ${d.suggestedMaxMinutes}.` : d.level === 'out' || d.level === 'away' ? 'Not a night to cook at home.' : ''), field('Serves', servings), field('Where (restaurant or takeout)', place)),
    ingBox, go);
}

// ---------- recipes ----------

const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const SRC = { web: '🌐', youtube: '▶️', pasted: '📋', manual: '✍️' };

async function recipes(el) {
  const d = await api('/api/meals/recipes');
  const editorHolder = h('div', {});
  const listHolder = h('div', {});
  const refresh = async () => { const x = await api('/api/meals/recipes'); drawList(x.recipes); };

  function drawList(rs) {
    listHolder.replaceChildren(rs.length ? h('div', { class: 'grid' }, rs.map(recipeCard)) : card(null, empty('No recipes yet. Paste a link to a recipe page or a YouTube video above, or paste the ingredients.')));
  }
  function recipeCard(r) {
    const body = h('div', {});
    const open = h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => {
      const full = await api(`/api/meals/recipes/${r.id}`);
      body.replaceChildren(h('div', { class: 'ml-form' }, h('h4', {}, 'Ingredients'), h('ul', {}, full.ingredients.map((g) => h('li', { class: 'small' }, `${g.quantity ? `${g.quantity} ` : ''}${g.name}`))), full.steps.length ? h('details', {}, h('summary', {}, `Steps (${full.steps.length})`), h('ol', {}, full.steps.map((s) => h('li', { class: 'small' }, s)))) : null));
    }) }, 'Ingredients');
    const edit = h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { const full = await api(`/api/meals/recipes/${r.id}`); editorHolder.replaceChildren(editor(full, r.id, refresh, editorHolder)); editorHolder.scrollIntoView({ behavior: 'smooth' }); }) }, 'Edit');
    const plan = h('button', { class: 'btn small primary', onclick: () => body.replaceChildren(planIt(r)) }, 'Plan it');
    const del = h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { if (confirm(`Remove “${r.title}” from your recipes? Meals already planned from it stay.`)) { await post(`/api/meals/recipes/${r.id}/delete`); toast('Removed.'); refresh(); } }) }, 'Delete');
    return h('section', { class: 'card' }, h('div', { class: 'row between' }, h('strong', {}, r.title), h('span', { class: 'muted' }, SRC[r.sourceKind] || '')),
      h('p', { class: 'muted small' }, [r.minutes ? `${r.minutes} min` : null, r.servings ? `serves ${r.servings}` : null, `${r.ingredientCount} ingredient${r.ingredientCount === 1 ? '' : 's'}`].filter(Boolean).join(' · ')),
      r.sourceUrl ? h('p', { class: 'small' }, h('a', { href: r.sourceUrl, target: '_blank', rel: 'noopener noreferrer' }, `${hostOf(r.sourceUrl)} ↗`)) : null, h('div', { class: 'row' }, plan, open, edit, del), body);
  }
  function planIt(r) {
    const day = h('input', { type: 'date' });
    const slot = h('select', {}, Object.entries(SLOT).map(([v, t]) => h('option', { value: v }, t)));
    slot.value = 'dinner';
    const serves = h('input', { type: 'number', min: '1', max: '30', placeholder: r.servings ? String(r.servings) : 'serves' });
    const go = h('button', { class: 'btn primary small', onclick: () => button(go, async () => {
      if (!day.value) throw new Error('Choose a day.');
      const x = await act('meals_plan_apply', { meals: [{ date: day.value, slot: slot.value, recipeId: r.id, ...(serves.value ? { servings: Number(serves.value) } : {}) }] });
      if (x?.status === 'ok') { toast('Planned. Its ingredients are on the shopping list.'); reload(); }
    }) }, 'Add to plan');
    return h('div', { class: 'ml-form' }, h('div', { class: 'grid' }, field('Day', day), field('When', slot), field('How many it serves', serves, r.servings ? `The recipe serves ${r.servings}; other numbers scale the amounts.` : '')), go);
  }

  // the way in: a link, or pasted ingredients
  const url = h('input', { type: 'url', placeholder: 'https://… a recipe page or a YouTube video', 'aria-label': 'Link' });
  const readLink = h('button', { class: 'btn primary', onclick: () => button(readLink, async () => {
    if (!url.value.trim()) throw new Error('Paste a link first.');
    const dr = await post('/api/meals/recipes/preview', { url: url.value.trim() });
    editorHolder.replaceChildren(editor(dr, null, refresh, editorHolder));
  }) }, 'Read it');
  const pt = h('input', { placeholder: 'Recipe name' });
  const pbody = h('textarea', { placeholder: 'Paste the ingredients, one per line, e.g.\n2 cups flour\n1 tsp salt\n3 eggs' });
  const readText = h('button', { class: 'btn', onclick: () => button(readText, async () => {
    const dr = await post('/api/meals/recipes/parse', { title: pt.value, text: pbody.value });
    editorHolder.replaceChildren(editor(dr, null, refresh, editorHolder));
  }) }, 'Read the ingredients');
  el.append(card('Add a recipe from a link', h('p', { class: 'muted small' }, 'Paste a link to a recipe page or a YouTube video. The Hub reads that one page (for a video, only its description) and fills in the ingredients; you can fix anything before saving. Most recipe sites work; a few block automatic readers, and then you can paste the ingredients instead.'), h('div', { class: 'row' }, url, readLink)),
    card('…or paste the ingredients', h('div', { class: 'grid' }, field('Name', pt), field('Ingredients', pbody)), readText), editorHolder, h('h3', {}, 'My recipes'), listHolder);
  drawList(d.recipes);
}

/** Check and fix a recipe before it is saved (or while editing a saved one). */
function editor(dr, id, refresh, holder) {
  const title = h('input', { value: dr.title || '' });
  const servings = h('input', { type: 'number', min: '1', max: '30', value: dr.servings ?? '' });
  const minutes = h('input', { type: 'number', min: '0', max: '2880', value: dr.minutes ?? '' });
  const steps = h('textarea', { placeholder: 'One step per line' }); steps.value = (dr.steps || []).join('\n');
  const rows = h('div', {});
  const rowEl = (g) => {
    const q = h('input', { value: g.quantity || '', placeholder: 'amount', style: 'max-width:11rem;min-width:7rem' });
    const n = h('input', { value: g.name || '', placeholder: 'ingredient' });
    const c = h('select', {}, CATS.map(([v, t]) => h('option', { value: v }, t))); c.value = g.category || 'other';
    const x = h('button', { class: 'btn small danger', title: 'Remove', onclick: (e) => e.target.closest('.ml-row').remove() }, '✕');
    return h('div', { class: 'row ml-row' }, q, n, c, x);
  };
  (dr.ingredients || []).forEach((g) => rows.append(rowEl(g)));
  const addRow = h('button', { class: 'btn small', onclick: () => rows.append(rowEl({})) }, '+ Add ingredient');
  const collect = () => [...rows.querySelectorAll('.ml-row')].map((r) => { const [q, n, c] = r.querySelectorAll('input,select'); return { name: n.value.trim(), quantity: q.value.trim(), category: c.value }; }).filter((g) => g.name);
  const save = h('button', { class: 'btn primary', onclick: () => button(save, async () => {
    const body = { title: title.value, servings: servings.value, minutes: minutes.value, ingredients: collect(), steps: steps.value.split('\n').map((s) => s.trim()).filter(Boolean), sourceUrl: dr.sourceUrl || null, sourceKind: dr.sourceKind || 'manual' };
    await post(id ? `/api/meals/recipes/${id}` : '/api/meals/recipes', body);
    toast('Recipe saved.'); holder.replaceChildren(); refresh();
  }) }, id ? 'Save changes' : 'Save recipe');
  const cancel = h('button', { class: 'btn', onclick: () => holder.replaceChildren() }, 'Cancel');
  return h('section', { class: 'card' }, h('h3', {}, id ? 'Edit recipe' : 'Check the recipe'),
    ...(dr.warnings || []).map((w) => h('div', { class: 'banner amber' }, w)), dr.alreadySavedId ? h('div', { class: 'banner blue' }, 'This link is already in your recipes. Saving again makes a second copy.') : null,
    dr.sourceUrl ? h('p', { class: 'muted small' }, `From ${hostOf(dr.sourceUrl)}`) : null,
    h('div', { class: 'grid' }, field('Name', title), field('Serves', servings), field('Total minutes', minutes)),
    h('h4', {}, `Ingredients (${(dr.ingredients || []).length})`), (dr.ingredients || []).length ? null : h('p', { class: 'muted small' }, 'Nothing was found. Add the ingredients below, or paste them above.'), rows, addRow,
    h('details', {}, h('summary', {}, 'Steps'), steps), h('div', { class: 'row' }, save, cancel));
}

// ---------- shopping list ----------

async function groceries(el) {
  const [g, w] = await Promise.all([api('/api/meals/groceries'), api('/api/meals/week?days=1')]);
  const copy = h('button', { class: 'btn small', onclick: async () => {
    const lines = g.categories.flatMap((c) => [`${c.label}:`, ...c.items.filter((i) => !i.checked).map((i) => `  [ ] ${i.quantity ? `${i.quantity} ` : ''}${i.name}`)]);
    try { await navigator.clipboard.writeText(lines.join('\n')); toast('Copied.'); } catch { toast('Copying is not allowed here.', 'error'); }
  } }, 'Copy the list');
  const name = h('input', { placeholder: 'Add something, e.g. paper towels' });
  const qty = h('input', { placeholder: 'How many (optional)' });
  const cat = h('select', {}, CATS.map(([v, t]) => h('option', { value: v }, t)));
  cat.value = 'other';
  const addBtn = h('button', { class: 'btn small primary', onclick: () => button(addBtn, async () => { const r = await act('meals_grocery_update', { add: [{ name: name.value, ...(qty.value ? { quantity: qty.value } : {}), category: cat.value }] }); if (r?.status === 'ok') reload(); }) }, 'Add');
  el.append(h('div', { class: 'row between' }, h('p', { class: 'muted small' }, g.mealsCovered.length ? `For ${g.mealsCovered.length} meal${g.mealsCovered.length === 1 ? '' : 's'} you will cook, ${g.from} to ${g.to}: ${g.mealsCovered.join(', ')}.` : `No cooked meals planned for ${g.from} to ${g.to}.`), copy));
  el.append(g.categories.length ? h('div', { class: 'grid' }, g.categories.map((c) => h('section', { class: 'card' }, h('h3', {}, `${catIcon(c.category)} ${c.label}`),
    h('ul', { class: 'list' }, c.items.map((i) => h('li', { class: 'row' }, h('label', { class: 'row ml-item' }, h('input', { type: 'checkbox', checked: i.checked, onchange: (e) => post('/api/meals/groceries/tick', { ids: i.ids, checked: e.target.checked }).then(() => e.target.closest('li').classList.toggle('ticked', e.target.checked)).catch((err) => { toast(err.message, 'error'); e.target.checked = !e.target.checked; }) }),
      h('span', {}, h('strong', {}, i.name), i.quantity ? ` · ${i.quantity}` : '', i.forMeals.length ? h('span', { class: 'muted small' }, ` for ${i.forMeals.join(', ')}`) : null)),
      i.addedByHand ? h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { const r = await act('meals_grocery_update', { remove: i.ids }); if (r?.status === 'ok') reload(); }) }, '✕') : null)))))) : card(null, empty('The shopping list is empty. Plan some meals with ingredients, or add things below.')));
  el.append(card('Add something by hand', h('div', { class: 'grid' }, field('Item', name), field('How many', qty), field('Aisle', cat)), addBtn, h('p', { class: 'muted small' }, 'Ticking items off is instant. Adding or removing asks you first. Nothing is ever ordered or bought.')));
}
const catIcon = (c) => ({ produce: '🥬', meat_fish: '🐟', dairy_eggs: '🥚', pantry: '🥫', frozen: '🧊', bakery: '🥖', drinks: '🥤', household: '🧻', other: '🛒' }[c] || '🛒');

// ---------- settings ----------

async function settings(el) {
  const s = await api('/api/meals/settings');
  const diet = h('textarea', { placeholder: 'One per line, e.g. vegetarian, low sodium' }); diet.value = s.diet.join('\n');
  const avoid = h('textarea', { placeholder: 'One per line, e.g. peanuts, shellfish, cilantro' }); avoid.value = s.avoid.join('\n');
  const time = h('input', { type: 'time', value: s.dinnerTime });
  const wk = h('input', { type: 'number', min: '10', max: '180', value: s.weeknightMinutes });
  const we = h('input', { type: 'number', min: '10', max: '300', value: s.weekendMinutes });
  const hh = h('textarea', { placeholder: 'One per line: name, relationship (optional)\\nRobin, spouse\\nSam, child' }); hh.value = s.household.map((m) => (m.relationship ? `${m.name}, ${m.relationship}` : m.name)).join('\n');
  const save = h('button', { class: 'btn primary', onclick: () => button(save, async () => {
    await post('/api/meals/settings', { diet: diet.value, avoid: avoid.value, dinnerTime: time.value, weeknightMinutes: wk.value, weekendMinutes: we.value, household: hh.value.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const [name, ...r] = l.split(','); return { name: name.trim(), relationship: r.join(',').trim() }; }) });
    toast('Saved.'); reload();
  }) }, 'Save meal settings');
  el.append(card('Who is at the table', h('p', { class: 'muted small' }, 'Used to size plans and quantities. Only the Meals agent reads this list.'), field('Household', hh)),
    card('Food', h('p', { class: 'muted small' }, 'Your own words. The Hub cannot check that a recipe or product is safe for an allergy, so it always reminds you to read labels.'), h('div', { class: 'grid' }, field('Diet', diet), field('Foods to avoid', avoid))),
    card('Evenings', h('div', { class: 'grid' }, field('Usual dinner time', time), field('Most minutes to cook on a weeknight', wk, 'A tighter evening always gets less.'), field('Most minutes to cook on a weekend', we))), save);
}
