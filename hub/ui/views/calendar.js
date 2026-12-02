import { h, card, empty, pill, field, modal, toast, clock } from '../lib.js';
import { api, act, button } from '../api.js';

const reload = () => window.dispatchEvent(new Event('hub-refresh'));
const store = {
  get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private window */ } },
};

const LAYERS = [
  ['events', 'Calendar events'], ['tasks', 'Tasks due'], ['routines', 'Routines'], ['commitments', 'Standing commitments'], ['trips', 'Trips'], ['away', 'Away periods'], ['workouts', 'Workouts (Health)'],
];
const DEFAULT_LAYERS = 'events,tasks,routines,commitments,trips,away';
const KIND = {
  event: ['event', 'Event'], task: ['task', 'Task'], routine: ['routine', 'Routine'], commitment: ['commitment', 'Standing'], trip: ['trip', 'Trip'], travel: ['trip', 'Travel'], away: ['away', 'Away'], workout: ['workout', 'Workout'],
};
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const shift = (month, n) => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const label = (month) => { const [y, m] = month.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
const pretty = (date) => { const [y, m, d] = date.split('-').map(Number); return `${DOW[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}, ${MONTHS[m - 1]} ${d}`; };
const timeText = (i) => (i.allDay ? '' : i.time ? `${clock(i.time)}${i.endTime ? `–${clock(i.endTime)}` : ''}` : '');

function chip(it, date, open) {
  const [cls] = KIND[it.kind] || ['event'];
  const span = it.endDate && it.endDate > it.date;
  const showLabel = !span || date === it.date || new Date(`${date}T12:00:00Z`).getUTCDay() === 0;
  const el = h('button', { class: `cal-item k-${cls}${span ? ' span' : ''}${span && date === it.date ? ' span-start' : ''}${span && date === it.endDate ? ' span-end' : ''}${it.projected ? ' proj' : ''}${it.status === 'done' ? ' done' : ''}${it.status === 'overdue' || it.status === 'missed' ? ' late' : ''}`, title: `${it.title}${it.detail ? ` — ${it.detail}` : ''}`, onclick: (e) => { e.stopPropagation(); open(date, it.id); } },
    showLabel ? [!it.allDay && it.time ? h('span', { class: 'cal-time' }, clock(it.time).replace(' AM', 'a').replace(' PM', 'p')) : null, it.recurring ? h('span', { class: 'cal-rep', 'aria-label': 'repeats' }, '↻') : null, h('span', { class: 'cal-title' }, it.title)] : h('span', { class: 'cal-title', 'aria-hidden': 'true' }, ' '));
  return el;
}

export async function render(el, { month: hashMonth }) {
  const today = new Date().toISOString().slice(0, 10);
  const month = /^\d{4}-\d{2}$/.test(hashMonth || '') ? hashMonth : today.slice(0, 7);
  const on = new Set(store.get('cal.layers', DEFAULT_LAYERS).split(',').filter(Boolean));
  let mode = store.get('cal.mode', window.innerWidth < 700 ? 'list' : 'month');
  const body = h('div', {});
  const go = (m) => { location.hash = `#/calendar/${m}`; };
  el.append(h('div', { class: 'row between' }, h('h1', {}, 'Calendar'), h('div', { class: 'row' },
    h('button', { class: 'btn small', 'aria-label': 'Previous month', onclick: () => go(shift(month, -1)) }, '‹'), h('strong', { style: 'min-width:9rem;text-align:center' }, label(month)),
    h('button', { class: 'btn small', 'aria-label': 'Next month', onclick: () => go(shift(month, 1)) }, '›'), h('button', { class: 'btn small', onclick: () => go(today.slice(0, 7)) }, 'Today'),
    h('div', { class: 'seg' }, [['month', 'Month'], ['list', 'List']].map(([v, t]) => h('button', { class: v === mode ? 'on' : '', onclick: () => { mode = v; store.set('cal.mode', v); redraw(); } }, t))))));
  el.append(h('p', { class: 'muted' }, 'Everything in one place: your calendar events (repeating ones included), tasks that fall due, routines, standing commitments, trips and time away. Dashed items are patterns that are not booked yet. Click anything for details.'));
  const chips = h('div', { class: 'row', style: 'margin:.3rem 0 .8rem' });
  el.append(chips, body);

  let data = null;
  const drawChips = () => chips.replaceChildren(...LAYERS.map(([k, t]) => {
    const n = data?.counts?.[k === 'events' ? 'event' : k === 'tasks' ? 'task' : k === 'routines' ? 'routine' : k === 'commitments' ? 'commitment' : k === 'trips' ? 'trip' : k === 'away' ? 'away' : 'workout'];
    return h('button', { class: `layer k-${k === 'trips' ? 'trip' : k === 'tasks' ? 'task' : k === 'events' ? 'event' : k === 'routines' ? 'routine' : k === 'commitments' ? 'commitment' : k === 'away' ? 'away' : 'workout'}${on.has(k) ? ' on' : ''}`, 'aria-pressed': String(on.has(k)), onclick: () => { on.has(k) ? on.delete(k) : on.add(k); store.set('cal.layers', [...on].join(',')); load(); } }, h('span', { class: 'dot' }), t, on.has(k) && n ? h('span', { class: 'layer-n' }, String(n)) : null);
  }));

  const dayModal = (date, focusId) => {
    const its = data.days[date] || [];
    const rows = its.length ? its.map((it) => {
      const [cls, name] = KIND[it.kind] || ['event', 'Item'];
      const bits = [timeText(it), it.endDate && it.endDate > it.date ? `${it.date} to ${it.endDate}` : '', it.detail].filter(Boolean).join(' · ');
      return h('li', { class: focusId === it.id ? 'focus' : '' },
        h('div', { class: 'row' }, h('span', { class: `swatch-k k-${cls}` }), h('strong', {}, it.title), it.recurring ? pill('repeats', 'blue') : null, it.projected ? pill('not booked yet', 'gray') : null, it.status === 'scheduled' ? pill('fixed time', 'green') : null,
          it.status && !['planned', 'projected', 'open', 'scheduled'].includes(it.status) ? pill(it.status, it.status === 'done' ? 'green' : it.status === 'overdue' || it.status === 'missed' ? 'red' : 'gray') : null),
        h('div', { class: 'muted small' }, `${[name, it.source].filter((x, i, a) => a.findIndex((y) => y.toLowerCase().replace(/s$/, '') === x.toLowerCase().replace(/s$/, '')) === i).join(' · ')}${bits ? ` · ${bits}` : ''}`), it.link ? h('a', { class: 'small', href: it.link, onclick: () => document.querySelector('.backdrop')?.remove() }, 'Open') : null);
    }) : [h('li', { class: 'muted' }, 'Nothing on this day.')];
    const title = h('input', { placeholder: 'Quick add: e.g. Dentist cleaning' });
    const time = h('input', { type: 'time', value: '10:00' });
    const addEv = h('button', { class: 'btn small', onclick: () => button(addEv, async () => { if (!title.value.trim()) return; const [hh, mm] = time.value.split(':').map(Number); const end = `${String(Math.min(hh + 1, 23)).padStart(2, '0')}:${String(mm).padStart(2, '0')}`; const r = await act('calendar_create_event', { title: title.value, start: `${date}T${time.value}`, end: `${date}T${end}`, timezone: data.timezone }); if (r) { document.querySelector('.backdrop')?.remove(); reload(); } }) }, 'Add as event');
    const addTk = h('button', { class: 'btn small', onclick: () => button(addTk, async () => { if (!title.value.trim()) return; const r = await act('tasks_create', { title: title.value, due: date, dueAllDay: true, timezone: data.timezone }); if (r) { document.querySelector('.backdrop')?.remove(); reload(); } }) }, 'Add as task due');
    modal({ title: pretty(date), body: [h('ul', { class: 'list' }, rows), h('hr'), h('div', { class: 'row' }, title, time), h('div', { class: 'row' }, addEv, addTk), h('p', { class: 'muted small' }, 'Adding shows you exactly what will happen and asks first.')], actions: [{ label: 'Close' }] });
  };

  const monthGrid = () => {
    const [y, m] = month.split('-').map(Number);
    const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cells = [];
    for (let i = 0; i < firstDow; i++) cells.push(h('div', { class: 'cal-cell pad' }));
    for (let d = 1; d <= dim; d++) {
      const date = `${month}-${String(d).padStart(2, '0')}`;
      const its = data.days[date] || [];
      const MAX = 3;
      const shown = its.slice(0, MAX);
      cells.push(h('div', { class: `cal-cell${date === data.today ? ' today' : ''}`, onclick: () => dayModal(date) },
        h('button', { class: 'cal-num', 'aria-label': `${d}, ${pretty(date)}, ${its.length} item${its.length === 1 ? '' : 's'}`, onclick: (e) => { e.stopPropagation(); dayModal(date); } }, String(d)), ...shown.map((it) => chip(it, date, dayModal)), its.length > MAX ? h('button', { class: 'cal-more', onclick: (e) => { e.stopPropagation(); dayModal(date); } }, `+${its.length - MAX} more`) : null));
    }
    while (cells.length % 7) cells.push(h('div', { class: 'cal-cell pad' }));
    return h('div', { class: 'cal-grid', role: 'group', 'aria-label': `${label(month)} calendar` }, DOW.map((d) => h('div', { class: 'cal-dow', 'aria-hidden': 'true' }, d)), cells);
  };

  const listView = () => {
    const days = Object.entries(data.days).filter(([, v]) => v.length);
    if (!days.length) return card(null, empty('Nothing this month with the layers you have switched on.'));
    return h('div', {}, days.map(([date, its]) => h('section', { class: `card${date === data.today ? ' today-card' : ''}` }, h('h3', {}, pretty(date), date === data.today ? pill('today', 'blue') : null),
      h('ul', { class: 'list' }, its.map((it) => { const [cls, name] = KIND[it.kind] || ['event', 'Item']; return h('li', { class: 'row between' }, h('span', {}, h('span', { class: `swatch-k k-${cls}` }), ' ', timeText(it) ? h('strong', {}, `${timeText(it)}  `) : null, it.title, ' ', it.recurring ? pill('repeats', 'blue') : null, it.projected ? pill('not booked yet', 'gray') : null, h('div', { class: 'muted small' }, `${[name, it.source].filter((x, i, a) => a.findIndex((y) => y.toLowerCase().replace(/s$/, '') === x.toLowerCase().replace(/s$/, '')) === i).join(' · ')}${it.detail ? ` · ${it.detail}` : ''}`)), it.link ? h('a', { href: it.link }, 'Open') : null); })))));
  };

  const redraw = () => {
    if (!data) return;
    drawChips();
    body.replaceChildren(...(data.note ? [h('div', { class: 'banner amber' }, data.note)] : []), mode === 'month' ? monthGrid() : listView(),
      h('div', { class: 'cal-legend' }, [['event', 'Event'], ['task', 'Task due'], ['routine', 'Routine'], ['commitment', 'Standing'], ['trip', 'Trip / travel'], ['away', 'Away'], ['workout', 'Workout']].map(([c, t]) => h('span', { class: 'legend-item' }, h('span', { class: `swatch-k k-${c}` }), t)), h('span', { class: 'legend-item' }, h('span', { class: 'cal-rep' }, '↻'), 'repeats'), h('span', { class: 'legend-item' }, h('span', { class: 'swatch-k proj-sw' }), 'pattern, not booked')));
  };
  const load = async () => {
    body.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
    try { data = await api(`/api/calendar/month?month=${month}&layers=${[...on].join(',')}`); redraw(); } catch (e) { body.replaceChildren(h('div', { class: 'banner red' }, e.message)); }
  };
  drawChips();
  await load();
}
