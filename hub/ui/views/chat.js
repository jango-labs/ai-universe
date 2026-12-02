import { h, card, pill, toast } from '../lib.js';
import { api, post, confirmProposal } from '../api.js';

const history = [];

export async function render(el) {
  const model = await api('/api/model');
  el.append(h('h1', {}, 'Chat'), h('p', { class: 'muted' }, 'Ask in plain words. Everyday time questions go to the Schedule agent ("Put dinner with Maya on Thursday at 7", "What is at risk this week?"); trip questions go to the Travel agent ("Plan a trip to Lisbon Nov 10 to 17"); health questions go to the Health agent ("How has my sleep been?"), but only if you have allowed that in Health > Privacy. Anything that changes something is shown to you for approval first.'));
  if (model.signedIn !== true) {
    el.append(h('div', { class: 'banner amber' }, model.found ? 'The AI is not signed in yet, so chat cannot answer. ' : 'Claude Code was not found on this Mac, so chat cannot answer. ', h('a', { href: '#/setup' }, 'Go to Setup to sign in')));
  }
  const log = h('div', { class: 'chat', 'aria-live': 'polite' });
  for (const m of history) log.append(bubble(m));
  const box = h('textarea', { placeholder: 'Type a message…', 'aria-label': 'Message', onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send.click(); } } });
  const send = h('button', { class: 'btn primary', onclick: async () => {
    const text = box.value.trim();
    if (!text) return;
    box.value = '';
    const me = { role: 'me', text }; history.push(me); log.append(bubble(me));
    const wait = h('div', { class: 'bubble bot muted' }, 'Thinking…'); log.append(wait);
    send.disabled = true;
    try {
      const r = await post('/api/chat', { message: text });
      wait.remove();
      if (r.blocked) { history.push({ role: 'bot', agent: r.agent, text: r.blocked }); log.append(bubble(history[history.length - 1])); return; }
      const bot = r.unavailable ? { role: 'bot', text: `The AI is not available right now: ${r.unavailable}\n\nNothing was changed. Your calendar and Reminders keep working normally.` } : { role: 'bot', agent: r.agent, engine: r.engine, text: r.reply, pending: r.pending, corrected: r.corrected, steps: r.steps };
      history.push(bot); log.append(bubble(bot));
    } catch (e) { wait.remove(); toast(e.message, 'error'); } finally { send.disabled = false; }
  } }, 'Send');
  el.append(log, h('div', { class: 'chatbar' }, box, send));
}

function bubble(m) {
  if (m.role === 'me') return h('div', { class: 'bubble me' }, m.text);
  const b = h('div', { class: 'bubble bot' }, m.agent ? h('div', { class: 'small muted' }, `${m.agent[0].toUpperCase()}${m.agent.slice(1)} agent${m.engine ? ` · ${m.engine.kind === 'local' ? 'on this Mac' : 'Claude (cloud)'}` : ''}`) : null, m.text);
  if (m.corrected) b.append(h('p', { class: 'small' }, pill('The Hub corrected an overstated reply: nothing has actually been changed yet.', 'amber')));
  for (const p of m.pending || []) b.append(h('div', { class: 'approval' }, h('p', { class: 'small' }, String(p.description).split('\n')[0]), h('button', { class: 'btn primary small', onclick: () => confirmProposal(p, () => window.dispatchEvent(new Event('hub-refresh'))) }, 'Review & decide')));
  if (m.steps?.length) b.append(h('details', { class: 'small muted' }, h('summary', {}, `What it looked at (${m.steps.length})`), h('ul', {}, m.steps.map((s) => h('li', {}, `${s.tool.replace(/_/g, ' ')}: ${s.status.replace(/_/g, ' ')}`)))));
  return b;
}
