import { h, card, empty, pill, field, modal, toast, clock } from '../lib.js';
import { api, post, act, actResult, button } from '../api.js';
import { statusPill, dates, countdown, uploadForm, docList } from './travel.js';

const reload = () => window.dispatchEvent(new Event('hub-refresh'));
const KIND = { flight: 'Flight', lodging: 'Stay', ground: 'Transport', activity: 'Activity', other: 'Other' };
const SEV = { problem: ['Problem', 'red'], warn: ['Check', 'amber'], info: ['Note', 'gray'] };

export async function render(el, { id }) {
  if (!id) { location.hash = '#/trips'; return; }
  const t = await api(`/api/travel/trips/${id}`);
  const tr = t.trip;
  el.append(h('p', {}, h('a', { href: '#/trips' }, '← All trips')));
  el.append(h('div', { class: 'row between' }, h('h1', {}, tr.name), statusPill(tr.status)));
  el.append(h('p', { class: 'muted' }, [tr.destination, dates(tr), t.nights ? `${t.nights} night${t.nights === 1 ? '' : 's'}` : null, tr.international ? 'international' : null, t.countdownDays !== null ? countdown(t.countdownDays) : null].filter(Boolean).join(' · ')));
  if (tr.marksAway) el.append(h('div', { class: 'banner blue' }, `You are marked away ${tr.startDate} to ${tr.endDate} for this trip, so the Schedule agent is not planning at-home items then.`));
  else if (['booked', 'active'].includes(tr.status) && t.awayConflicts.length) el.append(h('div', { class: 'banner blue' }, `You already have an away period (${t.awayConflicts[0].from} to ${t.awayConflicts[0].to}) that covers these dates, so no second one was made.`));
  else if (tr.startDate) el.append(h('div', { class: 'banner gray' }, 'This trip does not mark you away yet. It will once its status is Booked.'));

  el.append(actions(t));
  el.append(issues(t));
  el.append(itinerary(t));
  el.append(checklist(t));
  el.append(documentsCard(t));
  el.append(departure(t));
}

function actions(t) {
  const tr = t.trip;
  const cal = h('button', { class: 'btn', onclick: () => button(cal, async () => { const r = await act('travel_calendar_sync', { tripId: tr.id }); if (r) reload(); }) }, tr.onCalendar ? 'Update my Hub calendar' : 'Put it on my Hub calendar');
  const edit = h('button', { class: 'btn', onclick: () => editTrip(t) }, 'Edit trip');
  const add = h('button', { class: 'btn primary', onclick: () => partForm(t, null) }, 'Add a flight, stay or plan');
  const cancel = h('button', { class: 'btn', onclick: () => button(cancel, async () => { const r = await act('travel_trip_cancel', { tripId: tr.id }); if (r) reload(); }) }, 'Cancel trip');
  const del = h('button', { class: 'btn danger', onclick: () => button(del, async () => { const r = await act('travel_trip_delete', { tripId: tr.id }); if (r?.status === 'ok') { location.hash = '#/trips'; reload(); } }) }, 'Delete trip');
  return h('div', { class: 'row', style: 'flex-wrap:wrap;margin:.6rem 0' }, add, cal, edit, tr.status === 'cancelled' ? null : cancel, del);
}

function issues(t) {
  if (!t.issues.length) return card('Anything to check?', h('p', {}, 'Nothing found. Everything on this trip lines up.'));
  return card(`Things to check (${t.issues.filter((i) => i.severity !== 'info').length})`, h('ul', { class: 'list' }, t.issues.map((i) => h('li', {}, pill(...SEV[i.severity]), ' ', i.message))),
    h('p', { class: 'muted small' }, 'These are checks on what is entered here. They do not know about delays, airline schedule changes or entry rules; check the official sources for those.'));
}

function itinerary(t) {
  const segById = new Map(t.segments.map((s) => [s.id, s]));
  const body = t.days.length ? t.days.map((d) => h('div', { style: 'margin:.7rem 0' },
    h('strong', {}, d.label),
    d.items.length ? h('ul', { class: 'list' }, d.items.map((i) => {
      const s = segById.get(i.id);
      return h('li', { class: 'row between' },
        h('span', {}, i.time ? h('strong', {}, `${clock(i.time)}  `) : null, pill(KIND[i.kind] || i.kind), ' ', i.title, ' ', i.status === 'planned' ? pill('not booked yet', 'amber') : null, i.detail ? h('div', { class: 'muted small' }, i.detail) : null, s?.confirmation ? ref(s) : null),
        s ? h('span', { class: 'row' }, h('button', { class: 'btn small', onclick: () => partForm(t, s) }, 'Edit'), h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { const r = await act('travel_segment_remove', { segmentId: s.id }); if (r) reload(); }) }, 'Remove')) : null);
    })) : h('p', { class: 'muted small' }, 'Nothing planned.'),
    d.sleepingAt ? h('p', { class: 'muted small' }, `Sleeping at: ${d.sleepingAt}`) : null)) : empty('No dates or parts yet.');
  return card('Day by day', h('p', { class: 'muted small' }, 'Each time is in the place it happens.'), body);
}

function ref(s) {
  const shown = h('span', { class: 'small muted' }, 'Booking reference: ••••••');
  return h('div', {}, shown, ' ', h('button', { class: 'btn small', onclick: (e) => { shown.textContent = `Booking reference: ${s.confirmation}`; e.target.remove(); } }, 'Show'));
}

function editTrip(t) {
  const tr = t.trip;
  const name = h('input', { value: tr.name });
  const dest = h('input', { value: tr.destination || '' });
  const from = h('input', { type: 'date', value: tr.startDate || '' });
  const to = h('input', { type: 'date', value: tr.endDate || '' });
  const status = h('select', {}, Object.entries({ idea: 'Idea', planning: 'Planning', booked: 'Booked', active: 'Under way', done: 'Done', cancelled: 'Cancelled' }).map(([v, l]) => h('option', { value: v }, l)));
  status.value = tr.status;
  const intl = h('input', { type: 'checkbox', checked: tr.international });
  const who = h('input', { value: tr.travelers.join(', '), placeholder: 'Names, separated by commas' });
  const notes = h('textarea', {}); notes.value = tr.notes || '';
  modal({ title: 'Edit trip', body: [field('Name', name), field('Where', dest), h('div', { class: 'row' }, field('First day', from), field('Last day', to)), field('Status', status), h('label', { class: 'row' }, intl, 'International'), field('Who is going', who), field('Notes', notes)],
    actions: [{ label: 'Cancel' }, { label: 'Review change', kind: 'primary', run: async () => {
      try { const r = await act('travel_trip_update', { tripId: tr.id, name: name.value, destination: dest.value || null, startDate: from.value || null, endDate: to.value || null, status: status.value, international: intl.checked, travelers: who.value.split(',').map((x) => x.trim()).filter(Boolean), notes: notes.value || null }); if (r) reload(); } catch (e) { toast(e.message, 'error'); }
    } }] });
}

function partForm(t, seg) {
  const sel = (opts, v) => { const s = h('select', {}, opts.map(([val, lab]) => h('option', { value: val }, lab))); s.value = v; return s; };
  const kind = sel(Object.entries(KIND), seg?.kind || 'flight');
  const title = h('input', { value: seg?.title || '', placeholder: 'e.g. TP 208 to Lisbon, or Hotel Avenida' });
  const start = h('input', { type: 'datetime-local', value: seg?.start || '' });
  const end = h('input', { type: 'datetime-local', value: seg?.end || '' });
  const from = h('input', { value: seg?.from || '', placeholder: 'e.g. JFK' });
  const to = h('input', { value: seg?.to || '', placeholder: 'e.g. LIS (or the address of a stay)' });
  const carrier = h('input', { value: seg?.carrier || '', placeholder: 'Airline or company' });
  const number = h('input', { value: seg?.number || '', placeholder: 'Flight number' });
  const conf = h('input', { value: seg?.confirmation || '', placeholder: 'Booking reference (kept private)', autocomplete: 'off' });
  const status = sel([['planned', 'Not booked yet'], ['booked', 'Booked'], ['cancelled', 'Cancelled']], seg?.status || 'planned');
  const notes = h('textarea', {}); notes.value = seg?.notes || '';
  modal({
    title: seg ? 'Edit part of the trip' : 'Add to the trip',
    body: [
      h('p', { class: 'muted small' }, 'Times are LOCAL to where they happen: a flight leaves at the departure airport\'s time and lands at the arrival airport\'s time. Airport codes (JFK, LIS) fill in the time zones for you. For a stay, "start" is check-in and "end" is check-out.'),
      field('What kind', kind), field('Title', title), h('div', { class: 'row' }, field('Starts', start), field('Ends', end)), h('div', { class: 'row' }, field('From', from), field('To', to)),
      h('div', { class: 'row' }, field('Carrier', carrier), field('Number', number)), field('Booking reference', conf, 'Only you can see it. It is never sent to the assistant, shown in alerts, or put on your calendar.'), field('Status', status), field('Notes', notes)],
    actions: [{ label: 'Cancel' }, { label: 'Review', kind: 'primary', run: async () => {
      const args = { kind: kind.value, title: title.value, start: start.value, ...(end.value ? { end: end.value } : seg ? { end: null } : {}), from: from.value || null, to: to.value || null, carrier: carrier.value || null, number: number.value || null, confirmation: conf.value || null, status: status.value, notes: notes.value || null };
      try { const r = seg ? await act('travel_segment_update', { segmentId: seg.id, ...args }) : await act('travel_segment_add', { tripId: t.trip.id, ...args, status: status.value === 'cancelled' ? 'planned' : status.value }); if (r) reload(); } catch (e) { toast(e.message, 'error'); }
    } }],
  });
}

function checklist(t) {
  const items = t.checklist;
  const done = items.filter((i) => i.done).length;
  const list = items.length ? h('ul', { class: 'list' }, items.map((i) => h('li', { class: 'row between' },
    h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: i.done, onchange: async (e) => { try { await post(`/api/travel/checklist/${i.id}/done`, { done: e.target.checked }); } catch (x) { toast(x.message, 'error'); } } }), h('span', {}, i.title, i.dueDate ? h('span', { class: 'muted small' }, `  by ${i.dueDate}`) : null, i.hasTask ? pill('also a task', 'blue') : null)),
    h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { await post(`/api/travel/checklist/${i.id}/remove`); reload(); }) }, 'Remove')))) : empty('No checklist yet.');
  const asTasks = h('input', { type: 'checkbox' });
  const std = h('button', { class: 'btn', onclick: () => button(std, async () => { const r = await act('travel_checklist_add', { tripId: t.trip.id, useTemplate: true, asTasks: asTasks.checked }); if (r) reload(); }) }, `Add the standard checklist${t.checklistSuggestions ? ` (${t.checklistSuggestions} items)` : ''}`);
  const own = h('input', { placeholder: 'Add your own item, e.g. Buy a plug adapter' });
  const addOwn = h('button', { class: 'btn', onclick: () => button(addOwn, async () => { if (!own.value.trim()) return; const r = await act('travel_checklist_add', { tripId: t.trip.id, items: [{ title: own.value }], asTasks: asTasks.checked }); if (r) reload(); }) }, 'Add');
  return card(`Before you go${items.length ? ` (${done} of ${items.length} done)` : ''}`, list,
    h('div', { class: 'row', style: 'flex-wrap:wrap' }, std, h('label', { class: 'row' }, asTasks, 'Also make Reminders tasks, due before you leave')),
    h('div', { class: 'row' }, own, addOwn), h('p', { class: 'muted small' }, 'The standard list only tells you to check passport validity and entry rules on the official government website; it never states what the rules are.'));
}

function documentsCard(t) {
  const holder = h('div', {}, empty('Loading…'));
  api(`/api/documents?tripId=${t.trip.id}`).then((d) => holder.replaceChildren(docList(d.documents, reload), h('details', {}, h('summary', {}, 'Add a document to this trip'), uploadForm(t.trip.id, d.kinds, d.maxBytes, reload)))).catch((e) => holder.replaceChildren(h('p', { class: 'muted' }, e.message)));
  return card('Documents for this trip', h('p', { class: 'muted small' }, 'Encrypted on this Mac. The assistant never sees what is inside.'), holder);
}

function departure(t) {
  if (!t.segments.some((s) => s.kind === 'flight' && s.status !== 'cancelled')) return h('div', {});
  const drive = h('input', { type: 'number', min: '0', max: '600', placeholder: 'e.g. 45' });
  const out = h('div', {});
  const go = h('button', { class: 'btn', onclick: () => button(go, async () => {
    const r = await actResult('travel_departure_plan', { tripId: t.trip.id, ...(drive.value ? { driveMinutes: Number(drive.value) } : {}) });
    out.replaceChildren(r.flights.length ? h('ul', { class: 'list' }, r.flights.map((f) => h('li', {}, h('strong', {}, f.flight), ` leaves ${f.departs}. Be at the airport by ${f.beAtAirportBy} (${f.bufferMinutes} min early)`, f.leaveHomeBy ? `; leave home by ${f.leaveHomeBy}.` : '.'))) : empty('No upcoming flights.'), h('p', { class: 'muted small' }, r.note));
  }) }, 'Work it out');
  return card('When should I leave?', h('div', { class: 'row' }, field('Drive to the airport (minutes, optional)', drive), go), out);
}
