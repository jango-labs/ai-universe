import { h, card, empty, pill, levelPill, field, toast, when, modal } from '../lib.js';
import { api, act, button } from '../api.js';

const reload = () => window.dispatchEvent(new Event('hub-refresh'));
const TABS = [['searches', 'Searches'], ['bought', 'Bought']];
const STATUS = { researching: ['Researching', 'blue'], decided: ['Decided', 'green'], bought: ['Bought', 'gray'], dropped: ['Dropped', 'gray'], someday: ['Someday', 'gray'] };
const CAND = { considering: ['Considering', 'gray'], preferred: ['Favourite', 'green'], rejected: ['Rejected', 'red'], chosen: ['Chosen', 'green'] };
const ok = (x) => x && (x.status === 'ok' || x.status === 'prepared');
const usd = (n) => (n === null || n === undefined ? '–' : `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/** The Purchases page: what you are researching to buy, how the products compare, and what you bought. It never buys, orders or pays. */
export async function render(el, { tab }) {
  const cur = TABS.some((t) => t[0] === tab) ? tab : 'searches';
  el.append(h('h1', {}, 'Purchases'), h('p', { class: 'muted' }, 'Your research on things you may buy: the products you considered, their prices (and when you saw them), what you rejected and why, what you chose and what you bought. It keeps notes; it never buys, orders or pays, and it has no live prices.'));
  el.append(h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([id, label]) => h('button', { class: id === cur ? 'on' : '', role: 'tab', onclick: () => { location.hash = `#/purchases/${id}`; } }, label))));
  const body = h('div', {});
  el.append(body);
  const d = await api('/api/purchases');
  await { searches, bought }[cur](body, d);
}

export function tabs() {
  return [{ id: 'overview', label: 'Overview', render: overview }, { id: 'permissions', label: 'Permissions', render: permissions }, { id: 'activity', label: 'Activity', render: activity }, { id: 'handshakes', label: 'Works with', render: handshakes }];
}
function overview(el, { agent, tools }) {
  el.append(h('p', {}, h('a', { class: 'btn primary', href: '#/purchases' }, 'Open Purchases'), ' ', h('a', { class: 'btn', href: '#/chat' }, 'Talk to the Purchases agent')),
    h('div', { class: 'grid' }, card('What it does', h('ul', {}, agent.responsibilities.map((r) => h('li', {}, r)))), card('What it will never do', h('ul', {}, agent.notResponsible.map((r) => h('li', {}, r)))),
      card('What it works with', h('p', {}, agent.relies), h('p', { class: 'muted small' }, `${tools.length} tools, all going through the Hub's safety checks.`))));
}
function permissions(el, { tools }) {
  el.append(card('Everything it can do', h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Action'), h('th', {}, 'What happens'))),
    h('tbody', {}, tools.filter((t) => t.name.startsWith('purchases_')).map((t) => h('tr', {}, h('td', {}, h('code', {}, t.name)), h('td', {}, levelPill(t.level), h('div', { class: 'muted small' }, t.description))))))));
}
function activity(el, { recent }) {
  const mine = recent.filter((r) => r.tool.startsWith('purchases_'));
  el.append(card('Recent purchase activity', mine.length ? h('ul', { class: 'list' }, mine.map((r) => h('li', {}, h('span', { class: 'muted small' }, when(r.at)), '  ', h('code', {}, r.tool), ' ', pill(r.result, r.result === 'success' ? 'green' : 'gray')))) : empty('Nothing yet.')));
}
async function handshakes(el, { agent, inbox }) {
  const eco = await api('/api/ecosystem');
  const mine = eco.handshakes.filter((x) => x.from === agent.id || x.to === agent.id);
  el.append(card('How it works with the other agents', h('ul', { class: 'list' }, mine.map((x) => h('li', {}, h('div', { class: 'row between' }, h('strong', {}, x.label), pill(x.uses7d ? `${x.uses7d} this week` : 'not used this week', x.uses7d ? 'green' : 'gray')),
    h('div', { class: 'muted small' }, `${x.from} → ${x.to}: ${x.detail}`), x.lastSummary ? h('div', { class: 'small' }, `Last: ${x.lastSummary}`) : null)))),
  card('Left for this agent by others', inbox?.length ? h('ul', { class: 'list' }, inbox.map((m) => h('li', {}, h('strong', {}, m.subject), h('div', { class: 'muted small' }, `from ${m.from}, ${when(m.at)}`)))) : empty('Nothing waiting.')));
}

// ---------- searches ----------

function reasonModal(title, label, onSave) {
  const input = h('textarea', { rows: '3', placeholder: 'In a sentence or two' });
  modal({ title, body: [field(label, input)], actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', run: async () => { try { if (!input.value.trim()) throw new Error('Please give a reason.'); await onSave(input.value.trim()); } catch (e) { toast(e.message, 'error'); } } }] });
}

function candidateCard(c, s) {
  const act1 = (tool, args) => (e) => button(e.target, async () => { const r = await act(tool, args); if (ok(r)) reload(); });
  const price = h('button', { class: 'btn small', onclick: () => {
    const p = h('input', { type: 'number', min: '0', step: '0.01' }); const dealer = h('input', { placeholder: 'Where (optional)' }); const day = h('input', { type: 'date' });
    modal({ title: `Price seen: ${c.name}`, body: [field('Price in dollars', p), field('Where', dealer), field('The day you saw it', day, 'Leave empty for today.')], actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', run: async () => { try { if (!p.value) throw new Error('Give the price.'); const r = await act('purchases_price_note', { candidateId: c.candidateId, price: Number(p.value), ...(dealer.value ? { dealer: dealer.value } : {}), ...(day.value ? { seenOn: day.value } : {}) }); if (ok(r)) reload(); } catch (e) { toast(e.message, 'error'); } } }] });
  } }, 'Note a price');
  const reject = h('button', { class: 'btn small', onclick: () => reasonModal(`Rule out ${c.name}`, 'Why?', async (why) => { const r = await act('purchases_candidate_save', { candidateId: c.candidateId, status: 'rejected', rejectReason: why }); if (ok(r)) reload(); }) }, 'Rule out');
  const choose = h('button', { class: 'btn small primary', onclick: () => reasonModal(`Choose ${c.name}`, 'Why this one?', async (why) => { const r = await act('purchases_decide', { projectId: s.projectId, candidateId: c.candidateId, reason: why }); if (ok(r)) reload(); }) }, 'Choose this one');
  const fav = c.status === 'preferred' ? h('button', { class: 'btn small', onclick: act1('purchases_candidate_save', { candidateId: c.candidateId, status: 'considering' }) }, 'Not my favourite') : c.status === 'considering' ? h('button', { class: 'btn small', onclick: act1('purchases_candidate_save', { candidateId: c.candidateId, status: 'preferred' }) }, 'Make favourite') : null;
  const del = h('button', { class: 'btn small danger', onclick: act1('purchases_candidate_delete', { candidateId: c.candidateId }) }, 'Delete');
  const specs = Object.entries(c.specs || {});
  return h('section', { class: 'card' },
    h('div', { class: 'row between' }, h('strong', {}, c.name), pill(...(CAND[c.status] || [c.status, 'gray']))),
    h('p', { class: 'small' }, h('strong', {}, usd(c.price)), c.priceSeenOn ? h('span', { class: 'muted' }, ` seen ${c.priceSeenOn}${c.dealer ? ` at ${c.dealer}` : ''}`) : null, c.priceMayBeOutOfDate ? ' ' : null, c.priceMayBeOutOfDate ? pill(`${c.priceAgeDays} days old`, 'amber') : null, c.vsBudget ? h('span', { class: 'muted' }, ` · ${c.vsBudget}`) : null),
    specs.length ? h('p', { class: 'muted small' }, specs.map(([k, v]) => `${k}: ${v}`).join(' · ')) : null,
    c.pros.length ? h('p', { class: 'small' }, `+ ${c.pros.join('; ')}`) : null, c.cons.length ? h('p', { class: 'small' }, `– ${c.cons.join('; ')}`) : null,
    c.rejectedBecause ? h('p', { class: 'small' }, `Ruled out because: ${c.rejectedBecause}`) : null, c.reviews ? h('p', { class: 'muted small' }, `Reviews: ${c.reviews}`) : null,
    c.link ? h('p', { class: 'small' }, h('a', { href: c.link, target: '_blank', rel: 'noopener noreferrer' }, 'Link you kept')) : null,
    c.status !== 'rejected' ? h('div', { class: 'row' }, price, fav, c.status !== 'chosen' ? choose : null, reject, del) : h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: act1('purchases_candidate_save', { candidateId: c.candidateId, status: 'considering' }) }, 'Reconsider'), del));
}

function compareTable(s) {
  const cmp = s.comparison;
  if (!cmp || cmp.products.length < 2) return null;
  return h('div', { style: 'overflow-x:auto' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, ''), cmp.products.map((p) => h('th', {}, p)))),
    h('tbody', {}, cmp.rows.filter((r) => r.values.some((v) => v)).map((r) => h('tr', {}, h('td', {}, h('strong', {}, r.fact)), r.values.map((v) => h('td', {}, v || '–')))))), h('p', { class: 'muted small' }, cmp.note));
}

function boughtModal(s) {
  const cands = s.candidates.filter((c) => c.status !== 'rejected');
  const pick = h('select', {}, h('option', { value: '' }, '(something else)'), cands.map((c) => h('option', { value: c.candidateId }, c.name)));
  const fav = cands.find((c) => c.status === 'chosen') || cands.find((c) => c.status === 'preferred');
  if (fav) pick.value = fav.candidateId;
  const name = h('input', { placeholder: 'Only if it is not in the list' });
  const price = h('input', { type: 'number', min: '0', step: '0.01', placeholder: 'What you paid' });
  const dealer = h('input', { placeholder: 'Where (optional)' });
  const day = h('input', { type: 'date' });
  const warranty = h('input', { type: 'number', min: '1', max: '600', placeholder: 'months', style: 'width:6rem' });
  const ret = h('input', { type: 'number', min: '1', max: '365', placeholder: 'days', style: 'width:6rem' });
  const toHome = h('input', { type: 'checkbox' });
  const room = h('input', { placeholder: 'Room (optional)' });
  const mkW = h('input', { type: 'checkbox' });
  const mkR = h('input', { type: 'checkbox' });
  modal({ title: `I bought it: ${s.title}`, body: [h('p', { class: 'muted' }, 'You buy it yourself. This only records it. Everything you tick below is shown in one approval and can be undone together.'),
    field('Which product', pick), field('Name', name), h('div', { class: 'row' }, field('Price paid (dollars)', price), field('Where', dealer), field('Day bought', day)),
    h('div', { class: 'row' }, field('Warranty length', warranty), field('Days to return it', ret)),
    h('label', { class: 'row small' }, toHome, ' Add it to the things I look after at home ', room), h('label', { class: 'row small' }, mkW, ' Add its warranty to Personal Admin (needs the warranty length)'), h('label', { class: 'row small' }, mkR, ' Remind me of the last day to return it (needs the days)')],
  actions: [{ label: 'Cancel' }, { label: 'Review', kind: 'primary', run: async () => { try {
    if (!pick.value && !name.value.trim()) throw new Error('Choose the product or type its name.');
    const r = await act('purchases_bought', { projectId: s.projectId, ...(pick.value ? { candidateId: pick.value } : { name: name.value.trim() }), ...(price.value ? { price: Number(price.value) } : {}), ...(dealer.value ? { dealer: dealer.value } : {}), ...(day.value ? { boughtOn: day.value } : {}),
      ...(warranty.value ? { warrantyMonths: Number(warranty.value) } : {}), ...(ret.value ? { returnDays: Number(ret.value) } : {}), addToHome: toHome.checked, ...(room.value ? { homeRoom: room.value } : {}), warranty: mkW.checked, returnReminder: mkR.checked });
    if (ok(r)) reload();
  } catch (e) { toast(e.message, 'error'); } } }] });
}

function addCandidate(s) {
  const name = h('input', { placeholder: 'e.g. Sony FE 70-200mm f/2.8 GM II' });
  const price = h('input', { type: 'number', min: '0', step: '0.01' });
  const dealer = h('input', { placeholder: 'Where you saw that price' });
  const specs = h('textarea', { rows: '3', placeholder: 'One per line: name: value\nweight: 1045 g' });
  const pros = h('input', { placeholder: 'Pros, separated by semicolons' });
  const cons = h('input', { placeholder: 'Cons, separated by semicolons' });
  const link = h('input', { placeholder: 'Link (kept for you, never opened)' });
  const add = h('button', { class: 'btn primary small', onclick: () => button(add, async () => {
    if (!name.value.trim()) throw new Error('Give the product a name.');
    const sp = Object.fromEntries(specs.value.split('\n').map((l) => l.split(/:(.+)/).map((x) => x && x.trim())).filter(([k, v]) => k && v));
    const split = (v) => v.split(';').map((x) => x.trim()).filter(Boolean);
    const r = await act('purchases_candidate_save', { projectId: s.projectId, name: name.value.trim(), ...(price.value ? { price: Number(price.value) } : {}), ...(dealer.value ? { dealer: dealer.value } : {}), ...(Object.keys(sp).length ? { specs: sp } : {}), ...(pros.value ? { pros: split(pros.value) } : {}), ...(cons.value ? { cons: split(cons.value) } : {}), ...(link.value ? { url: link.value } : {}) });
    if (ok(r)) reload();
  }) }, 'Add the product');
  return h('details', {}, h('summary', {}, 'Add a product to this search'), h('div', { class: 'row' }, field('Product', name), field('Price seen (dollars)', price), field('Where', dealer)), field('Specs', specs), h('div', { class: 'row' }, field('Pros', pros), field('Cons', cons)), field('Link', link), add);
}

function searchCard(s) {
  const open = s.status === 'researching' || s.status === 'decided';
  const set = (status) => (e) => button(e.target, async () => { const r = await act('purchases_project_save', { projectId: s.projectId, status }); if (ok(r)) reload(); });
  const del = h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { const r = await act('purchases_project_delete', { projectId: s.projectId }); if (ok(r)) reload(); }) }, 'Delete');
  const budget = h('button', { class: 'btn small', onclick: () => { const b = h('input', { type: 'number', min: '0', step: '1', value: s.budget ?? '' }); const t = h('input', { type: 'date', value: s.targetDate || '' });
    modal({ title: `Budget and date: ${s.title}`, body: [field('Most you want to spend (dollars)', b), field('Decide or buy by', t)], actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', run: async () => { try { const r = await act('purchases_project_save', { projectId: s.projectId, ...(b.value ? { budget: Number(b.value) } : {}), ...(t.value ? { targetDate: t.value } : {}) }); if (ok(r)) reload(); } catch (e) { toast(e.message, 'error'); } } }] }); } }, 'Budget and date');
  const head = h('div', { class: 'row between' }, h('strong', {}, s.title), pill(...(STATUS[s.status] || [s.status, 'gray'])));
  const line = h('p', { class: 'muted small' }, [s.category.replace(/_/g, ' '), s.budget !== null ? `budget ${usd(s.budget)}` : null, s.targetDate ? `by ${s.targetDate}${s.daysToTarget !== null ? ` (${s.daysToTarget < 0 ? `${-s.daysToTarget} days ago` : `in ${s.daysToTarget} days`})` : ''}` : null, `${s.considering} in the running, ${s.rejected} ruled out`].filter(Boolean).join(' · '));
  const fav = s.decision ? h('p', { class: 'small' }, h('strong', {}, 'Decided: '), (s.candidates.find((c) => c.candidateId === s.decision.candidateId) || {}).name || '', ` — ${s.decision.reason} (${s.decision.on})`) : s.favourite ? h('p', { class: 'small' }, h('strong', {}, 'Favourite so far: '), `${s.favourite.name}${s.favourite.price !== null ? ` at ${usd(s.favourite.price)}` : ''}`) : null;
  if (!open) return h('section', { class: 'card' }, head, line, fav, h('div', { class: 'row' }, s.status !== 'bought' ? h('button', { class: 'btn small', onclick: set('researching') }, 'Reopen') : null, del));
  const body = h('div', {}, compareTable(s), h('div', { class: 'grid' }, s.candidates.map((c) => candidateCard(c, s))), addCandidate(s));
  const more = h('details', {}, h('summary', {}, `Products (${s.candidates.length})`), body);
  return h('section', { class: 'card' }, head, line, s.notes ? h('p', { class: 'small' }, s.notes) : null, fav, h('div', { class: 'row' }, h('button', { class: 'btn small primary', onclick: () => boughtModal(s) }, 'I bought it'), budget, s.status === 'researching' ? h('button', { class: 'btn small', onclick: set('someday') }, 'Someday') : null, h('button', { class: 'btn small', onclick: set('dropped') }, 'Drop it'), del), more);
}

function searches(el, d) {
  const live = d.searches.filter((s) => ['researching', 'decided', 'someday'].includes(s.status));
  const closed = d.searches.filter((s) => ['bought', 'dropped'].includes(s.status));
  el.append(live.length ? h('div', { class: 'grid' }, live.map(searchCard)) : card(null, empty('No searches yet. Add what you are thinking of buying below, or tell the Purchases agent in Chat: "I am thinking of buying a telephoto lens, budget $2,500."')));
  const title = h('input', { placeholder: 'e.g. Telephoto lens' });
  const cat = h('select', {}, d.categories.map((k) => h('option', { value: k }, k.replace(/_/g, ' '))));
  const budget = h('input', { type: 'number', min: '0', step: '1', placeholder: 'optional' });
  const by = h('input', { type: 'date' });
  const notes = h('input', { placeholder: 'What it is for, what matters (optional)' });
  const add = h('button', { class: 'btn primary', onclick: () => button(add, async () => {
    if (!title.value.trim()) throw new Error('Say what you are looking for.');
    const r = await act('purchases_project_save', { title: title.value.trim(), category: cat.value, ...(budget.value ? { budget: Number(budget.value) } : {}), ...(by.value ? { targetDate: by.value } : {}), ...(notes.value ? { notes: notes.value } : {}) });
    if (ok(r)) reload();
  }) }, 'Start the search');
  el.append(card('Start researching something', h('div', { class: 'row' }, field('What', title), field('Kind', cat), field('Budget (dollars)', budget), field('Decide by', by)), field('Notes', notes), add));
  if (closed.length) el.append(h('details', {}, h('summary', {}, `Finished searches (${closed.length})`), h('div', { class: 'grid' }, closed.map(searchCard))));
}

// ---------- bought ----------

function bought(el, d) {
  el.append(d.purchases.length ? card('What you bought', h('ul', { class: 'list' }, d.purchases.map((p) => h('li', {},
    h('div', { class: 'row between' }, h('strong', {}, p.name), h('span', {}, usd(p.price))),
    h('div', { class: 'muted small' }, [p.boughtOn, p.dealer, p.warrantyMonths ? `${p.warrantyMonths}-month warranty` : null, p.returnWindow ? `return window: ${p.returnWindow}` : null].filter(Boolean).join(' · ')),
    h('div', { class: 'row small' }, p.atHome ? h('a', { href: '#/house/things' }, `At home: ${p.atHome.name}`) : null, p.warrantyRecord ? h('a', { href: '#/paperwork/records' }, `Warranty record${p.warrantyRecord.runsOutOn ? ` to ${p.warrantyRecord.runsOutOn}` : ''}`) : null,
      h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { const r = await act('purchases_delete', { purchaseId: p.purchaseId }); if (ok(r)) reload(); }) }, 'Delete'))))))
    : card(null, empty('Nothing recorded yet. When you buy something, press "I bought it" on its search, or tell the Purchases agent in Chat.')));
}
