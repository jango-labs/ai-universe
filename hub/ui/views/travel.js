import { h, card, empty, pill, levelPill, field, modal, toast, when } from '../lib.js';
import { api, post, act, actResult, button } from '../api.js';

const reload = () => window.dispatchEvent(new Event('hub-refresh'));
const STATUS = { idea: ['Idea', 'gray'], planning: ['Planning', 'blue'], booked: ['Booked', 'green'], active: ['Under way', 'green'], done: ['Done', 'gray'], cancelled: ['Cancelled', 'red'] };
export const statusPill = (s) => pill(...(STATUS[s] || [s, 'gray']));

export function dates(t) {
  return t.startDate ? `${t.startDate} to ${t.endDate}` : 'no dates yet';
}

export function countdown(days) {
  if (days === null || days === undefined) return '';
  if (days > 1) return `in ${days} days`;
  if (days === 1) return 'tomorrow';
  if (days === 0) return 'today';
  return `${-days} days ago`;
}

/** The Trips page: every trip, and a form to start a new one. */
export async function render(el) {
  const d = await api('/api/travel');
  el.append(h('h1', {}, 'Trips'), h('p', { class: 'muted' }, 'Your personal trips, kept straight. The Travel agent records and checks what you have booked; it never books, pays or sends anything.'));

  if (d.nextUp) {
    const n = d.nextUp;
    el.append(h('div', { class: `banner ${n.problems ? 'amber' : 'blue'}` }, h('strong', {}, n.underway ? `${n.name} is under way. ` : `Next: ${n.name} ${countdown(n.daysAway)}. `),
      n.problems ? `${n.problems} thing${n.problems === 1 ? '' : 's'} to check. ` : 'Nothing to check. ', h('a', { href: `#/trips/${n.id}` }, 'Open it')));
  }
  for (const x of d.expiring.filter((e) => e.expiresOn)) el.append(h('div', { class: 'banner amber' }, `${x.name} ${x.expiresOn < d.today ? 'expired' : 'expires'} on ${x.expiresOn}.`));

  const active = d.trips.filter((t) => !['done', 'cancelled'].includes(t.status));
  const past = d.trips.filter((t) => ['done', 'cancelled'].includes(t.status));
  const row = (t) => h('a', { class: 'card link', href: `#/trips/${t.id}`, style: 'text-decoration:none;color:inherit;display:block' },
    h('div', { class: 'row between' }, h('strong', {}, t.name), statusPill(t.status)),
    h('p', { class: 'muted small' }, [t.destination, dates(t), t.international ? 'international' : null].filter(Boolean).join(' · ')),
    h('p', { class: 'small' }, `${t.parts} part${t.parts === 1 ? '' : 's'}`, t.problems ? h('span', {}, ' · ', pill(`${t.problems} problem${t.problems === 1 ? '' : 's'}`, 'red')) : null, t.warnings ? h('span', {}, ' · ', pill(`${t.warnings} to check`, 'amber')) : null));
  el.append(active.length ? h('div', { class: 'grid' }, active.map(row)) : card(null, empty('No trips yet. Add one below, or tell the Travel agent in Chat: "Plan a trip to Lisbon Nov 10 to 17".')));
  el.append(newTrip(d));
  if (past.length) el.append(h('details', {}, h('summary', {}, `Finished and cancelled trips (${past.length})`), h('div', { class: 'grid' }, past.map(row))));
}

function newTrip(d) {
  const name = h('input', { placeholder: 'e.g. Lisbon in November' });
  const dest = h('input', { placeholder: 'e.g. Lisbon, Portugal' });
  const from = h('input', { type: 'date' });
  const to = h('input', { type: 'date' });
  const status = h('select', {}, [['idea', 'An idea (no dates needed)'], ['planning', 'Planning'], ['booked', 'Booked (marks you away)']].map(([v, t]) => h('option', { value: v }, t)));
  status.value = 'planning';
  const intl = h('input', { type: 'checkbox' });
  const go = h('button', { class: 'btn primary', onclick: () => button(go, async () => {
    const args = { name: name.value, status: status.value, destination: dest.value || undefined, international: intl.checked, ...(from.value ? { startDate: from.value, endDate: to.value } : {}) };
    const r = await act('travel_trip_create', args);
    if (r?.status === 'ok') { location.hash = `#/trips/${r.result.trip.id}`; reload(); }
  }) }, 'Add trip');
  return card('Add a trip', h('div', { class: 'grid' }, field('Name', name), field('Where', dest)),
    h('div', { class: 'grid' }, field('First day', from), field('Last day', to), field('Status', status)),
    h('label', { class: 'row' }, intl, 'This trip crosses a border (adds passport and entry-rule checks)'), go,
    h('p', { class: 'muted small' }, `Only booked trips with dates mark you as away. Times on flights are entered later, in the time zone of the place they happen. Your home time zone is ${d.homeTimezone}.`));
}

// ---------- the Travel agent's own page (tabs) ----------

export function tabs() {
  return [
    { id: 'overview', label: 'Overview', render: overview }, { id: 'documents', label: 'Documents', render: documents }, { id: 'settings', label: 'Travel settings', render: settings },
    { id: 'permissions', label: 'Permissions', render: permissions }, { id: 'activity', label: 'Activity', render: activity },
  ];
}

function overview(el, { agent, tools }) {
  el.append(h('p', {}, h('a', { class: 'btn primary', href: '#/trips' }, 'Open my trips'), ' ', h('a', { class: 'btn', href: '#/chat' }, 'Talk to the Travel agent')),
    h('div', { class: 'grid' },
      card('What it does', h('ul', {}, agent.responsibilities.map((r) => h('li', {}, r)))),
      card('What it will never do', h('ul', {}, agent.notResponsible.map((r) => h('li', {}, r)))),
      card('What it works with', h('p', {}, agent.relies), h('p', { class: 'muted small' }, `${tools.length} tools, all going through the Hub's safety checks. It cannot use the Schedule agent's tools, and the Schedule agent cannot use its.`))));
}

const base64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] || '');
  r.onerror = () => reject(new Error('That file could not be read.'));
  r.readAsDataURL(file);
});

export function uploadForm(tripId, kinds, maxBytes, onDone) {
  const file = h('input', { type: 'file', accept: '.pdf,.jpg,.jpeg,.png,.heic,.txt' });
  const name = h('input', { placeholder: 'e.g. Passport scan' });
  const kind = h('select', {}, kinds.map((k) => h('option', { value: k }, k)));
  kind.value = tripId ? 'confirmation' : 'passport';
  const exp = h('input', { type: 'date' });
  const go = h('button', { class: 'btn primary', onclick: () => button(go, async () => {
    const f = file.files[0];
    if (!f) throw new Error('Choose a file first.');
    if (f.size > maxBytes) throw new Error('That file is larger than 15 MB.');
    await post('/api/documents', { name: name.value || f.name, kind: kind.value, fileName: f.name, data: await base64(f), tripId: tripId || undefined, expiresOn: exp.value || undefined });
    toast('Stored, encrypted.');
    onDone();
  }) }, 'Store it');
  return h('div', {}, h('div', { class: 'grid' }, field('File (PDF, photo or text, up to 15 MB)', file), field('Name', name)),
    h('div', { class: 'grid' }, field('Kind', kind), field('Expires on (optional)', exp, 'For a passport, visa or insurance policy: you get a heads-up before it runs out.')), go);
}

export function docList(docs, onDone) {
  if (!docs.length) return empty('Nothing stored yet.');
  return h('ul', { class: 'list' }, docs.map((d) => h('li', { class: 'row between' },
    h('span', {}, h('strong', {}, d.name), ' ', pill(d.kind), d.expiresOn ? h('span', { class: 'muted small' }, ` expires ${d.expiresOn}`) : null),
    h('span', { class: 'row' }, h('a', { class: 'btn small', href: `/api/documents/${d.id}/download` }, 'Download'),
      h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { if (confirm(`Delete "${d.name}"? The stored file is erased.`)) { await post(`/api/documents/${d.id}/delete`); toast('Deleted.'); onDone(); } }) }, 'Delete')))));
}

async function documents(el) {
  const d = await api('/api/documents');
  el.append(card('Stored documents', h('p', { class: 'muted small' }, 'Tickets, confirmations, passport scans. Files are encrypted on this Mac with a key kept in the Keychain. The assistant can see only each document\'s name, kind and expiry date, never what is inside. Include the Hub data folder in your backups so these are not lost.'), docList(d.documents, reload)),
    card('Add a document', uploadForm(null, d.kinds, d.maxBytes, reload)));
}

async function settings(el) {
  const { prefs } = await api('/api/travel');
  const f = (v, props = {}) => h('input', { value: v ?? '', ...props });
  const home = f(prefs.homeAirport, { placeholder: 'e.g. JFK' });
  const dom = f(prefs.bufferDomesticMin, { type: 'number', placeholder: '120', min: '30', max: '360' });
  const intl = f(prefs.bufferInternationalMin, { type: 'number', placeholder: '180', min: '30', max: '480' });
  const conn = f(prefs.minConnectionMin, { type: 'number', placeholder: '75', min: '20', max: '600' });
  const pc = f(prefs.passportCountry, { placeholder: 'e.g. United States' });
  const pe = f(prefs.passportExpiry, { type: 'date' });
  const loy = h('textarea', { placeholder: 'One per line, names only (e.g. "TAP Miles&Go"). Never numbers.' }); loy.value = (prefs.loyaltyPrograms || []).join('\n');
  const pr = h('textarea', { placeholder: 'One per line, e.g. "Aisle seat", "Quiet hotels"' }); pr.value = (prefs.preferences || []).join('\n');
  const save = h('button', { class: 'btn primary', onclick: () => button(save, async () => {
    await post('/api/travel/prefs', { homeAirport: home.value, bufferDomesticMin: dom.value, bufferInternationalMin: intl.value, minConnectionMin: conn.value, passportCountry: pc.value, passportExpiry: pe.value, loyaltyPrograms: loy.value, preferences: pr.value });
    toast('Saved.'); reload();
  }) }, 'Save travel settings');
  el.append(card('Getting to the airport', h('div', { class: 'grid' }, field('Home airport', home, 'Used to check that a trip ends at home.'), field('Be at the airport this many minutes early: domestic', dom), field('International', intl), field('Shortest connection you accept (minutes)', conn))),
    card('Your passport', h('p', { class: 'muted small' }, 'Only the country and the expiry date are kept, never the number. The Hub warns when it runs out before (or less than 6 months after) a trip. Only the Travel agent can see this; the Schedule agent cannot.'), h('div', { class: 'grid' }, field('Country', pc), field('Expires on', pe))),
    card('Habits', h('div', { class: 'grid' }, field('Loyalty programmes', loy), field('Travel preferences', pr))), save);
}

async function permissions(el, { tools }) {
  el.append(card('Everything it can do', h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Action'), h('th', {}, 'What happens'))),
    h('tbody', {}, tools.map((t) => h('tr', {}, h('td', {}, h('code', {}, t.name)), h('td', {}, levelPill(t.level), t.canBecomeAutomatic ? h('span', { class: 'muted small' }, ' (can be allowed automatically)') : null, h('div', { class: 'small muted' }, t.description))))))));
}

async function activity(el, { recent }) {
  const mine = recent.filter((r) => /^(travel_|documents_|document_)/.test(r.tool));
  el.append(card('Recent travel activity', mine.length ? h('ul', { class: 'list' }, mine.map((r) => h('li', {}, h('span', { class: 'muted small' }, when(r.at)), '  ', h('code', {}, r.tool), ' ', pill(r.result, r.result === 'success' ? 'green' : r.result === 'pending' ? 'amber' : r.result === 'prepared' ? 'blue' : 'red'), h('span', { class: 'muted small' }, ` — ${r.by}`)))) : empty('Nothing yet.'), h('p', {}, h('a', { href: '#/activity' }, 'See the full "what happened" report'))));
}

export { actResult };
