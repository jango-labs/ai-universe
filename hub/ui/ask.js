// The Ask box: one bar on every page, and a side panel where you talk to the agents.
import { h, pill, toast } from './lib.js';
import { api, post, confirmProposal } from './api.js';
import { orb } from './presence.js';

const AGENTS = [['auto', 'Any'], ['schedule', 'Schedule'], ['travel', 'Travel'], ['health', 'Health'], ['photography', 'Photography'], ['knowledge', 'Knowledge'], ['meals', 'Meals'], ['home', 'House'], ['admin', 'Paperwork'], ['purchases', 'Purchases'], ['finance', 'Money']];
const ENGINES = [['auto', 'Automatic'], ['local', 'This Mac'], ['cloud', 'Claude']];
const SUGGESTIONS = {
  auto: ['What is on my calendar this week?', 'How have I been sleeping lately?', 'What do I need to do before my next trip?'],
  schedule: ['What is on my calendar this week?', 'What is at risk this week?', 'When can I take a long walk this weekend?'],
  travel: ['What do I need to do before my next trip?', 'Is my itinerary OK? Anything missing?', 'When should I leave for the airport?'],
  meals: ['Plan my dinners for this week', 'What should I cook tonight?', 'Make me a grocery list for the week'],
  knowledge: ['What do I know about my Cabo trip?', 'What is in my notes about the sofa I bought?', 'What projects am I working on?'],
  purchases: ['What am I researching to buy?', 'Compare the products in my lens search', 'What did I pay for my last big purchase?'],
  finance: ['What is coming out in the next 30 days?', 'How much have I spent this month?', 'Which bills are due this week?'],
  home: ['What is due around the house?', 'When is the furnace filter due?', 'What falls due at home while I am away?'],
  admin: ['What is expiring in the next 90 days?', 'When does my passport expire?', 'What subscriptions do I have, and what do they cost?'],
  photography: ['When is golden hour this weekend?', 'Plan a sunset shoot for me this week', 'What evenings am I free for blue hour?'],
  health: ['How have I been sleeping lately?', 'Has my resting heart rate changed from my usual?', 'Summarize my most recent lab results.', 'How consistent have my workouts been this month?'],
};

const store = {
  get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private window */ } },
};

const state = { thread: [], agent: 'auto', restore: null, engine: store.get('ask.engine', 'auto'), busy: false, open: false };
let drawer, list, input, sendBtn, status, opener;

function bubble(m) {
  if (m.role === 'me') return h('div', { class: 'bubble me' }, m.text);
  const b = h('div', { class: 'bubble bot' });
  const tags = [];
  if (m.agent) tags.push(pill(`${m.agent[0].toUpperCase()}${m.agent.slice(1)} agent`, 'blue'));
  if (m.engine) tags.push(pill(m.engine.kind === 'local' ? `On this Mac${m.seconds ? ` · ${m.seconds}s` : ''}` : `Claude (cloud)${m.seconds ? ` · ${m.seconds}s` : ''}`, m.engine.kind === 'local' ? 'green' : 'gray'));
  if (tags.length) b.append(h('div', { class: 'row small', style: 'margin-bottom:.3rem' }, tags));
  b.append(h('div', {}, m.text));
  if (m.ungrounded?.length) b.append(h('p', { class: 'small' }, pill(`Check: ${m.ungrounded.join(', ')} was not found in your data`, 'amber')));
  if (m.corrected) b.append(h('p', { class: 'small' }, pill('The Hub corrected an overstated reply: nothing has actually been changed yet.', 'amber')));
  for (const p of m.pending || []) b.append(h('div', { class: 'approval' }, h('p', { class: 'small' }, String(p.description).split('\n')[0]), h('button', { class: 'btn primary small', onclick: () => confirmProposal(p, () => window.dispatchEvent(new Event('hub-refresh'))) }, 'Review & decide')));
  if (m.help) b.append(h('p', { class: 'small' }, h('a', { href: m.help.href, onclick: close }, m.help.text)));
  if (m.steps?.length) b.append(h('details', { class: 'small muted' }, h('summary', {}, `What it looked at (${m.steps.length})`), h('ul', {}, m.steps.map((s) => h('li', {}, `${s.tool.replace(/_/g, ' ')}: ${s.status.replace(/_/g, ' ')}`)))));
  return b;
}

function redraw() {
  if (!list) return;
  list.replaceChildren();
  if (!state.thread.length) {
    list.append(h('p', { class: 'muted' }, 'Ask in plain words. Pick an agent above, or leave it on Any and the Hub chooses. Anything that would change something is shown to you first.'),
      h('div', { class: 'chips' }, (SUGGESTIONS[state.agent] || SUGGESTIONS.auto).map((q) => h('button', { class: 'chip', onclick: () => send(q) }, q))));
  } else for (const m of state.thread) list.append(bubble(m));
  list.scrollTop = list.scrollHeight;
}

async function send(text) {
  text = String(text || '').trim();
  if (!text || state.busy) return;
  open();
  state.thread.push({ role: 'me', text });
  input.value = '';
  state.busy = true; sendBtn.disabled = true;
  redraw();
  const t0 = Date.now();
  const tick = setInterval(() => { status.textContent = `Thinking… ${Math.round((Date.now() - t0) / 1000)}s${state.engine !== 'cloud' ? ' (a model on this Mac can take up to a minute)' : ''}`; }, 1000);
  status.textContent = 'Thinking…';
  try {
    const history = state.thread.slice(0, -1).filter((m) => m.text && !m.help).slice(-6).map((m) => ({ role: m.role === 'me' ? 'user' : 'assistant', text: m.text }));
    const r = await post('/api/chat', { message: text, agent: state.agent === 'auto' ? undefined : state.agent, engine: state.engine, history });
    if (r.unavailable) state.thread.push({ role: 'bot', text: `The AI is not available right now: ${r.unavailable}\n\nNothing was changed.`, engine: r.engine, help: { href: '#/settings', text: 'Open AI settings' } });
    else if (r.blocked) state.thread.push({ role: 'bot', agent: r.agent, engine: r.engine, text: r.blocked, help: { href: '#/settings', text: 'Open AI settings' } });
    else state.thread.push({ role: 'bot', agent: r.agent, engine: r.engine, seconds: r.seconds, text: r.reply, pending: r.pending, corrected: r.corrected, ungrounded: r.ungrounded, steps: r.steps });
  } catch (e) { toast(e.message, 'error'); state.thread.pop(); }
  finally { clearInterval(tick); status.textContent = ''; state.busy = false; sendBtn.disabled = false; if (state.restore !== null) { state.agent = state.restore; state.restore = null; syncSegs(); } redraw(); input.focus(); }
}

function seg(options, current, onPick) {
  return h('div', { class: 'seg', role: 'group' }, options.map(([v, t]) => h('button', { class: v === current ? 'on' : '', 'aria-pressed': String(v === current), onclick: () => onPick(v) }, t)));
}

function build() {
  if (drawer) return;
  input = h('textarea', { placeholder: 'Ask a question…', 'aria-label': 'Your question', rows: 1, onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input.value); } } });
  sendBtn = h('button', { class: 'btn primary', onclick: () => send(input.value) }, 'Ask');
  status = h('div', { class: 'muted small', 'aria-live': 'polite', style: 'min-height:1.2rem' });
  list = h('div', { class: 'ask-thread', 'aria-live': 'polite' });
  const agentSeg = h('div', {}); const engSeg = h('div', {});
  const drawSegs = () => {
    agentSeg.replaceChildren(h('span', { class: 'muted small' }, 'Ask '), seg(AGENTS, state.agent, (v) => { state.agent = v; state.restore = null; drawSegs(); redraw(); }));
    engSeg.replaceChildren(h('span', { class: 'muted small' }, 'Answered by '), seg(ENGINES, state.engine, (v) => { state.engine = v; store.set('ask.engine', v); drawSegs(); }));
  };
  drawSegs();
  drawer = h('aside', { class: 'drawer', role: 'complementary', 'aria-label': 'Ask the Hub', 'aria-hidden': 'true', inert: '' },
    h('div', { class: 'row between' }, h('h3', { style: 'margin:0' }, 'Ask the Hub'), h('span', { class: 'row' }, h('button', { class: 'btn small', onclick: () => { state.thread = []; redraw(); } }, 'Clear'), h('button', { class: 'btn small', 'aria-label': 'Close', onclick: close }, 'Close'))),
    h('div', { class: 'row', style: 'gap:1rem;margin:.5rem 0' }, agentSeg, engSeg),
    list, status, h('div', { class: 'ask-input' }, input, sendBtn));
  document.body.append(drawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.open) close(); });
  redraw();
}

/** Re-draw the agent and engine selectors from the current choice. */
function syncSegs() {
  drawer.querySelectorAll('.seg').forEach((s, i) => { s.querySelectorAll('button').forEach((b, j) => { b.classList.toggle('on', (i === 0 ? AGENTS : ENGINES)[j][0] === (i === 0 ? state.agent : state.engine)); b.setAttribute('aria-pressed', String(b.classList.contains('on'))); }); });
}

export function open(opts = {}) {
  build();
  // a suggestion chip picks its agent for that one question only; the picker goes back afterwards
  if (opts.agent && AGENTS.some(([v]) => v === opts.agent)) { if (state.restore === null) state.restore = state.agent; state.agent = opts.agent; }
  if (!state.open) opener = document.activeElement;
  state.open = true;
  drawer.removeAttribute('inert'); drawer.classList.add('open'); drawer.setAttribute('aria-hidden', 'false');
  syncSegs();
  redraw();
  setTimeout(() => input.focus(), 50);
  if (opts.question) send(opts.question);
}
export function close() {
  if (!drawer) return;
  state.open = false;
  drawer.classList.remove('open'); drawer.setAttribute('aria-hidden', 'true'); drawer.setAttribute('inert', '');
  if (opener && opener.isConnected) opener.focus();
}

/** The bar shown at the top of every page. */
export function askBar() {
  const q = h('input', { class: 'askbar-input', placeholder: 'Ask your Hub anything…  (press / to start)', 'aria-label': 'Ask your Hub', autocomplete: 'off', onkeydown: (e) => { if (e.key === 'Enter' && q.value.trim()) { const v = q.value; q.value = ''; open({ question: v }); } } });
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    if ((e.key === '/' && !typing) || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) { e.preventDefault(); q.focus(); }
  });
  return h('div', { class: 'askbar' }, h('span', { class: 'askbar-icon' }, orb(40)), q,
    h('button', { class: 'btn small', onclick: () => open() }, 'Open chat'));
}

/** A row of one-tap questions for a page ("Ask about your sleep"). */
export function askChips(agent, questions) {
  return h('div', { class: 'chips' }, questions.map((q) => h('button', { class: 'chip', onclick: () => open({ agent, question: q }) }, q)));
}
