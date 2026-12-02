import { h, card, empty, pill, levelPill, field, toast, when } from '../lib.js';
import { api, post, button } from '../api.js';

const TABS = [['search', 'Search'], ['projects', 'Projects'], ['coming', 'Coming up'], ['settings', 'Settings']];
const ICON = { trip: '✈️', place: '📍', person: '👤', project: '📌', purchase: '🛒', product: '📦', recipe: '🍳', restaurant: '🍽️', idea: '💡', decision: '⚖️', event: '📅', document: '📄', photography_location: '📷', photography_technique: '🎞️', equipment: '🎒', album: '💿', book: '📖', article: '📰', video: '🎬', warranty: '🛡️', home_asset: '🏠', vehicle: '🚗', organization: '🏢', topic: '🏷️', journal_entry: '📓', preference: '⭐', agent: '🤖', source: '📎' };
const icon = (t) => ICON[t] || '🗒️';
const nice = (t) => String(t || '').replace(/_/g, ' ');
const CONF = { CONFIRMED: ['confirmed', 'green'], OBSERVED: ['read from a source, not checked', 'amber'], INFERRED: ['inferred', 'amber'], DISPUTED: ['disputed', 'red'] };
const typePill = (t) => pill(`${icon(t)} ${nice(t)}`, 'blue');
const confPill = (c) => (c ? pill(...(CONF[c] || [String(c).toLowerCase(), 'gray'])) : null);

/** The Knowledge page: search and open what is in your Second Brain. Read only. */
export async function render(el, { tab }) {
  const cur = TABS.some((t) => t[0] === tab) ? tab : 'search';
  el.append(h('h1', {}, 'Knowledge'), h('p', { class: 'muted' }, 'Your Second Brain (your notes, people, places, trips, projects, purchases and the documents you captured), searchable here. The Hub only reads it: nothing on this page can change, add or delete anything in it.'));
  const st = await api('/api/knowledge/status').catch((e) => ({ connected: false, message: e.message }));
  el.append(statusBanner(st));
  el.append(h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([id, label]) => h('button', { class: id === cur ? 'on' : '', role: 'tab', onclick: () => { location.hash = `#/knowledge/${id}`; } }, label))));
  const body = h('div', {});
  el.append(body);
  await { search, projects, coming, settings }[cur](body, st);
}

/** Tabs for the agent's own page under Agents. */
export function tabs() {
  return [{ id: 'overview', label: 'Overview', render: overview }, { id: 'permissions', label: 'Permissions', render: permissions }, { id: 'activity', label: 'Activity', render: activity }];
}

function statusBanner(st) {
  if (!st.connected) return h('div', { class: 'banner amber' }, st.message || 'Not connected.', ' The Brain runs as its own app on this Mac; the Hub only reads it.');
  return h('div', { class: 'banner blue' }, `Connected: about ${st.notes ?? '?'} notes and ${st.facts ?? '?'} recorded facts`, st.lastIndexed ? `, last indexed ${when(st.lastIndexed)}` : '', st.openReviews ? ` · ${st.openReviews} item${st.openReviews === 1 ? '' : 's'} waiting for your review in the Brain` : '', '.');
}

function overview(el, { agent, tools }) {
  el.append(h('p', {}, h('a', { class: 'btn primary', href: '#/knowledge' }, 'Open my knowledge'), ' ', h('a', { class: 'btn', href: '#/chat' }, 'Talk to the Knowledge agent')),
    h('div', { class: 'grid' },
      card('What it does', h('ul', {}, agent.responsibilities.map((r) => h('li', {}, r)))),
      card('What it will never do', h('ul', {}, agent.notResponsible.map((r) => h('li', {}, r)))),
      card('What it works with', h('p', {}, agent.relies), h('p', { class: 'muted small' }, `${tools.length} tools, all read-only and all going through the Hub's safety checks. Nothing from your notes is copied into the Hub.`))));
}

function permissions(el, { tools }) {
  el.append(card('Everything it can do', h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Action'), h('th', {}, 'What happens'))),
    h('tbody', {}, tools.filter((t) => t.name.startsWith('knowledge_')).map((t) => h('tr', {}, h('td', {}, h('code', {}, t.name)), h('td', {}, levelPill(t.level), h('div', { class: 'muted small' }, t.description))))))));
}

function activity(el, { recent }) {
  const mine = recent.filter((r) => r.tool.startsWith('knowledge_'));
  el.append(card('Recent activity', mine.length ? h('ul', { class: 'list' }, mine.map((r) => h('li', {}, h('span', { class: 'muted small' }, when(r.at)), '  ', h('code', {}, r.tool), ' ', pill(r.result, r.result === 'success' ? 'green' : 'gray')))) : empty('Nothing yet. What you search for is never written to the activity log.')));
}

// ---------- search and open ----------

const TYPES = [['', 'Everything'], ['trip', 'Trips'], ['place', 'Places'], ['person', 'People'], ['project', 'Projects'], ['purchase', 'Purchases'], ['product', 'Products'], ['recipe', 'Recipes'], ['restaurant', 'Restaurants'], ['decision', 'Decisions'], ['idea', 'Ideas'], ['event', 'Events'], ['document', 'Documents'], ['photography_location', 'Photo spots'], ['equipment', 'Equipment'], ['journal_entry', 'Journal']];

async function search(el, st) {
  const q = h('input', { type: 'search', placeholder: 'Search your notes, e.g. Cabo flight, sofa, eagles, Maya birthday', 'aria-label': 'Search' });
  const type = h('select', { 'aria-label': 'Kind of note' }, TYPES.map(([v, t]) => h('option', { value: v }, t)));
  const asOf = h('input', { type: 'date', 'aria-label': 'As of (optional)' });
  const hist = h('input', { type: 'checkbox' });
  const out = h('div', {});
  const detail = h('div', {});
  const go = h('button', { class: 'btn primary', onclick: () => button(go, run) }, 'Search');
  async function run() {
    if (q.value.trim().length < 2) throw new Error('Type at least two letters.');
    const p = new URLSearchParams({ q: q.value.trim() });
    if (type.value) p.set('types', type.value);
    if (asOf.value) p.set('asOf', asOf.value);
    if (hist.checked) p.set('history', '1');
    const r = await api(`/api/knowledge/search?${p}`);
    out.replaceChildren(r.results.length ? h('ul', { class: 'list' }, r.results.map((x) => result(x, detail))) : empty(`Nothing found for “${q.value.trim()}”. Try other words, a name, or fewer words.`), r.degraded ? h('p', { class: 'muted small' }, `The Brain's search is running in a reduced mode (${r.degraded}).`) : null);
  }
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') button(go, run); });
  el.append(card(null, h('div', { class: 'row' }, q, go), h('div', { class: 'row small' }, field('Kind', type), field('What was true on (optional)', asOf), h('label', { class: 'row' }, hist, 'Show replaced facts too')),
    st.connected ? null : h('p', { class: 'muted small' }, 'Searching needs the Second Brain to be running.')), out, detail);
  const hash = new URLSearchParams((location.hash.split('?')[1] || ''));
  if (hash.get('note')) openNote(hash.get('note'), detail);
}

function result(x, detail) {
  return h('li', {}, h('div', { class: 'row between' },
    h('span', {}, h('strong', {}, `${icon(x.type)} ${x.title}`), ' ', typePill(x.type), ' ', confPill(x.confidence), x.state && x.state !== 'CURRENT' ? pill(x.state.toLowerCase(), 'gray') : null),
    h('button', { class: 'btn small', onclick: (e) => button(e.target, () => openNote(x.ref, detail)) }, 'Open')),
  h('p', { class: 'small' }, x.text), x.from || x.to ? h('p', { class: 'muted small' }, `${x.from ?? ''}${x.to ? ` to ${x.to}` : x.from ? ' onwards' : ''}`) : null);
}

async function openNote(ref, into) {
  const [n, rel, src] = await Promise.all([api(`/api/knowledge/note?ref=${encodeURIComponent(ref)}`), api(`/api/knowledge/related?ref=${encodeURIComponent(ref)}`).catch(() => ({ notes: [] })), api(`/api/knowledge/sources?ref=${encodeURIComponent(ref)}`).catch(() => ({ sources: [] }))]);
  const link = (r, title, type) => h('button', { class: 'btn small', onclick: (e) => button(e.target, () => openNote(r, into)) }, `${icon(type)} ${title || r}`);
  const details = Object.entries(n.details || {}).filter(([k]) => !/^(created|updated|schema)/.test(k));
  const original = h('div', {});
  into.replaceChildren(h('section', { class: 'card' },
    h('div', { class: 'row between' }, h('h3', {}, `${icon(n.type)} ${n.title}`), h('span', {}, typePill(n.type), ' ', n.status ? pill(n.status, 'gray') : null)),
    n.aliases?.length ? h('p', { class: 'muted small' }, `Also called: ${n.aliases.join(', ')}`) : null, n.summary ? h('p', {}, n.summary) : null,
    details.length ? h('p', { class: 'small' }, details.map(([k, v], i) => h('span', {}, i ? ' · ' : '', h('strong', {}, `${nice(k)}: `), String(v)))) : null,
    rel.notes.length > 1 ? graph(n.ref, n.title, n.type, rel.notes.filter((x) => x.ref !== n.ref), (r) => openNote(r, into)) : null,
    n.facts.length ? h('div', {}, h('h4', {}, `What the Brain knows (${n.facts.length})`), h('ul', { class: 'list' }, n.facts.map((f) => h('li', {},
      h('div', {}, f.statement), h('div', { class: 'row small' }, confPill(f.confidence), f.state !== 'CURRENT' ? pill(f.state.toLowerCase(), 'gray') : null, f.from ? h('span', { class: 'muted' }, `from ${f.from}${f.to ? ` to ${f.to}` : ''}`) : null),
      f.evidence.length ? h('details', { class: 'small' }, h('summary', {}, `Where this came from (${f.evidence.length})`), f.evidence.map((e) => h('p', { class: 'muted' }, `${e.title} (${e.type}, ${e.capturedAt ? e.capturedAt.slice(0, 10) : '?'}): “${e.excerpt}”`))) : null)))) : empty('No recorded facts on this note yet.'),
    n.linkedFrom.length ? h('div', {}, h('h4', {}, 'Linked from'), h('div', { class: 'row' }, n.linkedFrom.map((l) => link(l.ref, l.title, l.type)))) : null,
    n.body ? h('details', {}, h('summary', {}, 'The note text'), h('pre', { style: 'white-space:pre-wrap' }, n.body)) : null,
    src.sources.length ? h('div', {}, h('h4', {}, 'Sources'), h('ul', { class: 'list' }, src.sources.map((s) => h('li', { class: 'row between' }, h('span', {}, h('strong', {}, s.title), ' ', pill(s.type, 'gray'), h('span', { class: 'muted small' }, ` captured ${s.capturedAt ? s.capturedAt.slice(0, 10) : '?'}${s.yourNote ? ` · “${s.yourNote}”` : ''}`)),
      h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { const r = await api(`/api/knowledge/source?id=${encodeURIComponent(s.sourceId)}`); original.replaceChildren(h('details', { open: true }, h('summary', {}, `Original text: ${r.title}`), r.segments.map((g) => h('div', {}, h('p', { class: 'muted small' }, g.locator), h('pre', { style: 'white-space:pre-wrap' }, g.text))))); }) }, 'Read original'))))) : null, original));
  into.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/** A small picture of how a note connects to its neighbours. Each bubble opens that note. */
function graph(ref, title, type, nodes, open) {
  const NS = 'http://www.w3.org/2000/svg';
  const mk = (tag, a = {}, ...kids) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a)) e.setAttribute(k, String(v)); for (const k of kids) e.append(k); return e; };
  const shown = nodes.slice(0, 12);
  const W = 520, H = 260, cx = W / 2, cy = H / 2;
  const svg = mk('svg', { viewBox: `0 0 ${W} ${H}`, class: 'kn-graph', role: 'img', 'aria-label': `Notes connected to ${title}` });
  shown.forEach((x, i) => {
    const a = (i / shown.length) * Math.PI * 2 - Math.PI / 2;
    const px = cx + Math.cos(a) * 200, py = cy + Math.sin(a) * 95;
    const label = (x.title || x.ref).length > 18 ? `${(x.title || x.ref).slice(0, 17)}…` : (x.title || x.ref);
    svg.append(mk('line', { x1: cx, y1: cy, x2: px, y2: py, class: 'kn-edge' }));
    const g = mk('g', { class: 'kn-node', tabindex: 0, role: 'button', 'aria-label': `Open ${x.title}` }, mk('circle', { cx: px, cy: py, r: 17 }), mk('text', { x: px, y: py + 5, class: 'kn-icon', 'text-anchor': 'middle' }, document.createTextNode(icon(x.type))), mk('text', { x: px, y: py + 33, class: 'kn-label', 'text-anchor': 'middle' }, document.createTextNode(label)));
    g.addEventListener('click', () => open(x.ref));
    g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') open(x.ref); });
    svg.append(g);
  });
  svg.append(mk('circle', { cx, cy, r: 24, class: 'kn-root' }), mk('text', { x: cx, y: cy + 7, class: 'kn-icon kn-big', 'text-anchor': 'middle' }, document.createTextNode(icon(type))));
  return h('div', {}, h('h4', {}, 'Connected notes'), svg, shown.length < nodes.length ? h('p', { class: 'muted small' }, `Showing ${shown.length} of ${nodes.length}.`) : null);
}

// ---------- projects, coming up, settings ----------

async function projects(el) {
  const d = await api('/api/knowledge/projects');
  const detail = h('div', {});
  el.append(d.projects.length ? h('div', { class: 'grid' }, d.projects.map((p) => h('section', { class: 'card' },
    h('div', { class: 'row between' }, h('strong', {}, `📌 ${p.title}`), pill(p.status || 'project', p.status === 'active' ? 'green' : 'gray')), p.goal ? h('p', { class: 'small' }, p.goal) : null,
    p.nextActions.length ? h('div', {}, h('div', { class: 'muted small' }, 'Next'), h('ul', {}, p.nextActions.map((a) => h('li', { class: 'small' }, a)))) : h('p', { class: 'muted small' }, 'No next actions recorded.'),
    h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { location.hash = `#/knowledge/search?note=${encodeURIComponent(p.ref)}`; }) }, 'Open the note')))) : card(null, empty('No projects in the Second Brain yet.')), detail);
}

async function coming(el) {
  const [ov, tl] = await Promise.all([api('/api/knowledge/overview'), api('/api/knowledge/timeline')]);
  const row = (t) => h('li', { class: 'row between' }, h('span', {}, h('strong', {}, `${icon(t.type)} ${t.title}`), h('span', { class: 'muted small' }, ` ${t.date}${t.end && t.end !== t.date ? ` to ${t.end}` : ''}`)), t.status ? pill(t.status, t.status === 'booked' ? 'green' : 'gray') : null);
  el.append(h('div', { class: 'grid' },
    card('Coming up', ov.comingUp.length ? h('ul', { class: 'list' }, ov.comingUp.map(row)) : empty('Nothing dated is coming up.')),
    card('Recently added', ov.recentlyAdded.length ? h('ul', { class: 'list' }, ov.recentlyAdded.map((k) => h('li', {}, `${icon(k.type)} `, h('a', { href: `#/knowledge/search?note=${encodeURIComponent(k.ref)}` }, k.title), h('span', { class: 'muted small' }, ` ${nice(k.type)}`)))) : empty('Nothing new.')),
    card('Needs your attention', h('p', {}, ov.needsReview ? `${ov.needsReview} item${ov.needsReview === 1 ? '' : 's'} waiting for your review in the Brain. Decisions are made in the Brain's own app (Jango AI), not here.` : 'Nothing is waiting for review in the Brain.'),
      ov.renewalsDue.length ? h('ul', {}, ov.renewalsDue.map((w) => h('li', { class: 'small' }, `${w.title}${w.date ? ` (${w.date})` : ''}`))) : null)),
  card('Timeline', tl.items.length ? h('ul', { class: 'list' }, tl.items.map(row)) : empty('Nothing dated yet.')));
}

async function settings(el, st) {
  const sw = h('input', { type: 'checkbox' });
  sw.checked = Boolean(st.assistantAccess);
  const save = h('button', { class: 'btn primary', onclick: () => button(save, async () => { await post('/api/knowledge/settings', { assistantAccess: sw.checked }); toast('Saved.'); window.dispatchEvent(new Event('hub-refresh')); }) }, 'Save');
  el.append(card('Let the cloud AI read my Second Brain', h('label', { class: 'row' }, sw, 'Allow Claude (in the cloud) to look things up in my notes when I ask'),
    h('p', { class: 'muted small' }, 'Off by default. Your notes are personal, so when this is off, only the AI running on this Mac (Settings > AI engine) can answer questions from them. The Knowledge page here always works, because nothing leaves the Mac. When it is on, only the pieces of notes needed to answer a question are sent.'), save),
    card('How it is connected', h('p', { class: 'small' }, `The Hub reads the Second Brain (${st.brainUrl || 'on this Mac'}) with the Brain's own read-only key from the Keychain. That key cannot add, change or delete anything and cannot reach the encrypted Protected records (health, finance, insurance, tax, legal, identity). Nothing is copied into the Hub.`),
      h('p', {}, h('a', { class: 'btn', href: 'http://127.0.0.1:8720', target: '_blank', rel: 'noopener' }, 'Open the Brain (Jango AI)'))));
}
