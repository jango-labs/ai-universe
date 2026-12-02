import { h, card, empty, pill, levelPill, field, toast, when, modal } from '../lib.js';
import { api, post, act, button } from '../api.js';

const reload = () => window.dispatchEvent(new Event('hub-refresh'));
const TABS = [['today', 'Today'], ['things', 'Things'], ['jobs', 'Jobs'], ['chores', 'Chores'], ['deliveries', 'Deliveries'], ['people', 'Tradespeople'], ['history', 'History']];
const STATE = { overdue: ['Overdue', 'red'], soon: ['Coming up', 'amber'], later: ['Later', 'gray'], none: ['No date', 'gray'], today: ['Today', 'amber'] };
const statePill = (s) => pill(...(STATE[s] || [s, 'gray']));
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ok = (x) => x && (x.status === 'ok' || x.status === 'prepared');

/** The House page: the things you look after, their jobs, chores, deliveries and tradespeople. Records and reminders only: nothing is booked, bought or sent. */
export async function render(el, { tab }) {
  const cur = TABS.some((t) => t[0] === tab) ? tab : 'today';
  el.append(h('h1', {}, 'House'), h('p', { class: 'muted' }, 'What needs looking after at home, and when. Jobs that are coming due become reminders on your list (when you approve), so the Schedule agent can find time for them. It keeps records; it never books, buys or contacts anyone.'));
  el.append(h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([id, label]) => h('button', { class: id === cur ? 'on' : '', role: 'tab', onclick: () => { location.hash = `#/house/${id}`; } }, label))));
  const body = h('div', {});
  el.append(body);
  const d = await api('/api/home?days=45');
  await { today, things, jobs, chores, deliveries, people, history }[cur](body, d);
}

/** Tabs for the agent's own page under Agents. */
export function tabs() {
  return [{ id: 'overview', label: 'Overview', render: overview }, { id: 'permissions', label: 'Permissions', render: permissions }, { id: 'activity', label: 'Activity', render: activity }, { id: 'handshakes', label: 'Works with', render: handshakes }];
}

function overview(el, { agent, tools }) {
  el.append(h('p', {}, h('a', { class: 'btn primary', href: '#/house' }, 'Open House'), ' ', h('a', { class: 'btn', href: '#/chat' }, 'Talk to the Home agent')),
    h('div', { class: 'grid' },
      card('What it does', h('ul', {}, agent.responsibilities.map((r) => h('li', {}, r)))),
      card('What it will never do', h('ul', {}, agent.notResponsible.map((r) => h('li', {}, r)))),
      card('What it works with', h('p', {}, agent.relies), h('p', { class: 'muted small' }, `${tools.length} tools, all going through the Hub's safety checks. It can read your calendar and your Reminders list but changes only its own records and its own reminders.`))));
}

function permissions(el, { tools }) {
  el.append(card('Everything it can do', h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Action'), h('th', {}, 'What happens'))),
    h('tbody', {}, tools.filter((t) => t.name.startsWith('home_')).map((t) => h('tr', {}, h('td', {}, h('code', {}, t.name)), h('td', {}, levelPill(t.level), h('div', { class: 'muted small' }, t.description))))))));
}

function activity(el, { recent }) {
  const mine = recent.filter((r) => r.tool.startsWith('home_'));
  el.append(card('Recent home activity', mine.length ? h('ul', { class: 'list' }, mine.map((r) => h('li', {}, h('span', { class: 'muted small' }, when(r.at)), '  ', h('code', {}, r.tool), ' ', pill(r.result, r.result === 'success' ? 'green' : 'gray')))) : empty('Nothing yet.')));
}

async function handshakes(el, { agent, inbox }) {
  const eco = await api('/api/ecosystem');
  const mine = eco.handshakes.filter((x) => x.from === agent.id || x.to === agent.id);
  el.append(card('How it works with the other agents', h('ul', { class: 'list' }, mine.map((x) => h('li', {},
    h('div', { class: 'row between' }, h('strong', {}, x.label), pill(x.uses7d ? `${x.uses7d} this week` : 'not used this week', x.uses7d ? 'green' : 'gray')),
    h('div', { class: 'muted small' }, `${x.from} → ${x.to}: ${x.detail}`), x.lastSummary ? h('div', { class: 'small' }, `Last: ${x.lastSummary}`) : null)))),
  card('Left for this agent by others', inbox?.length ? h('ul', { class: 'list' }, inbox.map((m) => h('li', {}, h('strong', {}, m.subject), h('div', { class: 'muted small' }, `from ${m.from}, ${when(m.at)}`)))) : empty('Nothing waiting.')));
}

// ---------- small helpers ----------

function dateModal(title, label, initial, onPick, extra = []) {
  const input = h('input', { type: 'date', value: initial || '' });
  modal({ title, body: [field(label, input), ...extra.map((x) => x.node)], actions: [{ label: 'Cancel', run: () => {} }, { label: 'Save', kind: 'primary', run: async () => { try { await onPick(input.value, Object.fromEntries(extra.map((x) => [x.key, x.read()]))); } catch (e) { toast(e.message, 'error'); } } }] });
}

function jobRow(m, d) {
  const done = h('button', { class: 'btn small primary', onclick: () => {
    const cost = h('input', { type: 'number', min: '0', step: '0.01', placeholder: 'optional' });
    const who = h('select', {}, h('option', { value: '' }, 'I did it'), d.contractors.map((c) => h('option', { value: c.contractorId }, c.name)));
    if (m.contractor) { const c = d.contractors.find((x) => x.name === m.contractor); if (c) who.value = c.contractorId; }
    dateModal(`Done: ${m.title}`, 'Day it was done', d.today, async (day, x) => {
      const r = await act('home_maintenance_done', { jobId: m.jobId, doneOn: day || undefined, ...(x.cost ? { cost: Number(x.cost) } : {}), ...(x.who ? { contractorId: x.who } : {}) });
      if (ok(r)) reload();
    }, [{ key: 'who', node: field('Who did it', who), read: () => who.value }, { key: 'cost', node: field('Cost in dollars', cost), read: () => cost.value }]);
  } }, 'Done');
  const move = h('button', { class: 'btn small', onclick: () => dateModal(`Move: ${m.title}`, 'New due date', m.nextDue, async (day) => { const r = await act('home_maintenance_save', { jobId: m.jobId, nextDue: day }); if (ok(r)) reload(); }) }, 'Change date');
  const del = h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { const r = await act('home_maintenance_delete', { jobId: m.jobId }); if (ok(r)) reload(); }) }, 'Delete');
  return h('li', {},
    h('div', { class: 'row between' }, h('span', {}, h('strong', {}, m.title), m.item ? h('span', { class: 'muted' }, ` · ${m.item.name}`) : null, m.hard ? ' ' : null, m.hard ? pill('Important', 'amber') : null), statePill(m.state)),
    h('div', { class: 'muted small' }, `${m.rhythm} · ${m.nextDue ? `due ${m.nextDue}${m.daysUntilDue !== null ? ` (${m.daysUntilDue < 0 ? `${-m.daysUntilDue} days overdue` : m.daysUntilDue === 0 ? 'today' : `in ${m.daysUntilDue} days`})` : ''}` : 'no date'}${m.lastDone ? ` · last done ${m.lastDone}` : ''}${m.who === 'contractor' ? ' · a tradesperson does it' : ''}${m.supply ? ` · needs: ${m.supply}` : ''}`),
    h('div', { class: 'row' }, done, move, del, m.reminderOnYourList ? pill('On your reminders list', 'green') : null));
}

// ---------- today ----------

function today(el, d) {
  const o = d.overview;
  if (d.tasksWaiting) {
    const b = h('button', { class: 'btn primary', onclick: () => button(b, async () => { const r = await act('home_tasks_sync', {}); if (ok(r)) reload(); }) }, 'Put them on my reminders list');
    el.append(h('div', { class: 'banner blue' }, `${d.tasksWaiting} job${d.tasksWaiting === 1 ? ' is' : 's are'} coming due and not on your reminders list yet. `, b));
  }
  if (!o.counts.maintenanceJobs && !o.counts.chores && !o.counts.items) el.append(card(null, empty('Nothing here yet. Add the things you look after under "Things", then their jobs under "Jobs". Or tell the Home agent in Chat: "The furnace filter needs changing every three months."')));
  el.append(h('div', { class: 'grid' },
    card(`Overdue (${o.overdue.length})`, o.overdue.length ? h('ul', { class: 'list' }, o.overdue.map((m) => jobRow(m, d))) : empty('Nothing is overdue.')),
    card(`Coming up (${o.comingUp.length})`, o.comingUp.length ? h('ul', { class: 'list' }, o.comingUp.map((m) => jobRow(m, d))) : empty('Nothing in the next 45 days.')),
    card(`Chores due (${o.chores.length})`, o.chores.length ? h('ul', { class: 'list' }, o.chores.map((c) => choreRow(c, d))) : empty('No chores due.')),
    card(`Deliveries (${o.deliveries.length})`, o.deliveries.length ? h('ul', { class: 'list' }, o.deliveries.map((x) => deliveryRow(x))) : empty('None expected.'))));
  if (o.supplies.length) {
    const b = h('button', { class: 'btn small', onclick: () => button(b, async () => { const r = await post('/api/home/supplies/to-shopping-list', {}); toast(r.added ? `Added ${r.added} to your shopping list.` : r.note || 'Nothing to add.'); }) }, 'Add to my shopping list');
    el.append(card('Things to buy for upcoming jobs', h('ul', { class: 'list' }, o.supplies.map((s) => h('li', {}, h('strong', {}, s.supply), h('span', { class: 'muted' }, ` · for "${s.forJob}", due ${s.dueOn}`)))), h('p', {}, b), h('p', { class: 'muted small' }, 'They go on the Household part of the Meals shopping list. Nothing is ordered.')));
  }
}

// ---------- things ----------

function things(el, d) {
  const live = d.items.filter((i) => i.status === 'active');
  el.append(live.length ? h('div', { class: 'grid' }, live.map((i) => itemCard(i))) : card(null, empty('No items yet. Add the appliances, systems and parts of the house you look after.')));
  const name = h('input', { placeholder: 'e.g. Dishwasher' });
  const kind = h('select', {}, ['appliance', 'system', 'structure', 'outdoor', 'electronics', 'other'].map((k) => h('option', { value: k }, k)));
  const room = h('input', { placeholder: 'e.g. Kitchen' });
  const make = h('input', { placeholder: 'Make (optional)' });
  const model = h('input', { placeholder: 'Model (optional)' });
  const bought = h('input', { type: 'date' });
  const add = h('button', { class: 'btn primary', onclick: () => button(add, async () => {
    if (!name.value.trim()) throw new Error('Give it a name.');
    const r = await act('home_item_save', { name: name.value.trim(), kind: kind.value, ...(room.value ? { room: room.value } : {}), ...(make.value ? { make: make.value } : {}), ...(model.value ? { model: model.value } : {}), ...(bought.value ? { purchasedOn: bought.value } : {}) });
    if (ok(r)) reload();
  }) }, 'Add');
  el.append(card('Add something you look after', h('div', { class: 'row' }, field('Name', name), field('Kind', kind), field('Room', room)), h('div', { class: 'row' }, field('Make', make), field('Model', model), field('Bought on', bought)), add));
}

function itemCard(i) {
  const out = h('div', {});
  const open = h('button', { class: 'btn small', onclick: () => button(open, async () => {
    const x = await api(`/api/home/items/${i.itemId}`);
    out.replaceChildren(
      x.maintenance.length ? h('ul', { class: 'list' }, x.maintenance.map((m) => h('li', {}, h('strong', {}, m.title), h('span', { class: 'muted' }, ` · ${m.rhythm}, next ${m.nextDue || '–'}`)))) : h('p', { class: 'muted small' }, 'No jobs yet. Add them under "Jobs".'),
      h('h4', {}, 'Paperwork'),
      x.paperwork.length ? h('ul', { class: 'list' }, x.paperwork.map((p) => h('li', {}, h('strong', {}, p.title), h('span', { class: 'muted' }, ` · ${p.kind.replace(/_/g, ' ')}${p.expiresOn ? `, to ${p.expiresOn}` : ''}${p.files.length ? ` · ${p.files.length} file${p.files.length === 1 ? '' : 's'}` : ''}`)))) : h('p', { class: 'muted small' }, 'No warranty or manual on file. ', h('a', { href: '#/paperwork/records' }, 'Add one in Paperwork'), ' and link it to this item.'),
      h('h4', {}, 'What has been done'), x.history.length ? h('ul', { class: 'list' }, x.history.map((r) => h('li', {}, `${r.on}: ${r.what}`, h('span', { class: 'muted' }, ` · ${r.by}${r.cost !== null ? `, $${r.cost}` : ''}`)))) : h('p', { class: 'muted small' }, 'Nothing recorded yet.'));
  }) }, 'Open');
  const del = h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { const r = await act('home_item_delete', { itemId: i.itemId }); if (ok(r)) reload(); }) }, 'Delete');
  return h('section', { class: 'card' },
    h('div', { class: 'row between' }, h('strong', {}, i.name), pill(i.kind, 'gray')),
    h('p', { class: 'muted small' }, [i.room, [i.make, i.model].filter(Boolean).join(' '), i.ageYears !== null ? `${i.ageYears} years old` : null].filter(Boolean).join(' · ') || 'No details yet'),
    h('p', { class: 'small' }, i.nextJob ? `Next job: ${i.nextJob.title} (${i.nextJob.due || 'no date'})` : `${i.maintenanceJobs} jobs`),
    h('div', { class: 'row' }, open, del), out);
}

// ---------- jobs ----------

function cadencePicker() {
  const n = h('input', { type: 'number', min: '1', max: '120', value: '3', style: 'width:5rem' });
  const unit = h('select', {}, ['days', 'weeks', 'months', 'years'].map((u) => h('option', { value: u }, u)));
  unit.value = 'months';
  return { node: h('span', { class: 'row' }, 'Every ', n, unit), read: () => ({ every: Number(n.value), unit: unit.value }) };
}

function jobs(el, d) {
  const live = d.maintenance.filter((m) => m.active);
  el.append(live.length ? card(null, h('ul', { class: 'list' }, live.map((m) => jobRow(m, d)))) : card(null, empty('No jobs yet. Add one below, for example "Replace the HVAC filter" every 3 months.')));
  const title = h('input', { placeholder: 'e.g. Replace the HVAC filter' });
  const item = h('select', {}, h('option', { value: '' }, '(not for one item)'), d.items.filter((i) => i.status === 'active').map((i) => h('option', { value: i.itemId }, i.name)));
  const cad = cadencePicker();
  const last = h('input', { type: 'date' });
  const lead = h('input', { type: 'number', min: '0', max: '120', value: '7', style: 'width:5rem' });
  const who = h('select', {}, [['me', 'I do it'], ['contractor', 'A tradesperson does it'], ['either', 'Either']].map(([v, l]) => h('option', { value: v }, l)));
  const supply = h('input', { placeholder: 'e.g. 20x25x1 air filter (optional)' });
  const hard = h('input', { type: 'checkbox' });
  const add = h('button', { class: 'btn primary', onclick: () => button(add, async () => {
    if (!title.value.trim()) throw new Error('Give the job a name.');
    const r = await act('home_maintenance_save', { title: title.value.trim(), cadence: cad.read(), ...(item.value ? { itemId: item.value } : {}), ...(last.value ? { lastDoneOn: last.value } : {}), leadDays: Number(lead.value), who: who.value, hard: hard.checked, ...(supply.value ? { supply: supply.value } : {}) });
    if (ok(r)) reload();
  }) }, 'Add the job');
  el.append(card('Add a repeating job', h('div', { class: 'row' }, field('Job', title), field('For', item)), h('div', { class: 'row' }, field('How often', cad.node), field('Last done', last, 'Leave empty if you do not know; the first date is worked out from today.')),
    h('div', { class: 'row' }, field('Remind me this many days before', lead), field('Who', who), field('Needs buying', supply)), h('label', { class: 'row small' }, hard, ' Important (a safety or warranty matter if it slips)'), add));
}

// ---------- chores ----------

function choreRow(c, d) {
  const done = h('button', { class: 'btn small primary', onclick: (e) => button(e.target, async () => { const r = await act('home_chore_done', { choreId: c.choreId }); if (ok(r)) reload(); }) }, 'Done');
  const del = h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { const r = await act('home_chore_delete', { choreId: c.choreId }); if (ok(r)) reload(); }) }, 'Delete');
  return h('li', {}, h('div', { class: 'row between' }, h('span', {}, h('strong', {}, c.title), c.room ? h('span', { class: 'muted' }, ` · ${c.room}`) : null), statePill(c.state)),
    h('div', { class: 'muted small' }, `${c.rhythm}${c.assignedTo ? ` · ${c.assignedTo}` : ''} · next ${c.nextDue || '–'}${c.lastDone ? ` · last done ${c.lastDone}` : ''}`), h('div', { class: 'row' }, done, del));
}

function chores(el, d) {
  const live = d.chores.filter((c) => c.active);
  el.append(live.length ? card(null, h('ul', { class: 'list' }, live.map((c) => choreRow(c, d)))) : card(null, empty('No chores yet.')));
  const title = h('input', { placeholder: 'e.g. Take out the bins' });
  const mode = h('select', {}, h('option', { value: 'weekdays' }, 'On certain days'), h('option', { value: 'every' }, 'Every so often'));
  const days = DAYS.map((name, i) => ({ i, box: h('input', { type: 'checkbox' }), name }));
  const dayBox = h('span', { class: 'row small' }, days.map((x) => h('label', { class: 'row' }, x.box, x.name.slice(0, 3))));
  const cad = cadencePicker();
  const evBox = h('span', {}, cad.node);
  evBox.style.display = 'none';
  mode.onchange = () => { dayBox.style.display = mode.value === 'weekdays' ? '' : 'none'; evBox.style.display = mode.value === 'every' ? '' : 'none'; };
  const who = h('select', {}, h('option', { value: '' }, '(anyone)'), d.household.map((n) => h('option', { value: n }, n)));
  const remind = h('input', { type: 'checkbox' });
  const add = h('button', { class: 'btn primary', onclick: () => button(add, async () => {
    if (!title.value.trim()) throw new Error('Give the chore a name.');
    const cadence = mode.value === 'every' ? cad.read() : { weekdays: days.filter((x) => x.box.checked).map((x) => x.i) };
    if (mode.value === 'weekdays' && !cadence.weekdays.length) throw new Error('Choose at least one day.');
    const r = await act('home_chore_save', { title: title.value.trim(), cadence, ...(who.value ? { assignedTo: who.value } : {}), asTask: remind.checked });
    if (ok(r)) reload();
  }) }, 'Add the chore');
  el.append(card('Add a chore', !d.household.length ? h('p', { class: 'muted small' }, 'To give a chore to someone, add your household under Meals > Settings (the list is shared by every agent).') : null, h('div', { class: 'row' }, field('Chore', title), field('For', who)), h('div', { class: 'row' }, field('When', mode), dayBox, evBox), h('label', { class: 'row small' }, remind, ' Also remind me through Reminders'), add));
}

// ---------- deliveries ----------

function deliveryRow(x) {
  const set = (status) => (e) => button(e.target, async () => { const r = await act('home_delivery_save', { deliveryId: x.deliveryId, status }); if (ok(r)) reload(); });
  return h('li', {}, h('div', { class: 'row between' }, h('strong', {}, x.what), x.late ? pill('Late', 'red') : x.needsSomeone ? pill('Someone needs to be home', 'amber') : pill(x.status, x.status === 'expected' ? 'blue' : 'gray')),
    h('div', { class: 'muted small' }, `${x.carrier ? `${x.carrier} · ` : ''}${x.expectedOn ? `expected ${x.expectedOn}${x.expectedTo ? ` to ${x.expectedTo}` : ''}` : 'no date'}`),
    x.status === 'expected' ? h('div', { class: 'row' }, h('button', { class: 'btn small primary', onclick: set('arrived') }, 'It arrived'), h('button', { class: 'btn small', onclick: set('missed') }, 'Missed'), h('button', { class: 'btn small', onclick: set('cancelled') }, 'Cancelled')) : null);
}

async function deliveries(el, d) {
  const live = d.deliveries.filter((x) => x.status === 'expected');
  const past = d.deliveries.filter((x) => x.status !== 'expected');
  el.append(live.length ? card(null, h('ul', { class: 'list' }, live.map(deliveryRow))) : card(null, empty('No deliveries expected.')));
  const what = h('input', { placeholder: 'e.g. Air filters' });
  const carrier = h('input', { placeholder: 'Carrier or shop (optional)' });
  const on = h('input', { type: 'date' });
  const to = h('input', { type: 'date' });
  const need = h('input', { type: 'checkbox' });
  const add = h('button', { class: 'btn primary', onclick: () => button(add, async () => {
    if (!what.value.trim()) throw new Error('Say what is coming.');
    const r = await act('home_delivery_save', { what: what.value.trim(), ...(carrier.value ? { carrier: carrier.value } : {}), ...(on.value ? { expectedOn: on.value } : {}), ...(to.value ? { expectedTo: to.value } : {}), needsSomeone: need.checked });
    if (ok(r)) reload();
  }) }, 'Add');
  el.append(card('Note a delivery or a visit', h('div', { class: 'row' }, field('What', what), field('From', carrier)), h('div', { class: 'row' }, field('Expected on', on), field('Until (if a window)', to)), h('label', { class: 'row small' }, need, ' Someone needs to be home'), add, h('p', { class: 'muted small' }, 'Do not put tracking numbers here. Delivery emails found in your inbox appear in the Review Queue, and the Home agent can draft one from them.')));
  if (past.length) el.append(h('details', {}, h('summary', {}, `Earlier (${past.length})`), card(null, h('ul', { class: 'list' }, past.map((x) => h('li', {}, `${x.what} · ${x.status}${x.expectedOn ? ` · ${x.expectedOn}` : ''}`))))));
}

// ---------- tradespeople ----------

function people(el, d) {
  el.append(d.contractors.length ? h('div', { class: 'grid' }, d.contractors.map((c) => h('section', { class: 'card' },
    h('div', { class: 'row between' }, h('strong', {}, c.name), c.rating ? pill('★'.repeat(c.rating), 'gray') : null),
    h('p', { class: 'muted small' }, [c.trade, c.phone, c.email].filter(Boolean).join(' · ') || 'No details'),
    h('p', { class: 'small' }, c.jobsDone ? `${c.jobsDone} job${c.jobsDone === 1 ? '' : 's'} · last used ${c.lastUsed}${c.lastJob ? ` (${c.lastJob})` : ''}` : 'Not used yet'),
    c.notes ? h('p', { class: 'small muted' }, c.notes) : null,
    h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { const r = await act('home_contractor_delete', { contractorId: c.contractorId }); if (ok(r)) reload(); }) }, 'Delete')))) : card(null, empty('No tradespeople yet.')));
  const name = h('input', { placeholder: 'e.g. Ace Plumbing' });
  const trade = h('input', { placeholder: 'e.g. plumber' });
  const phone = h('input', { placeholder: 'Phone' });
  const email = h('input', { placeholder: 'Email' });
  const rating = h('select', {}, h('option', { value: '' }, '(no rating)'), [1, 2, 3, 4, 5].map((n) => h('option', { value: n }, '★'.repeat(n))));
  const add = h('button', { class: 'btn primary', onclick: () => button(add, async () => {
    if (!name.value.trim()) throw new Error('Give them a name.');
    const r = await act('home_contractor_save', { name: name.value.trim(), ...(trade.value ? { trade: trade.value } : {}), ...(phone.value ? { phone: phone.value } : {}), ...(email.value ? { email: email.value } : {}), ...(rating.value ? { rating: Number(rating.value) } : {}) });
    if (ok(r)) reload();
  }) }, 'Add');
  el.append(card('Add a tradesperson', h('div', { class: 'row' }, field('Name', name), field('What they do', trade)), h('div', { class: 'row' }, field('Phone', phone), field('Email', email), field('Your rating', rating)), add, h('p', { class: 'muted small' }, 'This only keeps their details. The Hub never contacts anyone.')));
}

// ---------- history ----------

function history(el, d) {
  el.append(card('What has been done', d.history.length ? h('table', {}, h('thead', {}, h('tr', {}, ['Date', 'What', 'Thing', 'Who', 'Cost'].map((t) => h('th', {}, t)))),
    h('tbody', {}, d.history.map((r) => h('tr', {}, h('td', {}, r.on), h('td', {}, r.what), h('td', {}, r.item || ''), h('td', {}, r.by || ''), h('td', {}, r.cost !== null ? `$${r.cost}` : ''))))) : empty('Nothing recorded yet. Marking a job as done, or ticking its reminder off, records it here.')));
}
