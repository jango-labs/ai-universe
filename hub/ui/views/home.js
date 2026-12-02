import { h, card, empty, pill, when } from '../lib.js';
import { api, post, button } from '../api.js';
import { approvalCard } from './approvals.js';

export async function render(el) {
  const [o, setup, ag] = await Promise.all([api('/api/overview'), api('/api/setup'), api('/api/agents')]);
  const t = o.today;
  el.append(h('h1', {}, 'Today'), h('p', { class: 'muted' }, new Intl.DateTimeFormat(undefined, { timeZone: t.tz, dateStyle: 'full' }).format(new Date(t.generatedAt)), ` (${t.tz})`));

  const trips = await api('/api/travel').catch(() => null);
  if (trips?.nextUp) { const n = trips.nextUp; el.append(h('div', { class: `banner ${n.problems ? 'amber' : 'blue'}` }, h('strong', {}, n.underway ? `${n.name} is under way. ` : `Next trip: ${n.name} ${n.daysAway > 1 ? `in ${n.daysAway} days` : n.daysAway === 1 ? 'tomorrow' : 'today'}. `), n.problems ? `${n.problems} thing${n.problems === 1 ? '' : 's'} to check. ` : '', h('a', { href: `#/trips/${n.id}` }, 'Open it'))); }
  const todo = setup.items.filter((i) => i.required && !i.done);
  if (todo.length) el.append(h('div', { class: 'banner amber' }, h('strong', {}, 'Setup is not finished. '), `${todo.length} required step(s) left. `, h('a', { href: '#/setup' }, 'Continue setup')));
  for (const p of o.health.filter((x) => x.severity === 'important')) el.append(h('div', { class: 'banner red' }, h('strong', {}, p.what), h('div', { class: 'small' }, p.fix)));
  if (t.stale) el.append(h('div', { class: 'banner amber' }, 'The calendar could not be reached, so this may be out of date.'));
  if (t.away) el.append(h('div', { class: 'banner blue' }, `You are marked away (${t.away.from} to ${t.away.to}${t.away.label ? `, ${t.away.label}` : ''}). At-home planning is paused.`));

  if (o.approvals.length) el.append(card(`Waiting for you (${o.approvals.length})`, o.approvals.map((a) => approvalCard(a, () => window.dispatchEvent(new Event('hub-refresh'))))));

  const agenda = h('ul', { class: 'list' });
  if (!t.agenda.length && !t.allDay.length) agenda.append(h('li', { class: 'muted' }, 'Nothing on the calendar today.'));
  for (const a of t.agenda) agenda.append(h('li', {}, h('strong', {}, a.when), '  ', a.title, a.block ? pill('your focus block', 'blue') : null, a.conflict ? pill('overlaps another item', 'red') : null));
  if (t.allDay.length) agenda.append(h('li', {}, h('span', { class: 'muted' }, 'All day: '), t.allDay.join(', ')));
  el.append(card('Your day', agenda, h('p', { class: 'muted small' }, `About ${Math.round(t.freeMinutes / 6) / 10} hours of planning time left today.`)));

  if (t.dueToday.length || t.overdue.length) {
    el.append(card('Tasks',
      t.dueToday.length ? h('div', {}, h('strong', {}, 'Due today'), h('ul', { class: 'list' }, t.dueToday.map((x) => h('li', {}, x.title, x.deadline === 'hard' ? pill('hard deadline', 'red') : null)))) : null,
      t.overdue.length ? h('div', {}, h('strong', {}, `Overdue (${t.overdue.length})`), h('ul', { class: 'list' }, t.overdue.map((x) => h('li', {}, x.title, x.rolledOver >= 3 ? pill(`pushed back ${x.rolledOver}×: do, delegate, defer or drop?`, 'amber') : null)))) : null));
  }
  if (t.conflicts.length || t.headsUp.length || t.routineNotes.length) {
    el.append(card('Needs a look', t.conflicts.map((c) => h('p', {}, pill(c.severity, c.severity === 'critical' ? 'red' : 'amber'), ' ', c.summary)), t.headsUp.map((x) => h('p', {}, 'Heads-up: ', x)), t.routineNotes.map((x) => h('p', {}, x))));
  }

  const brief = o.brief
    ? [h('pre', { style: 'white-space:pre-wrap;font-family:inherit;font-size:1rem;background:none;padding:0' }, o.brief.text), h('p', { class: 'muted small' }, `Written ${o.brief.source === 'ai' ? 'with AI wording, checked against the facts' : 'from a plain template'}.`)]
    : [empty('No brief has been prepared yet. It is made automatically each morning, or make one now.')];
  const mk = h('button', { class: 'btn small', onclick: () => button(mk, async () => { await post('/api/brief/generate', { type: 'daily' }); window.dispatchEvent(new Event('hub-refresh')); }) }, 'Make a fresh brief');
  el.append(card('Morning brief', ...brief, mk));

  el.append(h('h2', {}, 'Your agents'));
  el.append(h('div', { class: 'grid' }, ag.agents.filter((a) => a.status === 'live').map((a) => h('a', { class: 'card link', href: `#/agents/${a.id}`, style: 'text-decoration:none;color:inherit' },
    h('div', { class: 'row between' }, h('strong', {}, `Agent ${a.number}: ${a.name}`), pill('Live', 'green')), h('p', { class: 'muted small' }, a.purpose),
    h('p', { class: 'small' }, `${a.waitingForYou} waiting for you · ${a.standingPermissions} automatic permission(s)`)))),
    h('p', { class: 'muted small' }, `${ag.agents.filter((a) => a.status === 'planned').length} more agents are planned. `, h('a', { href: '#/agents' }, 'See the roadmap')));
}
