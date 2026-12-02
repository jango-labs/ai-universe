import { h, card, empty, pill, modal, when, toast } from '../lib.js';
import { api, act, button } from '../api.js';

export async function render(el) {
  const date = h('input', { type: 'date' });
  const body = h('div', {});
  el.append(h('h1', {}, 'What happened'), h('p', { class: 'muted' }, 'Built only from the Hub\'s activity log, so it cannot say anything that did not happen.'), h('div', { class: 'row' }, h('label', {}, 'Day: ', date), h('button', { class: 'btn small', onclick: () => load() }, 'Show'), h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { const r = await act('undo_last', {}); if (r) window.dispatchEvent(new Event('hub-refresh')); }) }, 'Undo the last change')), body);
  async function load() {
    const s = await api(`/api/audit/summary${date.value ? `?date=${date.value}` : ''}`);
    body.replaceChildren(
      card(`Changed (${s.changed.length})`, s.changed.length ? [h('p', { class: 'muted' }, Object.entries(s.counts).map(([k, v]) => `${v} ${k}`).join(' · ')), h('ul', { class: 'list' }, s.changed.map((c) => h('li', { class: 'row between' }, h('span', {}, c.what, h('div', { class: 'muted small' }, `${when(c.at)} · allowed by ${c.by}`)), h('button', { class: 'btn small', onclick: async () => { const e = await api(`/api/audit/explain?ref=${encodeURIComponent(c.auditId)}`); modal({ title: 'Why did this happen?', body: [h('p', {}, e.text), h('ul', { class: 'small' }, e.chain.map((x) => h('li', {}, `${when(x.at)}: ${x.what}. Trigger: ${x.trigger}. ${x.approvedBy}.`)))], actions: [{ label: 'Close' }] }); } }, 'Why?'))))] : empty('Nothing was changed.')),
      card('Waiting for you', s.awaiting.confirmations.length || s.awaiting.reviewQueue || s.awaiting.memoryProposals ? h('ul', {}, s.awaiting.confirmations.length ? h('li', {}, `${s.awaiting.confirmations.length} proposal(s) to approve`) : null, s.awaiting.reviewQueue ? h('li', {}, `${s.awaiting.reviewQueue} Review Queue item(s)`) : null, s.awaiting.memoryProposals ? h('li', {}, `${s.awaiting.memoryProposals} proposed preference(s)`) : null) : empty('Nothing.')),
      card('What it looked at', s.read.length ? h('ul', {}, s.read.map((r) => h('li', {}, `${r.count} ${r.source.replace(':', ' (').replace(/$/, r.source.includes(':') ? ')' : '')}`))) : empty('Nothing.')),
      card('Problems', s.problems.length ? h('ul', {}, s.problems.map((p) => h('li', {}, p.what))) : h('p', {}, pill('None', 'green'))));
  }
  await load();
  const rec = await api('/api/audit/recent?limit=30');
  el.append(card('Latest entries', h('ul', { class: 'list' }, rec.rows.map((r) => h('li', {}, h('span', { class: 'muted small' }, when(r.at)), '  ', h('code', {}, r.tool), ' ', pill(r.result, r.result === 'success' ? 'green' : r.result === 'pending' ? 'amber' : r.result === 'prepared' ? 'blue' : 'red'))))));
}
