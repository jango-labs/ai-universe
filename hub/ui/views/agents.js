import { h, card, pill, clear } from '../lib.js';
import { api } from '../api.js';
import { tabs as agent1Tabs } from './agent1.js';
import { tabs as travelTabs } from './travel.js';
import { tabs as healthTabs } from './health.js';
import { tabs as photographyTabs } from './photography.js';
import { tabs as knowledgeTabs } from './knowledge.js';
import { tabs as mealsTabs } from './meals.js';
import { tabs as houseTabs } from './house.js';
import { tabs as paperworkTabs } from './paperwork.js';
import { tabs as purchasesTabs } from './purchases.js';
import { tabs as moneyTabs } from './money.js';

export async function render(el, { id, tab }) {
  if (!id) return list(el);
  const { agent, ...rest } = await api(`/api/agents/${id}`);
  el.append(h('p', {}, h('a', { href: '#/agents' }, '← All agents')));
  el.append(h('div', { class: 'row between' }, h('h1', {}, `Agent ${agent.number}: ${agent.name}`), agent.status === 'live' ? pill('Live', 'green') : pill('Not built yet', 'gray')));
  el.append(h('p', { class: 'muted' }, agent.purpose));
  if (agent.status !== 'live') {
    el.append(card('What it will need', h('p', {}, agent.relies)),
      h('div', { class: 'banner blue' }, 'This agent has not been built. The design lists it for later, after the Schedule agent has been used for a while. Nothing here is active, and it cannot see or do anything.'));
    return;
  }
  const names = id === 'purchases' ? purchasesTabs() : id === 'finance' ? moneyTabs() : id === 'home' ? houseTabs() : id === 'admin' ? paperworkTabs() : id === 'health' ? healthTabs() : id === 'travel' ? travelTabs() : id === 'photography' ? photographyTabs() : id === 'knowledge' ? knowledgeTabs() : id === 'meals' ? mealsTabs() : agent1Tabs();
  const cur = names.find((t) => t.id === tab) ? tab : 'overview';
  el.append(h('div', { class: 'tabs', role: 'tablist' }, names.map((t) => h('button', { class: t.id === cur ? 'on' : '', role: 'tab', onclick: () => { location.hash = `#/agents/${id}/${t.id}`; } }, t.label))));
  const body = h('div', {});
  el.append(body);
  await names.find((t) => t.id === cur).render(body, { agent, ...rest });
}

async function list(el) {
  const { agents } = await api('/api/agents');
  el.append(h('h1', {}, 'Agents'), h('p', { class: 'muted' }, `Each agent is a role with its own purpose, tools and permissions, all sharing one private Hub. Agents never read one another\'s data; they pass messages. ${agents.filter((a) => a.status === 'live').length} are built so far; the rest are the roadmap.`));
  el.append(h('div', { class: 'grid' }, agents.map((a) => {
    const live = a.status === 'live';
    const c = h(live ? 'a' : 'div', { class: `card ${live ? 'link' : 'planned'}`, ...(live ? { href: `#/agents/${a.id}`, style: 'text-decoration:none;color:inherit' } : {}) },
      h('div', { class: 'row between' }, h('strong', {}, `Agent ${a.number}`), live ? pill('Live', 'green') : pill('Not built yet')),
      h('h3', { style: 'margin-top:.3rem' }, a.name), h('p', { class: 'muted small' }, a.purpose),
      live ? h('p', { class: 'small' }, `${a.tools} tools · ${a.standingPermissions} automatic permission(s) · ${a.waitingForYou} waiting for you`) : h('a', { href: `#/agents/${a.id}`, class: 'small' }, 'What it will do'));
    return c;
  })));
  await ecosystem(el, agents);
}

/** One picture of how the agents share things, so the Hub reads as one system and not a set of apps. */
async function ecosystem(el, agents) {
  const eco = await api('/api/ecosystem');
  const name = (id) => agents.find((a) => a.id === id)?.name.replace(/ (Manager|Coordinator|Planner|&).*$/, '') || id;
  const row = (x) => h('li', {},
    h('div', { class: 'row between' }, h('strong', {}, x.label), pill(x.uses7d ? `${x.uses7d} this week` : 'not used this week', x.uses7d ? 'green' : 'gray')),
    h('div', { class: 'small' }, `${name(x.from)} → ${name(x.to)}`, h('span', { class: 'muted' }, `  ${x.detail}`)), x.lastSummary ? h('div', { class: 'muted small' }, `Last: ${x.lastSummary}`) : null);
  el.append(h('h2', { style: 'margin-top:1.6rem' }, 'How your agents work together'),
    h('p', { class: 'muted' }, 'The agents are not separate apps. They share one set of records, and a short list of agreed hand-overs between them. Nothing crosses that is not on this list, and every use is written to the activity log.'),
    h('div', { class: 'grid' },
      card('Shared by every agent', h('ul', { class: 'list' }, eco.shared.map((x) => h('li', {}, h('strong', {}, x.name), h('div', { class: 'muted small' }, x.detail))))),
      card('Hand-overs between agents', h('ul', { class: 'list' }, eco.handshakes.map(row)))));
}
