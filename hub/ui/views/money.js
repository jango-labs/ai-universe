import { h, card, empty, pill, levelPill, field, toast, when, modal } from '../lib.js';
import { api, post, act, button } from '../api.js';

const reload = () => window.dispatchEvent(new Event('hub-refresh'));
const TABS = [['today', 'Today'], ['bills', 'Bills'], ['spending', 'Spending'], ['budgets', 'Budgets'], ['commitments', 'Commitments'], ['privacy', 'Privacy']];
const STATE = { overdue: ['Overdue', 'red'], soon: ['Due soon', 'amber'], later: ['Later', 'gray'], none: ['No date', 'gray'], inactive: ['Paused', 'gray'] };
const ok = (x) => x && (x.status === 'ok' || x.status === 'prepared');
const usd = (n) => (n === null || n === undefined ? '–' : `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const label = (s) => s.replace(/_/g, ' ');

/** The Money page: your own view of bills, spending, budgets and commitments. It records and adds up; it never moves money, pays or advises. */
export async function render(el, { tab }) {
  const cur = TABS.some((t) => t[0] === tab) ? tab : 'today';
  el.append(h('h1', {}, 'Money'), h('p', { class: 'muted' }, 'Bills, what you spent, budgets and commitments, in one private place. It keeps the records you give it, watches the dates and adds things up. It never moves money, pays anything or gives advice, and the cloud AI cannot see any of it unless you allow that under Privacy.'));
  el.append(h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([id, l]) => h('button', { class: id === cur ? 'on' : '', role: 'tab', onclick: () => { location.hash = `#/money/${id}`; } }, l))));
  const body = h('div', {});
  el.append(body);
  const d = await api('/api/finance');
  await { today, bills, spending, budgets, commitments, privacy }[cur](body, d);
}

export function tabs() {
  return [{ id: 'overview', label: 'Overview', render: overview }, { id: 'permissions', label: 'Permissions', render: permissions }, { id: 'activity', label: 'Activity', render: activity }, { id: 'handshakes', label: 'Works with', render: handshakes }];
}
function overview(el, { agent, tools }) {
  el.append(h('p', {}, h('a', { class: 'btn primary', href: '#/money' }, 'Open Money'), ' ', h('a', { class: 'btn', href: '#/chat' }, 'Talk to the Money agent')),
    h('div', { class: 'grid' }, card('What it does', h('ul', {}, agent.responsibilities.map((r) => h('li', {}, r)))), card('What it will never do', h('ul', {}, agent.notResponsible.map((r) => h('li', {}, r)))),
      card('What it works with', h('p', {}, agent.relies), h('p', { class: 'muted small' }, `${tools.length} tools, all going through the Hub's safety checks and all refused for the cloud AI until you allow it. The activity log records that something was done, never a name or an amount.`))));
}
function permissions(el, { tools }) {
  el.append(card('Everything it can do', h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Action'), h('th', {}, 'What happens'))),
    h('tbody', {}, tools.filter((t) => t.name.startsWith('finance_')).map((t) => h('tr', {}, h('td', {}, h('code', {}, t.name)), h('td', {}, levelPill(t.level), h('div', { class: 'muted small' }, t.description))))))));
}
function activity(el, { recent }) {
  const mine = recent.filter((r) => r.tool.startsWith('finance_'));
  el.append(card('Recent money activity', h('p', { class: 'muted small' }, 'This list says what was done, never a name or an amount.'), mine.length ? h('ul', { class: 'list' }, mine.map((r) => h('li', {}, h('span', { class: 'muted small' }, when(r.at)), '  ', h('code', {}, r.tool), ' ', pill(r.result, r.result === 'success' ? 'green' : 'gray')))) : empty('Nothing yet.')));
}
async function handshakes(el, { agent, inbox }) {
  const eco = await api('/api/ecosystem');
  const mine = eco.handshakes.filter((x) => x.from === agent.id || x.to === agent.id);
  el.append(card('How it works with the other agents', h('ul', { class: 'list' }, mine.map((x) => h('li', {}, h('div', { class: 'row between' }, h('strong', {}, x.label), pill(x.uses7d ? `${x.uses7d} this week` : 'not used this week', x.uses7d ? 'green' : 'gray')),
    h('div', { class: 'muted small' }, `${x.from} → ${x.to}: ${x.detail}`), x.lastSummary ? h('div', { class: 'small' }, `Last: ${x.lastSummary}`) : null)))),
  card('Left for this agent by others', inbox?.length ? h('ul', { class: 'list' }, inbox.map((m) => h('li', {}, h('strong', {}, m.subject), h('div', { class: 'muted small' }, `from ${m.from}, ${when(m.at)}`)))) : empty('Nothing waiting.')));
}

// ---------- today ----------

function billRow(b) {
  const paid = h('button', { class: 'btn small primary', onclick: () => {
    const day = h('input', { type: 'date' }); const amt = h('input', { type: 'number', min: '0', step: '0.01', placeholder: b.amount !== null ? `usually ${usd(b.amount)}` : 'what you paid' });
    modal({ title: `You paid: ${b.name}`, body: [h('p', { class: 'muted' }, 'You pay it yourself. This only records it and moves the next date on.'), field('Day paid', day, 'Leave empty for today.'), field('Amount (dollars)', amt, 'Leave empty for the usual amount.')],
      actions: [{ label: 'Cancel' }, { label: 'Record it', kind: 'primary', run: async () => { try { const r = await act('finance_bill_paid', { billId: b.billId, ...(day.value ? { paidOn: day.value } : {}), ...(amt.value ? { amount: Number(amt.value) } : {}) }); if (ok(r)) reload(); } catch (e) { toast(e.message, 'error'); } } }] });
  } }, 'I paid it');
  const move = h('button', { class: 'btn small', onclick: () => { const day = h('input', { type: 'date', value: b.nextDue || '' }); modal({ title: `Next due date: ${b.name}`, body: [field('Next due', day)], actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', run: async () => { try { const r = await act('finance_bill_save', { billId: b.billId, nextDue: day.value }); if (ok(r)) reload(); } catch (e) { toast(e.message, 'error'); } } }] }); } }, 'Change date');
  const del = h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { const r = await act('finance_bill_delete', { billId: b.billId }); if (ok(r)) reload(); }) }, 'Delete');
  return h('li', {}, h('div', { class: 'row between' }, h('span', {}, h('strong', {}, b.name), h('span', { class: 'muted' }, ` · ${label(b.category)}`), b.autopay ? ' ' : null, b.autopay ? pill('Pays itself', 'gray') : null), pill(...(STATE[b.state] || [b.state, 'gray']))),
    h('div', { class: 'muted small' }, `${usd(b.amount)} ${b.cycle} · ${b.nextDue ? `due ${b.nextDue}${b.daysUntilDue !== null ? ` (${b.daysUntilDue < 0 ? `${-b.daysUntilDue} days overdue` : b.daysUntilDue === 0 ? 'today' : `in ${b.daysUntilDue} days`})` : ''}` : 'no date'}${b.lastPaidOn ? ` · last paid ${b.lastPaidOn}` : ''}`),
    h('div', { class: 'row' }, b.status === 'active' ? paid : null, move, del, b.reminderOnYourList ? pill('On your reminders list', 'green') : null));
}

function today(el, d) {
  const o = d.overview;
  if (o.tasksWaiting) {
    const b = h('button', { class: 'btn primary', onclick: () => button(b, async () => { const r = await act('finance_tasks_sync', {}); if (ok(r)) reload(); }) }, 'Put them on my reminders list');
    el.append(h('div', { class: 'banner blue' }, `${o.tasksWaiting} bill${o.tasksWaiting === 1 ? ' is' : 's are'} coming due and not on your reminders list yet. (The reminder shows the bill's name and date, never an amount.) `, b));
  }
  if (!d.bills.length && !d.expenses.length && !d.budgets.length) el.append(card(null, empty('Nothing here yet. Add your recurring bills under "Bills", set budgets under "Budgets", and record what you spend under "Spending".')));
  const up = d.upcoming;
  el.append(h('div', { class: 'grid' },
    card(`Coming out in the next 30 days: ${usd(up.knownTotal)}`, up.items.length ? h('table', {}, h('tbody', {}, up.items.map((i) => h('tr', {}, h('td', {}, i.date), h('td', {}, i.what, i.autopay ? h('span', { class: 'muted' }, ' (pays itself)') : null, h('div', { class: 'muted small' }, i.source)), h('td', { style: 'text-align:right' }, usd(i.amount)))))) : empty('Nothing known.'), h('p', { class: 'muted small' }, up.note)),
    card(`Overdue (${o.bills.overdue.length})`, o.bills.overdue.length ? h('ul', { class: 'list' }, o.bills.overdue.map(billRow)) : empty('Nothing is overdue.')),
    card(`Due soon (${o.bills.soon.length})`, o.bills.soon.length ? h('ul', { class: 'list' }, o.bills.soon.map(billRow)) : empty('Nothing due in the next few days.')),
    card(`This month: ${usd(d.spending.totalSpent)} recorded`, spendingTable(d.spending))));
  if (d.unloggedPurchases.length) el.append(card('Purchases not yet counted as spending', h('ul', { class: 'list' }, d.unloggedPurchases.map((p) => h('li', { class: 'row between' }, h('span', {}, `${p.name} · ${p.boughtOn} · ${usd(p.price)}`),
    h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { const r = await act('finance_expense_add', { amount: p.price, spentOn: p.boughtOn, category: 'shopping', shop: undefined, purchaseId: p.purchaseId }); if (ok(r)) reload(); }) }, 'Count it as spending'))))));
}

function spendingTable(s) {
  if (!s.byCategory.length && !s.categoryBudgetsWithNoSpend.length) return empty('No expenses recorded this month.');
  return h('div', {}, h('table', {}, h('tbody', {}, [...s.byCategory, ...s.categoryBudgetsWithNoSpend.map((x) => ({ ...x, left: x.budget }))].map((c) => h('tr', {}, h('td', {}, label(c.category)), h('td', { style: 'text-align:right' }, usd(c.spent)), h('td', { class: 'muted small', style: 'text-align:right' }, c.budget !== undefined ? `${c.left >= 0 ? `${usd(c.left)} left of ${usd(c.budget)}` : `${usd(-c.left)} over ${usd(c.budget)}`}` : ''))))),
    s.overallBudget !== undefined ? h('p', { class: 'small' }, `Overall: ${usd(s.totalSpent)} of ${usd(s.overallBudget)} (${s.overallLeft >= 0 ? `${usd(s.overallLeft)} left` : `${usd(-s.overallLeft)} over`})`) : null,
    h('p', { class: 'muted small' }, `Last month ${usd(s.previousMonthTotal)}. ${s.note}`));
}

// ---------- bills ----------

function bills(el, d) {
  const live = d.bills.filter((b) => b.status !== 'closed');
  el.append(live.length ? card(null, h('ul', { class: 'list' }, live.map(billRow))) : card(null, empty('No bills yet.')));
  const name = h('input', { placeholder: 'e.g. Electricity' });
  const cat = h('select', {}, d.categories.map((k) => h('option', { value: k }, label(k))));
  const amt = h('input', { type: 'number', min: '0', step: '0.01', placeholder: 'usual amount, or empty' });
  const cyc = h('select', {}, d.cycles.map((k) => h('option', { value: k }, k)));
  cyc.value = 'monthly';
  const due = h('input', { type: 'date' });
  const auto = h('input', { type: 'checkbox' });
  const link = h('select', {}, h('option', { value: '' }, '(not a subscription or policy)'), d.paperwork.map((r) => h('option', { value: r.recordId }, `${r.title} (${label(r.kind)})`)));
  const add = h('button', { class: 'btn primary', onclick: () => button(add, async () => {
    if (!name.value.trim()) throw new Error('Give the bill a name.');
    const r = await act('finance_bill_save', { name: name.value.trim(), category: cat.value, ...(amt.value ? { amount: Number(amt.value) } : {}), cycle: cyc.value, ...(due.value ? { nextDue: due.value } : {}), autopay: auto.checked, ...(link.value ? { adminRecordId: link.value } : {}) });
    if (ok(r)) reload();
  }) }, 'Add the bill');
  el.append(card('Add a recurring bill', h('div', { class: 'row' }, field('Bill', name), field('Kind', cat), field('Usual amount (dollars)', amt)), h('div', { class: 'row' }, field('How often', cyc), field('Next due', due)),
    field('Same as something in Paperwork', link, 'Linking it means a subscription or policy is counted once, not twice.'), h('label', { class: 'row small' }, auto, ' It pays itself (no reminder is needed)'), add,
    h('p', { class: 'muted small' }, 'Never enter an account or card number here. There is no place for one.')));
}

// ---------- spending ----------

function spending(el, d) {
  const month = h('input', { type: 'month', value: d.spending.month });
  month.onchange = () => { location.hash = `#/money/spending`; api(`/api/finance?month=${month.value}`).then((x) => { body.replaceChildren(spendingTable(x.spending)); }); };
  const body = h('div', {}, spendingTable(d.spending));
  el.append(card(`Spending in ${d.spending.month}: ${usd(d.spending.totalSpent)} recorded`, h('div', { class: 'row' }, field('Month', month)), body));
  const amt = h('input', { type: 'number', min: '0', step: '0.01' });
  const day = h('input', { type: 'date' });
  const cat = h('select', {}, d.categories.map((k) => h('option', { value: k }, label(k))));
  cat.value = 'other';
  const shop = h('input', { placeholder: 'Where (optional)' });
  const note = h('input', { placeholder: 'Note (optional)' });
  const trip = h('select', {}, h('option', { value: '' }, '(not for a trip)'), d.trips.map((t) => h('option', { value: t.tripId }, `${t.name}${t.dates ? ` (${t.dates})` : ''}`)));
  const add = h('button', { class: 'btn primary', onclick: () => button(add, async () => {
    if (!amt.value) throw new Error('Give the amount.');
    const r = await act('finance_expense_add', { amount: Number(amt.value), ...(day.value ? { spentOn: day.value } : {}), category: cat.value, ...(shop.value ? { shop: shop.value } : {}), ...(note.value ? { note: note.value } : {}), ...(trip.value ? { tripId: trip.value } : {}) });
    if (ok(r)) reload();
  }) }, 'Record it');
  el.append(card('Record something you spent', h('div', { class: 'row' }, field('Amount (dollars)', amt), field('Day', day), field('Kind', cat)), h('div', { class: 'row' }, field('Where', shop), field('Note', note), field('Trip', trip)), add));
  el.append(card('Recent', d.expenses.length ? h('table', {}, h('tbody', {}, d.expenses.map((x) => h('tr', {}, h('td', {}, x.spentOn), h('td', {}, label(x.category), x.shop ? h('span', { class: 'muted' }, ` · ${x.shop}`) : null), h('td', { style: 'text-align:right' }, usd(x.amount)),
    h('td', {}, h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { const r = await act('finance_expense_delete', { expenseId: x.expenseId }); if (ok(r)) reload(); }) }, 'Delete')))))) : empty('Nothing recorded yet.')));
}

// ---------- budgets ----------

function budgets(el, d) {
  el.append(d.budgets.length ? card('Your budgets', h('ul', { class: 'list' }, d.budgets.map((b) => h('li', { class: 'row between' }, h('span', {}, b.label, ': ', h('strong', {}, usd(b.amount))),
    h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { const r = await act('finance_budget_delete', { budgetId: b.budgetId }); if (ok(r)) reload(); }) }, 'Delete'))))) : card(null, empty('No budgets yet. A budget is a number you choose; the Hub never suggests one.')));
  const kind = h('select', {}, [['total', 'Everything, per month'], ['category', 'One kind of spending, per month'], ['trip', 'One trip, in total']].map(([v, l]) => h('option', { value: v }, l)));
  const cat = h('select', {}, d.categories.map((k) => h('option', { value: k }, label(k))));
  const trip = h('select', {}, d.trips.map((t) => h('option', { value: t.tripId }, t.name)));
  const keyBox = h('span', {}, ''); keyBox.style.display = 'none';
  const sync = () => { keyBox.replaceChildren(kind.value === 'category' ? field('Which', cat) : kind.value === 'trip' ? field('Which trip', trip) : ''); keyBox.style.display = kind.value === 'total' ? 'none' : ''; };
  kind.onchange = sync; sync();
  const amt = h('input', { type: 'number', min: '0', step: '1' });
  const add = h('button', { class: 'btn primary', onclick: () => button(add, async () => {
    if (!amt.value) throw new Error('Give the amount.');
    const r = await act('finance_budget_save', { kind: kind.value, ...(kind.value === 'category' ? { key: cat.value } : kind.value === 'trip' ? { key: trip.value } : {}), amount: Number(amt.value) });
    if (ok(r)) reload();
  }) }, 'Set the budget');
  el.append(card('Set a budget', h('div', { class: 'row' }, field('For', kind), keyBox, field('Amount (dollars)', amt)), add, h('p', { class: 'muted small' }, 'Setting the same budget again changes it.')));
  const tripSel = h('select', {}, h('option', { value: '' }, 'Choose a trip…'), d.trips.map((t) => h('option', { value: t.tripId }, t.name)));
  const out = h('div', {});
  tripSel.onchange = () => { if (!tripSel.value) { out.replaceChildren(); return; } api(`/api/finance/trip?tripId=${tripSel.value}`).then((r) => out.replaceChildren(h('p', {}, h('strong', {}, usd(r.spent)), ' recorded', r.budget !== null ? ` of ${usd(r.budget)} (${r.left >= 0 ? `${usd(r.left)} left` : `${usd(-r.left)} over`})` : ' (no budget set)'), r.byCategory.length ? h('table', {}, h('tbody', {}, r.byCategory.map((c) => h('tr', {}, h('td', {}, label(c.category)), h('td', { style: 'text-align:right' }, usd(c.spent)))))) : null)).catch((e) => toast(e.message, 'error')); };
  el.append(card('What a trip has cost', field('Trip', tripSel), out));
}

// ---------- commitments ----------

function commitments(el, d) {
  el.append(card('Standing commitments', d.commitments.length ? h('ul', { class: 'list' }, d.commitments.map((c) => h('li', {}, h('div', { class: 'row between' }, h('strong', {}, c.name), pill(c.status, c.status === 'active' ? 'green' : 'gray')),
    h('div', { class: 'muted small' }, `${usd(c.amount)} ${c.cycle}${c.nextDue ? ` · next ${c.nextDue}` : ''}${c.endsOn ? ` · ends ${c.endsOn}` : ''}`),
    h('div', { class: 'row' }, h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { const r = await act('finance_commitment_delete', { commitmentId: c.commitmentId }); if (ok(r)) reload(); }) }, 'Delete'))))) : empty('None yet. A commitment is something that goes out regularly, such as a loan payment.')));
  const name = h('input', { placeholder: 'e.g. Car loan' });
  const amt = h('input', { type: 'number', min: '0', step: '0.01' });
  const cyc = h('select', {}, d.cycles.map((k) => h('option', { value: k }, k)));
  cyc.value = 'monthly';
  const next = h('input', { type: 'date' });
  const ends = h('input', { type: 'date' });
  const add = h('button', { class: 'btn primary', onclick: () => button(add, async () => {
    if (!name.value.trim() || !amt.value) throw new Error('Give a name and an amount.');
    const r = await act('finance_commitment_save', { name: name.value.trim(), amount: Number(amt.value), cycle: cyc.value, ...(next.value ? { nextDue: next.value } : {}), ...(ends.value ? { endsOn: ends.value } : {}) });
    if (ok(r)) reload();
  }) }, 'Add');
  el.append(card('Add a commitment', h('div', { class: 'row' }, field('Name', name), field('Amount (dollars)', amt), field('How often', cyc)), h('div', { class: 'row' }, field('Next date', next), field('Ends', ends)), add));
}

// ---------- privacy ----------

function privacy(el, d) {
  const sw = h('input', { type: 'checkbox', checked: d.settings.assistantAccess, onchange: async (e) => { try { await post('/api/finance/settings', { assistantAccess: e.target.checked }); toast(e.target.checked ? 'The cloud AI may now read your money records when you ask it.' : 'The cloud AI can no longer read your money records.'); } catch (x) { toast(x.message, 'error'); e.target.checked = !e.target.checked; } } });
  const lead = h('input', { type: 'number', min: '0', max: '60', value: String(d.settings.billLeadDays), style: 'width:6rem' });
  const save = h('button', { class: 'btn small', onclick: () => button(save, async () => { await post('/api/finance/settings', { billLeadDays: Number(lead.value) }); toast('Saved.'); }) }, 'Save');
  el.append(
    card('Who can see your money', h('p', {}, 'Your bills, expenses, budgets and commitments live in their own encrypted file on this Mac. No other agent has any way to read it. The activity log records that something was done, never a name or an amount. Bill reminders on your reminders list show a bill\'s name and date only.'),
      h('p', {}, 'The AI that runs on this Mac can answer money questions with no permission, because nothing leaves the Mac. Claude (in the cloud, including through the Claude app) can answer them only if you allow it here.'),
      h('label', { class: 'row' }, sw, h('strong', {}, ' Allow the cloud AI (Claude) to read my money records when I ask it about them')),
      h('p', { class: 'muted small' }, 'Off by default. This page always works whatever you choose. It is safest to turn FileVault on for this Mac.')),
    card('Reminders', field('Remind me this many days before a bill is due', lead), save));
}
