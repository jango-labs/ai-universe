import { h, card, empty, pill, levelPill, field, modal, toast, when, ago, clock } from '../lib.js';
import { api, post, act, actResult, button } from '../api.js';

const reload = () => window.dispatchEvent(new Event('hub-refresh'));
const short = (v) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > 90 ? `${s.slice(0, 87)}…` : s; };
const today = () => new Date().toISOString().slice(0, 10);

export function tabs() {
  return [
    { id: 'overview', label: 'Overview', render: overview }, { id: 'schedule', label: 'Calendar & tasks', render: schedule }, { id: 'routines', label: 'Routines & travel', render: routines },
    { id: 'email', label: 'From your email', render: email }, { id: 'memory', label: 'Memory & preferences', render: memory }, { id: 'permissions', label: 'Permissions', render: permissions }, { id: 'activity', label: 'Activity', render: activity },
  ];
}

function overview(el, { agent, tools, summaryToday }) {
  el.append(h('div', { class: 'grid' },
    card('What it does', h('ul', {}, agent.responsibilities.map((r) => h('li', {}, r)))),
    card('What it will never do', h('ul', {}, agent.notResponsible.map((r) => h('li', {}, r)))),
    card('What it works with', h('p', {}, agent.relies), h('p', { class: 'muted small' }, `${tools.length} tools, all going through the Hub's safety checks.`)),
    card('Today so far', Object.keys(summaryToday).length ? h('ul', {}, Object.entries(summaryToday).map(([k, v]) => h('li', {}, `${v} ${k}`))) : empty('Nothing has been changed today.'))));
}

async function schedule(el) {
  const tz = (await api('/api/me')).timezone;
  // quick add
  const evTitle = h('input', { placeholder: 'e.g. Dinner with Maya' });
  const evDate = h('input', { type: 'date', value: today() });
  const evStart = h('input', { type: 'time', value: '19:00' });
  const evEnd = h('input', { type: 'time', value: '20:00' });
  const addEv = h('button', { class: 'btn primary', onclick: () => button(addEv, async () => { await act('calendar_create_event', { title: evTitle.value, start: `${evDate.value}T${evStart.value}`, end: `${evDate.value}T${evEnd.value}`, timezone: tz }); evTitle.value = ''; reload(); }) }, 'Add to my Hub calendar');
  const tkTitle = h('input', { placeholder: 'e.g. Renew car registration' });
  const tkDue = h('input', { type: 'date' });
  const tkHard = h('input', { type: 'checkbox' });
  const addTk = h('button', { class: 'btn primary', onclick: () => button(addTk, async () => { await act('tasks_create', { title: tkTitle.value, ...(tkDue.value ? { due: tkDue.value, dueAllDay: true, timezone: tz } : {}), ...(tkHard.checked ? { deadlineType: 'hard' } : {}) }); tkTitle.value = ''; reload(); }) }, 'Add task');
  el.append(h('div', { class: 'grid' },
    card('Add an event', field('What', evTitle), field('Day', evDate), h('div', { class: 'row' }, field('From', evStart), field('To', evEnd)), addEv, h('p', { class: 'muted small' }, 'You will be shown exactly what happens and asked to approve. No one is invited or notified.')),
    card('Add a task', field('What', tkTitle), field('Due (optional)', tkDue), h('label', { class: 'row' }, tkHard, 'This is a hard deadline (something real happens if I miss it)'), addTk)));

  // tasks
  const tasks = h('div', {}, empty('Loading…'));
  el.append(card('Your tasks', tasks));
  const tl = (await actResult('tasks_list', {})) || [];
  tasks.replaceChildren(tl.length ? h('ul', { class: 'list' }, tl.map((t) => h('li', { class: 'row between' }, h('span', {}, t.title, ' ', t.dueLocal ? h('span', { class: 'muted small' }, `due ${t.dueLocal}`) : null, t.deadlineType === 'hard' ? pill('hard deadline', 'red') : null),
    h('button', { class: 'btn small', onclick: async (e) => button(e.target, async () => { await act('tasks_complete', { taskId: t.taskId }); reload(); }) }, 'Mark done')))) : empty('No open tasks.'));

  // conflicts
  const conf = h('div', {}, empty('Checking the next two weeks…'));
  el.append(card('Conflicts and risks (next 14 days)', conf));
  const sc = await actResult('conflicts_scan', {});
  conf.replaceChildren(sc && sc.count ? sc.conflicts.map((c) => h('div', { class: 'approval' }, h('p', {}, pill(c.severity, c.severity === 'critical' || c.severity === 'high' ? 'red' : 'amber'), ' ', c.summary),
    h('p', { class: 'small' }, h('strong', {}, 'Suggestion: '), c.recommendation), h('ul', { class: 'small' }, c.options.map((o) => h('li', {}, o.label))))) : empty('No clashes, overload or deadline risks found.'));

  // find time
  const dur = h('input', { type: 'number', value: '60', min: '5', max: '600' });
  const out = h('div', {});
  const find = h('button', { class: 'btn', onclick: () => button(find, async () => {
    const r = await actResult('calendar_find_slots', { durationMinutes: Number(dur.value), count: 4 });
    out.replaceChildren(r.options.length ? h('ul', { class: 'list' }, r.options.map((o) => h('li', { class: 'row between' }, o.when, h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { await act('timeblock_create', { purpose: 'hold', start: o.start, end: o.end }); reload(); }) }, 'Hold this time')))) : empty(r.message || 'Nothing free with your rules.'));
  }) }, 'Find free time');
  el.append(card('Find time', h('div', { class: 'row' }, field('How many minutes?', dur), find), out));
}

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const CODE = { monday: 'MO', tuesday: 'TU', wednesday: 'WE', thursday: 'TH', friday: 'FR', saturday: 'SA', sunday: 'SU' };
const BYCODE = Object.fromEntries(Object.entries(CODE).map(([d, c]) => [c, d]));

function parseCad(c) {
  const o = Object.fromEntries(String(c).split(';').map((x) => x.split('=')));
  return { freq: (o.FREQ || 'WEEKLY').toUpperCase(), interval: Number(o.INTERVAL || 1), days: o.BYDAY ? o.BYDAY.split(',').map((x) => BYCODE[x.trim().toUpperCase()]).filter(Boolean) : [] };
}

function describeRoutine(r) {
  const c = parseCad(r.cadence);
  const every = c.freq === 'DAILY' ? (c.interval > 1 ? `every ${c.interval} days` : 'every day') : `${c.interval > 1 ? `every ${c.interval} weeks on` : 'weekly on'} ${c.days.map((d) => d.slice(0, 3)).join(', ') || 'any day'}`;
  const win = (r.preferredWindows || []).map((w) => `${w.days.map((d) => d.slice(0, 3)).join('/')} ${clock(w.start)}–${clock(w.end)}`).join('; ') || 'any free time';
  return `${r.durationMinutes} min, ${every}, aiming for ${r.goalPerWeek} a week. Preferred: ${win}. ${r.flexibility === 'fixed' ? 'Fixed' : 'Flexible'}.`;
}

function dayBoxes(selected) {
  return DAYS.map((d) => h('label', { class: 'row', style: 'gap:.25rem' }, h('input', { type: 'checkbox', value: d, checked: selected.includes(d) }), d.slice(0, 3)));
}
const picked = (boxes) => boxes.map((b) => b.querySelector('input')).filter((i) => i.checked).map((i) => i.value);

function editRoutine(r) {
  const cad = parseCad(r.cadence);
  const name = h('input', { value: r.name });
  const notes = h('textarea', {}); notes.value = r.description || '';
  const repeat = h('select', {}, [['WEEKLY', 'On certain days of the week'], ['DAILY', 'Every day']].map(([v, t]) => h('option', { value: v }, t)));
  repeat.value = cad.freq;
  const interval = h('input', { type: 'number', min: '1', max: '4', value: String(cad.interval) });
  const repDays = dayBoxes(cad.days);
  const mins = h('input', { type: 'number', min: '5', max: '480', value: String(r.durationMinutes) });
  const goal = h('input', { type: 'number', min: '1', max: '14', value: String(r.goalPerWeek) });
  const imp = h('select', {}, [[1, 'Nice to have'], [2, 'Normal'], [3, 'Important']].map(([v, t]) => h('option', { value: String(v) }, t)));
  imp.value = String(r.importance);
  const flex = h('select', {}, [['flexible', 'Flexible (can move around)'], ['fixed', 'Fixed (keep to the times)']].map(([v, t]) => h('option', { value: v }, t)));
  flex.value = r.flexibility;
  const until = h('input', { type: 'date', value: r.pausedUntil || '' });
  const wins = h('div', {});
  const addWin = (w = { days: [], start: '06:30', end: '09:00' }) => {
    const boxes = dayBoxes(w.days); const a = h('input', { type: 'time', value: w.start }); const b = h('input', { type: 'time', value: w.end });
    const rowEl = h('div', { class: 'approval', 'data-win': '1' }, h('div', { class: 'row' }, boxes), h('div', { class: 'row' }, field('From', a), field('To', b), h('button', { class: 'btn small', onclick: () => rowEl.remove() }, 'Remove')));
    rowEl._read = () => ({ days: picked(boxes), start: a.value, end: b.value });
    wins.append(rowEl);
  };
  (r.preferredWindows || []).forEach(addWin);
  modal({
    title: `Edit "${r.name}"`,
    body: [field('Name', name), field('Notes (optional)', notes),
      field('Repeats', repeat), h('div', {}, h('span', { class: 'label' }, 'On these days (weekly routines)'), h('div', { class: 'row' }, repDays)), field('Every how many weeks / days?', interval, '1 = every week (or every day). 2 = every other.'),
      h('div', { class: 'row' }, field('Minutes each time', mins), field('Aim for this many times a week', goal)),
      h('div', { class: 'row' }, field('How important', imp), field('How flexible', flex)),
      h('h3', {}, 'Preferred times'), h('p', { class: 'muted small' }, 'The assistant suggests times inside these ranges. Leave empty for any free time.'), wins, h('button', { class: 'btn small', onclick: () => addWin() }, 'Add another time range'),
      field('Pause until (optional)', until, 'A date pauses it until then. Clearing a date resumes it. Use Pause / Resume on the card to switch it off or on.')],
    actions: [{ label: 'Cancel' }, { label: 'Review changes', kind: 'primary', close: false, run: async (close) => {
      try {
        const days = picked(repDays);
        if (repeat.value === 'WEEKLY' && !days.length) throw new Error('Choose at least one day, or switch to "Every day".');
        const cadence = repeat.value === 'DAILY' ? `FREQ=DAILY${Number(interval.value) > 1 ? `;INTERVAL=${interval.value}` : ''}` : `FREQ=WEEKLY${Number(interval.value) > 1 ? `;INTERVAL=${interval.value}` : ''};BYDAY=${days.map((d) => CODE[d]).join(',')}`;
        const windows = [...wins.querySelectorAll('[data-win]')].map((x) => x._read());
        if (windows.some((w) => !w.days.length || !w.start || !w.end)) throw new Error('Each preferred time range needs at least one day and a start and end time.');
        const r2 = await act('routines_update', { routineId: r.id, name: name.value, description: notes.value || null, cadence, durationMinutes: Number(mins.value), goalPerWeek: Number(goal.value), importance: Number(imp.value), flexibility: flex.value, preferredWindows: windows, ...((until.value || null) !== (r.pausedUntil || null) ? { pausedUntil: until.value || null } : {}) });
        if (r2) { close(); reload(); }
      } catch (e) { toast(e.message, 'error'); }
    } }],
  });
}

function deleteRoutine(r) {
  const rem = h('input', { type: 'checkbox' });
  modal({
    title: `Delete "${r.name}"?`,
    body: [h('p', {}, 'This removes the routine and its history. It cannot be undone.'), h('label', { class: 'row' }, rem, 'Also remove its upcoming booked times from my Hub calendar'), h('p', { class: 'muted small' }, 'Times already on your calendar stay unless you tick the box. Only events the Hub made are ever removed.')],
    actions: [{ label: 'Keep it' }, { label: 'Review delete', kind: 'danger', close: false, run: async (close) => { try { const x = await act('routines_delete', { routineId: r.id, removeFutureEvents: rem.checked }); if (x) { close(); reload(); } } catch (e) { toast(e.message, 'error'); } } }],
  });
}

async function routines(el) {
  const list = (await actResult('routines_list', {})) || [];
  const box = h('div', {});
  for (const r of list) {
    box.append(h('div', { class: 'approval' },
      h('div', { class: 'row between' }, h('strong', {}, r.name), r.importance === 3 ? pill('Important', 'blue') : null),
      h('p', {}, r.summary, r.active ? '' : ` (paused${r.pausedUntil ? ` until ${r.pausedUntil}` : ''})`),
      h('p', { class: 'muted small' }, describeRoutine(r)),
      r.question ? h('p', { class: 'banner amber' }, r.question) : null,
      h('div', { class: 'row' }, ['done', 'skipped', 'missed'].map((o) => h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { await act('routines_log_outcome', { routineId: r.id, outcome: o }); reload(); }) }, o === 'done' ? 'I did it' : o === 'skipped' ? 'Skipped it' : 'Missed it')),
        h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { const pl = await actResult('routines_plan', { routineId: r.id }); modal({ title: `Suggested times for "${r.name}"`, body: pl.options.length ? [h('ul', {}, pl.options.map((o) => h('li', {}, o.when))), h('p', { class: 'muted' }, pl.note)] : h('p', {}, pl.note), actions: [{ label: 'Close' }] }); }) }, 'Suggest times'),
        h('button', { class: 'btn small primary', onclick: () => editRoutine(r) }, 'Edit'),
        r.active ? h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { await act('routines_update', { routineId: r.id, active: false }); reload(); }) }, 'Pause') : h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { await act('routines_update', { routineId: r.id, active: true, pausedUntil: null }); reload(); }) }, 'Resume'),
        h('button', { class: 'btn small danger', onclick: () => deleteRoutine(r) }, 'Delete'))));
  }
  el.append(card('Your routines', list.length ? box : empty('No routines yet. The assistant schedules time for them; it does not design the activity.')));
  const name = h('input', { placeholder: 'e.g. Morning run' });
  const mins = h('input', { type: 'number', value: '45', min: '5', max: '480' });
  const goal = h('input', { type: 'number', value: '3', min: '1', max: '14' });
  const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  const boxes = days.map((d) => h('label', { class: 'row', style: 'gap:.25rem' }, h('input', { type: 'checkbox', value: d, checked: ['monday', 'wednesday', 'saturday'].includes(d) }), d.slice(0, 3)));
  const ws = h('input', { type: 'time', value: '06:30' }); const we = h('input', { type: 'time', value: '09:00' });
  const fixedBox = h('input', { type: 'checkbox' });
  const add = h('button', { class: 'btn primary', onclick: () => button(add, async () => {
    const chosen = boxes.map((b) => b.querySelector('input')).filter((i) => i.checked).map((i) => i.value);
    const codes = { monday: 'MO', tuesday: 'TU', wednesday: 'WE', thursday: 'TH', friday: 'FR', saturday: 'SA', sunday: 'SU' };
    await act('routines_create', { name: name.value, cadence: `FREQ=WEEKLY;BYDAY=${chosen.map((d) => codes[d]).join(',')}`, durationMinutes: Number(mins.value), goalPerWeek: Number(goal.value), preferredWindows: [{ days: chosen, start: ws.value, end: we.value }], ...(fixedBox.checked ? { flexibility: 'fixed' } : {}) });
    reload();
  }) }, 'Create routine');
  el.append(card('Add a routine', field('Name', name), h('div', { class: 'row' }, field('Minutes each time', mins), field('Times per week', goal)), h('div', {}, h('span', { class: 'label' }, 'Preferred days'), h('div', { class: 'row' }, boxes)), h('div', { class: 'row' }, field('Between', ws), field('and', we)), h('label', { class: 'row' }, fixedBox, 'This is at a fixed time, like a booked class (the times above ARE when it happens)'), add));

  // away
  const mem = await api('/api/memory');
  const away = mem.facts.filter((f) => f.key.startsWith('state.away:'));
  const from = h('input', { type: 'date' }); const to = h('input', { type: 'date' }); const label = h('input', { placeholder: 'e.g. India (optional)' });
  const set = h('button', { class: 'btn primary', onclick: () => button(set, async () => { const r = await act('away_state_set', { action: 'set', from: from.value, to: to.value, ...(label.value ? { label: label.value } : {}) }); if (r?.result?.note) modal({ title: 'Away period set', body: [h('p', {}, r.result.note), r.result.conflicts?.length ? h('ul', {}, r.result.conflicts.map((c) => h('li', {}, c.summary, h('div', { class: 'muted small' }, c.options[0])))) : null], actions: [{ label: 'OK' }] }); reload(); }) }, 'Mark me as away');
  el.append(card('Travel and away periods',
    away.length ? h('ul', { class: 'list' }, away.map((a) => h('li', { class: 'row between' }, `${a.value.from} to ${a.value.to}${a.value.label ? ` (${a.value.label})` : ''}`, h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { await act('away_state_set', { action: 'clear', id: a.key.slice('state.away:'.length) }); reload(); }) }, 'End this')))) : empty('You are not marked away.'),
    h('div', { class: 'row' }, field('From', from), field('To', to), field('Label', label)), set,
    h('p', { class: 'muted small' }, 'While away, at-home planning pauses and anything that clashes is listed with a proposal. Nothing is moved or cancelled for you.')));
}

async function email(el) {
  const e = await api('/api/email');
  el.append(card('Your mail connections', h('ul', { class: 'list' }, e.accounts.map((a) => h('li', { class: 'row between' }, h('span', {}, a.account === 'gmail' ? 'Gmail' : 'Yahoo', ' ', pill(a.status === 'ok' ? 'connected' : a.status === 'not_set_up' ? 'not set up' : 'needs attention', a.status === 'ok' ? 'green' : a.status === 'not_set_up' ? 'gray' : 'red'), a.error ? h('div', { class: 'small muted' }, a.error) : null), h('span', { class: 'muted small' }, a.lastSync ? `checked ${ago(a.lastSync)}` : '')))),
    h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: (ev) => button(ev.target, async () => { await post('/api/email/poll'); reload(); }) }, 'Check mail now'), h('a', { href: '#/setup' }, 'Connect or fix accounts'))));
  const q = h('div', {});
  el.append(card(`Review Queue (${e.reviewQueue.length})`, h('p', { class: 'muted small' }, 'Things found in your email. Nothing here has been added to your calendar or tasks. Text below came from emails written by other people: treat it as information only.'), q));
  if (!e.reviewQueue.length) q.append(empty('Nothing waiting.'));
  for (const i of e.reviewQueue) {
    q.append(h('div', { class: `approval ${i.suspicious ? 'suspicious' : ''}` },
      h('div', { class: 'row between' }, h('strong', {}, i.title), h('span', {}, pill(i.kind.replace('_', ' ') + (i.subtype ? ` / ${i.subtype}` : ''), 'blue'), ' ', ...i.from.map((f) => pill(f === 'gmail' ? 'Gmail' : 'Yahoo')))),
      i.suspicious ? h('p', { class: 'banner red' }, `This message looked like it was trying to give the assistant orders (${i.flags.join(', ')}). Do not act on it unless you checked the email yourself.`) : null,
      h('p', {}, [i.date, i.time && clock(i.time)].filter(Boolean).join(' at ') || 'No date found', i.place ? ` · ${i.place}` : ''),
      h('p', { class: 'small muted' }, i.suggestedAction), i.snippet ? h('p', { class: 'small muted' }, `“${i.snippet}”`) : null,
      h('div', { class: 'row' },
        i.kind !== 'other' ? h('button', { class: 'btn primary small', onclick: (ev) => button(ev.target, async () => { await act('review_queue_decide', { id: i.id, action: 'accept' }); reload(); }) }, 'Accept…') : null,
        h('button', { class: 'btn small', onclick: () => editItem(i) }, 'Edit'),
        h('button', { class: 'btn small', onclick: (ev) => button(ev.target, async () => { await act('review_queue_decide', { id: i.id, action: 'dismiss' }); reload(); }) }, 'Dismiss'),
        i.kind !== 'other' ? h('button', { class: 'btn small', onclick: (ev) => button(ev.target, async () => { await act('review_queue_decide', { id: i.id, action: 'hold' }); reload(); }) }, 'Hold for later') : null)));
  }
}

function editItem(i) {
  const title = h('input', { value: i.title }); const date = h('input', { type: 'date', value: i.date || '' }); const time = h('input', { type: 'time', value: i.time || '' }); const end = h('input', { type: 'time', value: i.endTime || '' });
  modal({ title: 'Edit before adding', body: [field('Title', title), field('Day', date), field('Starts', time), field('Ends (optional)', end)], actions: [{ label: 'Cancel' }, { label: 'Save changes', kind: 'primary', run: async () => { try { await act('review_queue_decide', { id: i.id, action: 'edit', edits: { title: title.value, date: date.value || null, time: time.value || null, endTime: end.value || null } }); reload(); } catch (e) { toast(e.message, 'error'); } } }] });
}

async function memory(el) {
  const m = await api('/api/memory');

  const proposals = m.proposals.map((p) => {
    const yes = h('button', { class: 'btn primary small', onclick: (e) => button(e.target, async () => { await act('context_apply_update', { proposalId: p.id }); reload(); }) }, 'Remember this');
    const no = h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { await act('context_reject_update', { proposalId: p.id }); reload(); }) }, 'No thanks');
    return h('div', { class: 'approval' },
      h('p', {}, h('strong', {}, p.key.replace('.', ': ')), ' → ', short(p.value)),
      p.reason ? h('p', { class: 'small muted' }, p.reason) : null,
      h('p', { class: 'small muted' }, `Learned by ${p.source}. It is not used until you approve it.`),
      h('div', { class: 'row' }, yes, no));
  });
  el.append(card(`Waiting for your OK (${m.proposals.length})`, proposals.length ? proposals : empty('Nothing proposed right now. Habits it notices appear here, never applied without you.')));

  const facts = m.facts.filter((f) => !f.key.startsWith('state.away:'));
  const rows = facts.map((f) => {
    const change = h('button', { class: 'btn small', onclick: () => changeFact(f) }, 'Change');
    const forget = h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { await act('memory_delete', { id: f.id }); reload(); }) }, 'Forget');
    return h('tr', {}, h('td', {}, f.key), h('td', {}, short(f.value)), h('td', {}, h('div', { class: 'row' }, change, forget)));
  });
  const table = h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'What'), h('th', {}, 'Value'), h('th', {}, ''))), h('tbody', {}, rows));
  el.append(card('What it knows', facts.length ? table : empty('Nothing saved yet. Use Setup to answer the preference questions.'),
    h('p', { class: 'small muted' }, 'Forgetting removes it and its history. A copy is kept 30 days in case you change your mind.')));

  if (m.patterns.length) {
    const items = m.patterns.map((p) => h('li', {}, p.description, ' ', pill(p.status, p.status === 'approved' ? 'green' : p.status === 'rejected' ? 'gray' : 'amber')));
    el.append(card('Habits noticed', h('ul', { class: 'list' }, items)));
  }
}

function changeFact(f) {
  const ta = h('textarea', {});
  ta.value = JSON.stringify(f.value, null, 1);
  modal({
    title: `Change ${f.key}`,
    body: [h('p', { class: 'muted small' }, 'Enter the new value (JSON).'), ta],
    actions: [
      { label: 'Cancel' },
      { label: 'Save', kind: 'primary', run: async () => { try { await act('memory_correct', { id: f.id, value: JSON.parse(ta.value) }); reload(); } catch (e) { toast(e.message, 'error'); } } },
    ],
  });
}

async function permissions(el, { tools, standingPermissions }) {
  const starter = [
    ['Add tasks and reminders I ask for, without asking each time', 'tasks_create', [{ field: 'list', op: 'eq', value: 'inbox' }]],
    ['Mark tasks done when I say so, without asking each time', 'tasks_complete', [{ field: 'action', op: 'eq', value: 'complete' }]],
    ['Add time blocks for tasks I asked it to schedule, without asking each time', 'timeblock_create', [{ field: 'purpose', op: 'eq', value: 'task' }]],
  ];
  el.append(card('Let it do small things automatically', h('p', { class: 'muted small' }, 'Optional, and best after a week of watching how it behaves. Each one is narrow, you can switch it off any time, and it never applies to anything that came from an email.'),
    starter.map(([label, tool, scope]) => h('div', { class: 'row between', style: 'padding:.4rem 0' }, label, h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { await act('permissions_grant', { description: label, agent: 'schedule', tool, scope }); reload(); }) }, 'Allow')))));
  el.append(card(`Automatic permissions you have given (${standingPermissions.length})`, standingPermissions.length ? h('ul', { class: 'list' }, standingPermissions.map((g) => h('li', { class: 'row between' }, h('span', {}, g.description, h('div', { class: 'muted small' }, `used ${g.timesUsed} times · to be reviewed ${g.reviewDueAt.slice(0, 10)}`)), h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { await act('permissions_revoke', { grantId: g.id }); reload(); }) }, 'Switch off')))) : empty('None. Everything that changes something asks you first.')));
  el.append(card('Everything it can do', h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Action'), h('th', {}, 'What happens'))), h('tbody', {}, tools.map((t) => h('tr', {}, h('td', {}, h('code', {}, t.name)), h('td', {}, levelPill(t.level), t.variesByItem ? h('span', { class: 'muted small' }, ' (stricter for repeating events, other people\'s events and things you did not create)') : null, h('div', { class: 'small muted' }, t.description))))))));
}

async function activity(el, { recent }) {
  el.append(card('Recent activity', recent.length ? h('ul', { class: 'list' }, recent.map((r) => h('li', {}, h('span', { class: 'muted small' }, when(r.at)), '  ', h('code', {}, r.tool), ' ', pill(r.result, r.result === 'success' ? 'green' : r.result === 'pending' ? 'amber' : r.result === 'prepared' ? 'blue' : 'red'), h('span', { class: 'muted small' }, ` — ${r.by}`)))) : empty('Nothing yet.'), h('p', {}, h('a', { href: '#/activity' }, 'See the full "what happened" report'))));
}
