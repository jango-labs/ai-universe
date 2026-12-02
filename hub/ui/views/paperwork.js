import { h, card, empty, pill, levelPill, field, toast, when, modal } from '../lib.js';
import { api, post, act, button } from '../api.js';

const reload = () => window.dispatchEvent(new Event('hub-refresh'));
const TABS = [['today', 'Today'], ['records', 'Records'], ['files', 'Files']];
const KIND = {
  passport: 'Passport', drivers_license: 'Driver\'s licence', id_card: 'ID card', vehicle_registration: 'Vehicle registration', insurance: 'Insurance', warranty: 'Warranty', subscription: 'Subscription', membership: 'Membership',
  service_contract: 'Service contract', license: 'Licence', receipt: 'Receipt', manual: 'Manual', other: 'Other',
};
const STATE = { expired: ['Expired', 'red'], soon: ['Coming up', 'amber'], ok: ['OK', 'green'], no_date: ['No date', 'gray'], inactive: ['Inactive', 'gray'] };
const statePill = (s) => pill(...(STATE[s] || [s, 'gray']));
const ok = (x) => x && (x.status === 'ok' || x.status === 'prepared');
const money = (n, cycle) => (n === null || n === undefined ? '' : `$${n.toFixed(2)}${cycle && cycle !== 'once' ? ` ${cycle}` : ''}`);
const base64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] || '');
  r.onerror = () => reject(new Error('That file could not be read.'));
  r.readAsDataURL(file);
});

/** The Paperwork page: passports, licences, insurance, warranties, subscriptions and the dates they run out. It never renews, pays or contacts anyone. */
export async function render(el, { tab }) {
  const cur = TABS.some((t) => t[0] === tab) ? tab : 'today';
  el.append(h('h1', {}, 'Paperwork'), h('p', { class: 'muted' }, 'The paperwork of life and the dates that matter. It watches for what is running out, puts renewals on your reminders list (when you approve) and keeps policy, licence and passport numbers sealed, seen only here. It never renews, pays or contacts anyone.'));
  el.append(h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([id, label]) => h('button', { class: id === cur ? 'on' : '', role: 'tab', onclick: () => { location.hash = `#/paperwork/${id}`; } }, label))));
  const body = h('div', {});
  el.append(body);
  const d = await api('/api/admin');
  await { today, records, files }[cur](body, d);
}

export function tabs() {
  return [{ id: 'overview', label: 'Overview', render: overview }, { id: 'permissions', label: 'Permissions', render: permissions }, { id: 'activity', label: 'Activity', render: activity }, { id: 'handshakes', label: 'Works with', render: handshakes }];
}

function overview(el, { agent, tools }) {
  el.append(h('p', {}, h('a', { class: 'btn primary', href: '#/paperwork' }, 'Open Paperwork'), ' ', h('a', { class: 'btn', href: '#/chat' }, 'Talk to Personal Admin')),
    h('div', { class: 'grid' },
      card('What it does', h('ul', {}, agent.responsibilities.map((r) => h('li', {}, r)))),
      card('What it will never do', h('ul', {}, agent.notResponsible.map((r) => h('li', {}, r)))),
      card('What it works with', h('p', {}, agent.relies), h('p', { class: 'muted small' }, `${tools.length} tools, all going through the Hub's safety checks. No tool can read or set a number, or open a file.`))));
}

function permissions(el, { tools }) {
  el.append(card('Everything it can do', h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Action'), h('th', {}, 'What happens'))),
    h('tbody', {}, tools.filter((t) => t.name.startsWith('admin_') || t.name.startsWith('documents_')).map((t) => h('tr', {}, h('td', {}, h('code', {}, t.name)), h('td', {}, levelPill(t.level), h('div', { class: 'muted small' }, t.description))))))));
}

function activity(el, { recent }) {
  const mine = recent.filter((r) => r.tool.startsWith('admin_'));
  el.append(card('Recent paperwork activity', mine.length ? h('ul', { class: 'list' }, mine.map((r) => h('li', {}, h('span', { class: 'muted small' }, when(r.at)), '  ', h('code', {}, r.tool), ' ', pill(r.result, r.result === 'success' ? 'green' : 'gray')))) : empty('Nothing yet.')));
}

async function handshakes(el, { agent, inbox }) {
  const eco = await api('/api/ecosystem');
  const mine = eco.handshakes.filter((x) => x.from === agent.id || x.to === agent.id);
  el.append(card('How it works with the other agents', h('ul', { class: 'list' }, mine.map((x) => h('li', {},
    h('div', { class: 'row between' }, h('strong', {}, x.label), pill(x.uses7d ? `${x.uses7d} this week` : 'not used this week', x.uses7d ? 'green' : 'gray')),
    h('div', { class: 'muted small' }, `${x.from} → ${x.to}: ${x.detail}`), x.lastSummary ? h('div', { class: 'small' }, `Last: ${x.lastSummary}`) : null)))),
  card('Left for this agent by others', inbox?.length ? h('ul', { class: 'list' }, inbox.map((m) => h('li', {}, h('strong', {}, m.subject), h('div', { class: 'muted small' }, `from ${m.from}, ${when(m.at)}`)))) : empty('Nothing waiting.')));
}

// ---------- today ----------

function recLine(r) {
  return h('div', { class: 'muted small' }, [r.holder, r.issuer, r.subject, r.expiresOn ? `${r.autoRenews ? 'renews' : 'runs out'} ${r.expiresOn}${r.daysLeft !== null ? ` (${r.daysLeft < 0 ? `${-r.daysLeft} days ago` : r.daysLeft === 0 ? 'today' : `in ${r.daysLeft} days`})` : ''}` : 'no date', money(r.amount, r.cycle)].filter(Boolean).join(' · '));
}

function renewedButton(r) {
  return h('button', { class: 'btn small primary', onclick: () => {
    const input = h('input', { type: 'date', value: '' });
    modal({ title: `Renewed: ${r.title}`, body: [h('p', {}, 'You renew it yourself with the issuer; this just records the new date.'), field('New date it runs out or renews', input)], actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', close: true, run: async () => {
      try { if (!input.value) throw new Error('Choose the new date.'); const x = await act('admin_record_renewed', { recordId: r.recordId, newExpiry: input.value }); if (ok(x)) reload(); } catch (e) { toast(e.message, 'error'); }
    } }] });
  } }, 'I renewed it');
}

function today(el, d) {
  const o = d.overview;
  if (d.tasksWaiting) {
    const b = h('button', { class: 'btn primary', onclick: () => button(b, async () => { const r = await act('admin_tasks_sync', {}); if (ok(r)) reload(); }) }, 'Put them on my reminders list');
    el.append(h('div', { class: 'banner blue' }, `${d.tasksWaiting} renewal${d.tasksWaiting === 1 ? ' is' : 's are'} coming up and not on your reminders list yet. `, b));
  }
  if (o.needNewDate.length) el.append(h('div', { class: 'banner amber' }, h('strong', {}, 'You ticked these off. What is the new date? '), h('ul', { class: 'list' }, o.needNewDate.map((r) => h('li', {}, r.title, ' ', renewedButton(r))))));
  if (!o.total) el.append(card(null, empty('Nothing here yet. Add your passport, licences, insurance, warranties and subscriptions under "Records", or tell Personal Admin in Chat: "My passport expires on 31 May 2031."')));
  const row = (r) => h('li', {}, h('div', { class: 'row between' }, h('span', {}, h('strong', {}, r.title), h('span', { class: 'muted' }, ` · ${KIND[r.kind] || r.kind}`)), statePill(r.state)), recLine(r), r.state === 'expired' || r.state === 'soon' ? h('div', { class: 'row' }, renewedButton(r)) : null);
  el.append(h('div', { class: 'grid' },
    card(`Expired (${o.expired.length})`, o.expired.length ? h('ul', { class: 'list' }, o.expired.map(row)) : empty('Nothing has run out.')),
    card(`Coming up in 90 days (${o.comingUp.length})`, o.comingUp.length ? h('ul', { class: 'list' }, o.comingUp.map(row)) : empty('Nothing is due.')),
    card('Subscriptions', o.subscriptions.yearlyTotal !== null ? h('p', {}, h('strong', {}, `About $${o.subscriptions.yearlyTotal.toFixed(2)} a year`), h('span', { class: 'muted' }, ` ($${o.subscriptions.monthlyTotal.toFixed(2)} a month)`)) : empty('Add an amount and how often it is paid to see what your subscriptions cost.'), h('p', { class: 'muted small' }, 'Amounts are what you entered. This is not a budget.')),
    card('What you keep', Object.keys(o.counts).length ? h('ul', { class: 'list' }, Object.entries(o.counts).map(([k, n]) => h('li', {}, `${KIND[k] || k}: ${n}`))) : empty('Nothing yet.'))));
}

// ---------- records ----------

function numberControls(r) {
  const setIt = h('button', { class: 'btn small', onclick: () => {
    const input = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'Type it here, not in chat' });
    modal({ title: `${r.hasNumber ? 'Replace' : 'Add'} the number for ${r.title}`, body: [h('p', { class: 'muted' }, 'It is sealed with your vault key. Only you can see it, here. No assistant can read it. Leave it empty to remove the saved number.'), field('Number', input)], actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', run: async () => { try { await post(`/api/admin/records/${r.recordId}/number`, { number: input.value }); toast('Saved, sealed.'); reload(); } catch (e) { toast(e.message, 'error'); } } }] });
  } }, r.hasNumber ? 'Replace number' : 'Add number');
  const show = r.hasNumber ? h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => {
    const x = await post(`/api/admin/records/${r.recordId}/reveal`, {});
    const close = modal({ title: r.title, body: [h('p', { class: 'muted' }, 'Shown only to you, only now. It closes by itself after 30 seconds, or when you leave this page.'), h('p', { style: 'font-size:1.3rem;letter-spacing:.05em' }, h('code', {}, x.number || '(empty)'))], actions: [{ label: 'Close' }] });
    setTimeout(close, 30_000);
    window.addEventListener('hashchange', close, { once: true });
  }) }, `Show${r.numberEndsIn ? ` (…${r.numberEndsIn})` : ''}`) : null;
  return [setIt, show];
}

function recordCard(r, d) {
  const files = h('ul', { class: 'list' }, r.files.map((f) => h('li', { class: 'row between' }, h('span', {}, f.name, ' ', pill(f.kind)), h('span', { class: 'row' },
    h('a', { class: 'btn small', href: `/api/documents/${f.documentId}/download` }, 'Download'),
    h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { const x = await act('admin_record_link_document', { documentId: f.documentId, recordId: null }); if (ok(x)) reload(); }) }, 'Detach')))));
  const upload = h('details', {}, h('summary', {}, 'Add a file'), uploadForm(r.recordId, d.fileKinds));
  const change = h('button', { class: 'btn small', onclick: () => {
    const input = h('input', { type: 'date', value: r.expiresOn || '' });
    modal({ title: `Change the date for ${r.title}`, body: [field('Runs out or renews on', input)], actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', run: async () => { try { const x = await act('admin_record_save', { recordId: r.recordId, expiresOn: input.value }); if (ok(x)) reload(); } catch (e) { toast(e.message, 'error'); } } }] });
  } }, 'Change date');
  const del = h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { const x = await act('admin_record_delete', { recordId: r.recordId }); if (ok(x)) reload(); }) }, 'Delete');
  return h('section', { class: 'card' },
    h('div', { class: 'row between' }, h('strong', {}, r.title), statePill(r.state)), recLine(r),
    r.reminderOnYourList ? h('p', { class: 'small' }, pill('On your reminders list', 'green')) : null,
    r.subjectRef ? h('p', { class: 'small muted' }, 'Linked to something at home ', h('a', { href: '#/house/things' }, 'in House')) : null,
    h('div', { class: 'row' }, ...numberControls(r), change, del), r.files.length ? files : null, upload);
}

function uploadForm(recordId, kinds) {
  const file = h('input', { type: 'file', accept: '.pdf,.jpg,.jpeg,.png,.heic,.txt' });
  const name = h('input', { placeholder: 'e.g. Warranty card' });
  const kind = h('select', {}, kinds.map((k) => h('option', { value: k }, k)));
  kind.value = kinds.includes('warranty') ? 'warranty' : kinds[0];
  const go = h('button', { class: 'btn primary small', onclick: () => button(go, async () => {
    const f = file.files[0];
    if (!f) throw new Error('Choose a file first.');
    if (f.size > 15 * 1024 * 1024) throw new Error('That file is larger than 15 MB.');
    await post('/api/documents', { name: name.value || f.name, kind: kind.value, fileName: f.name, data: await base64(f), recordId });
    toast('Stored, encrypted.');
    reload();
  }) }, 'Store it');
  return h('div', {}, h('div', { class: 'grid' }, field('File (PDF, photo or text, up to 15 MB)', file), field('Name', name), field('Kind', kind)), go);
}

async function records(el, d) {
  const home = await api('/api/home?days=1').catch(() => ({ items: [] }));
  const kinds = (await api('/api/documents?area=admin')).kinds;
  d.fileKinds = kinds;
  const groups = {};
  for (const r of d.records) (groups[r.kind] ||= []).push(r);
  if (!d.records.length) el.append(card(null, empty('No records yet. Add one below.')));
  for (const k of d.kinds) if (groups[k]) el.append(h('h3', {}, KIND[k]), h('div', { class: 'grid' }, groups[k].map((r) => recordCard(r, d))));

  const kind = h('select', {}, d.kinds.map((k) => h('option', { value: k }, KIND[k] || k)));
  const title = h('input', { placeholder: 'e.g. Home insurance' });
  const holder = h('select', {}, h('option', { value: '' }, '(not one person)'), d.household.map((n) => h('option', { value: n }, n)));
  const issuer = h('input', { placeholder: 'Company or agency (optional)' });
  const country = h('input', { placeholder: 'Passports: the country' });
  const exp = h('input', { type: 'date' });
  const auto = h('input', { type: 'checkbox' });
  const amount = h('input', { type: 'number', min: '0', step: '0.01', placeholder: 'optional' });
  const cycle = h('select', {}, h('option', { value: '' }, '(not set)'), d.cycles.map((c) => h('option', { value: c }, c)));
  const link = h('select', {}, h('option', { value: '' }, '(not about an appliance)'), (home.items || []).filter((i) => i.status === 'active').map((i) => h('option', { value: `home_item:${i.itemId}` }, i.name)));
  const add = h('button', { class: 'btn primary', onclick: () => button(add, async () => {
    if (!title.value.trim()) throw new Error('Give the record a name.');
    const r = await act('admin_record_save', { kind: kind.value, title: title.value.trim(), ...(holder.value ? { holder: holder.value } : {}), ...(issuer.value ? { issuer: issuer.value } : {}), ...(country.value && kind.value === 'passport' ? { country: country.value } : {}),
      ...(exp.value ? { expiresOn: exp.value } : {}), autoRenews: auto.checked, ...(amount.value ? { amount: Number(amount.value) } : {}), ...(cycle.value ? { cycle: cycle.value } : {}), ...(link.value ? { subjectRef: link.value } : {}) });
    if (ok(r)) reload();
  }) }, 'Add the record');
  el.append(card('Add a record', h('div', { class: 'row' }, field('Kind', kind), field('Name', title), field('Whose', holder)), h('div', { class: 'row' }, field('Issued by', issuer), field('Country (passport)', country), field('Runs out or renews on', exp)),
    h('div', { class: 'row' }, field('About how much', amount), field('How often', cycle), field('Tied to', link)), h('label', { class: 'row small' }, auto, ' It renews by itself'), add,
    h('p', { class: 'muted small' }, 'After adding it you can add the number and scans of the papers on its card. Numbers and files are for you only; the assistant sees names and dates.')));
}

// ---------- files ----------

async function files(el, d) {
  const docs = await api('/api/documents?area=admin');
  d.fileKinds = docs.kinds;
  el.append(card('The document vault', h('p', { class: 'muted small' }, 'One encrypted vault, shared with Travel. Files here are encrypted on this Mac. The assistant sees names and dates, never contents.'),
    docs.documents.length ? h('ul', { class: 'list' }, docs.documents.map((f) => {
      const sel = h('select', {}, h('option', { value: '' }, f.recordId ? '(detach)' : 'Attach to a record…'), d.records.map((r) => h('option', { value: r.recordId }, r.title)));
      if (f.recordId) sel.value = f.recordId;
      sel.onchange = () => button(sel, async () => { const x = await act('admin_record_link_document', { documentId: f.id, recordId: sel.value || null }); if (ok(x)) reload(); });
      return h('li', { class: 'row between' }, h('span', {}, h('strong', {}, f.name), ' ', pill(f.kind), f.expiresOn ? h('span', { class: 'muted small' }, ` expires ${f.expiresOn}`) : null, f.tripId ? h('span', { class: 'muted small' }, ' · trip') : null),
        h('span', { class: 'row' }, sel, h('a', { class: 'btn small', href: `/api/documents/${f.id}/download` }, 'Download'),
          h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { if (confirm(`Delete "${f.name}"? The stored file is erased.`)) { await post(`/api/documents/${f.id}/delete`); toast('Deleted.'); reload(); } }) }, 'Delete')));
    })) : empty('Nothing stored yet.')));
  el.append(card('Add a file', uploadForm(null, docs.kinds)));
}
