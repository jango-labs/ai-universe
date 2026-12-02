import { h, card, empty, levelPill, when } from '../lib.js';
import { api, confirmProposal } from '../api.js';

export function approvalCard(a, onDone) {
  return h('div', { class: 'approval' },
    h('p', {}, String(a.description).split('\n')[0]),
    h('div', { class: 'row between' },
      h('span', { class: 'muted small' }, a.level === 'CONFIRM_ALWAYS' ? 'This kind of change always asks you.' : 'Needs your OK.', a.expiresAt ? ` Expires ${when(a.expiresAt)}.` : ''),
      h('button', { class: 'btn primary small', onclick: () => confirmProposal(a, onDone) }, 'Review & decide')));
}

export async function render(el) {
  const list = await api('/api/confirmations');
  el.append(h('h1', {}, 'Waiting for you'), h('p', { class: 'muted' }, 'The assistant can only propose. Nothing below happens until you approve it here.'));
  const done = () => window.dispatchEvent(new Event('hub-refresh'));
  el.append(card(null, list.length ? list.map((a) => approvalCard(a, done)) : empty('Nothing is waiting for you.')));
  const sum = await api('/api/audit/summary');
  if (sum.awaiting.reviewQueue) el.append(card('Found in your email', h('p', {}, `${sum.awaiting.reviewQueue} item(s) are waiting in your Review Queue.`), h('a', { href: '#/agents/schedule/email' }, 'Open the Review Queue')));
  if (sum.awaiting.memoryProposals) el.append(card('Things it wants to remember', h('p', {}, `${sum.awaiting.memoryProposals} proposed preference(s).`), h('a', { href: '#/agents/schedule/memory' }, 'Review them')));
}
