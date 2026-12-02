import { h, card, empty, pill, levelPill, field, toast, when, modal, getTimeFormat } from '../lib.js';
import { api, post, act, button } from '../api.js';
import { weatherIcon } from '../weather-icons.js';

const reload = () => window.dispatchEvent(new Event('hub-refresh'));
const STATUS = { idea: ['Idea', 'gray'], planned: ['Planned', 'blue'], scheduled: ['On the calendar', 'green'], done: ['Done', 'gray'], skipped: ['Skipped', 'gray'] };
const statusPill = (s) => pill(...(STATUS[s] || [s, 'gray']));
const TABS = [['shoots', 'Shoots'], ['light', 'Light'], ['settings', 'Settings']];

/** The Photography page: your shoots, when the light happens, and the settings. */
export async function render(el, { tab }) {
  const cur = TABS.some((t) => t[0] === tab) ? tab : 'shoots';
  const slot = h('div', {});
  el.append(h('div', { class: 'ph-title' }, h('div', {}, h('h1', {}, 'Photography'), h('p', { class: 'muted' }, 'Plan photo outings: when the light is right, when you are free, and (if you switch it on) what the weather says. It never sees your photos and never books or buys anything.')), slot));
  el.append(h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([id, label]) => h('button', { class: id === cur ? 'on' : '', role: 'tab', onclick: () => { location.hash = `#/photography/${id}`; } }, label))));
  const body = h('div', {});
  el.append(body);
  await { shoots, light, settings }[cur](body, slot);
}

/** Tabs for the agent's own page under Agents. */
export function tabs() {
  return [{ id: 'overview', label: 'Overview', render: overview }, { id: 'permissions', label: 'Permissions', render: permissions }, { id: 'activity', label: 'Activity', render: activity }];
}

function overview(el, { agent, tools }) {
  el.append(h('p', {}, h('a', { class: 'btn primary', href: '#/photography' }, 'Open my shoots'), ' ', h('a', { class: 'btn', href: '#/chat' }, 'Talk to the Photography agent')),
    h('div', { class: 'grid' },
      card('What it does', h('ul', {}, agent.responsibilities.map((r) => h('li', {}, r)))),
      card('What it will never do', h('ul', {}, agent.notResponsible.map((r) => h('li', {}, r)))),
      card('What it works with', h('p', {}, agent.relies), h('p', { class: 'muted small' }, `${tools.length} tools, all going through the Hub's safety checks. It can look at your calendar but cannot change it itself; the other agents cannot use its tools.`))));
}

function permissions(el, { tools }) {
  el.append(card('Everything it can do', h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Action'), h('th', {}, 'What happens'))),
    h('tbody', {}, tools.filter((t) => t.name.startsWith('photography_')).map((t) => h('tr', {}, h('td', {}, h('code', {}, t.name)), h('td', {}, levelPill(t.level), h('div', { class: 'muted small' }, t.description))))))));
}

function activity(el, { recent }) {
  const mine = recent.filter((r) => r.tool.startsWith('photography_'));
  el.append(card('Recent photography activity', mine.length ? h('ul', { class: 'list' }, mine.map((r) => h('li', {}, h('span', { class: 'muted small' }, when(r.at)), '  ', h('code', {}, r.tool), ' ', pill(r.result, r.result === 'success' ? 'green' : 'gray')))) : empty('Nothing yet.')));
}

// ---------- shoots ----------

const fmtTime = (iso, tz) => new Intl.DateTimeFormat(undefined, { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: getTimeFormat() !== '24h' }).format(new Date(iso));
const fmtDay = (iso, tz, long) => new Intl.DateTimeFormat(undefined, { timeZone: tz, weekday: long ? 'long' : 'short', ...(long ? { month: 'long', day: 'numeric' } : {}) }).format(new Date(iso));
const dayOf = (iso, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const chev = () => h('span', { class: 'ph-chev', 'aria-hidden': 'true' }, '›');

function startsIn(s) {
  const ms = Date.parse(s.startUtc) - Date.now();
  if (Date.parse(s.endUtc) < Date.now()) return 'That time has passed';
  if (ms <= 0) return 'Happening now';
  const hrs = ms / 3600_000;
  if (hrs < 1) return `Starts in ${Math.max(1, Math.round(ms / 60_000))} minutes`;
  if (hrs < 36) return `Starts in about ${Math.round(hrs)} hour${Math.round(hrs) === 1 ? '' : 's'}`;
  const days = Math.round(hrs / 24);
  return `Starts in ${days} days`;
}

/** The day as a picture: a bar from midnight to midnight with night, blue hour, golden hour and daylight where they really fall, and the shoot's own time marked on it. */
function lightBar(r, { compact = false } = {}) {
  const b = r.bands;
  if (!b) return null;
  const t0 = Date.parse(b.dayStartUtc), len = Date.parse(b.dayEndUtc) - t0;
  const pct = (iso) => Math.max(0, Math.min(100, ((Date.parse(iso) - t0) / len) * 100));
  const fmt = (iso) => new Intl.DateTimeFormat(undefined, { timeZone: b.timezone, hour: 'numeric', minute: '2-digit', hour12: getTimeFormat() !== '24h' }).format(new Date(iso));
  const KINDS = [['daylight', 'day', 'Daylight'], ['blueMorning', 'blue', 'Blue hour'], ['goldenMorning', 'gold', 'Golden hour'], ['goldenEvening', 'gold', 'Golden hour'], ['blueEvening', 'blue', 'Blue hour']];
  const spans = KINDS.filter(([k]) => b[k]).map(([k, cls, label]) => ({ k, cls, label, ...b[k] }));
  const seg = (sp) => h('i', { class: `ph-seg ${sp.cls}`, style: `left:${pct(sp.start)}%;width:${Math.max(0.6, pct(sp.end) - pct(sp.start))}%`, title: `${sp.label}: ${fmt(sp.start)} – ${fmt(sp.end)}` });
  const track = h('div', { class: 'ph-track' }, spans.map(seg),
    b.sunrise ? h('i', { class: 'ph-tick', style: `left:${pct(b.sunrise)}%`, title: `Sunrise ${fmt(b.sunrise)}` }) : null,
    b.sunset ? h('i', { class: 'ph-tick', style: `left:${pct(b.sunset)}%`, title: `Sunset ${fmt(b.sunset)}` }) : null,
    r.startUtc && r.endUtc ? h('i', { class: 'ph-session', style: `left:${pct(r.startUtc)}%;width:${Math.max(1.2, pct(r.endUtc) - pct(r.startUtc))}%`, title: `Your shoot: ${fmt(r.startUtc)} – ${fmt(r.endUtc)}` }) : null);
  const hours = h('div', { class: 'ph-hours', 'aria-hidden': 'true' }, [0, 6, 12, 18, 24].map((x) => h('span', { style: `left:${(x / 24) * 100}%` }, x === 24 ? '' : fmt(new Date(t0 + (x / 24) * len).toISOString()).replace(':00', '').replace(' ', '').toLowerCase())));
  const text = spans.map((sp) => `${sp.label} ${fmt(sp.start)} to ${fmt(sp.end)}`).join('; ');
  const legend = compact ? null : h('div', { class: 'ph-legend' },
    ...(b.daylight ? [h('span', {}, h('i', { class: 'ph-swatch day' }), 'Daylight')] : []),
    ...spans.filter((sp) => sp.k !== 'daylight').map((sp) => h('span', {}, h('i', { class: `ph-swatch ${sp.cls}` }), `${sp.label} ${fmt(sp.start)} – ${fmt(sp.end)}`)),
    b.sunrise ? h('span', { class: 'muted' }, `Sunrise ${fmt(b.sunrise)}`) : null, b.sunset ? h('span', { class: 'muted' }, `Sunset ${fmt(b.sunset)}`) : null,
    r.startUtc ? h('span', {}, h('i', { class: 'ph-swatch session' }), `Your shoot ${fmt(r.startUtc)} – ${fmt(r.endUtc)}`) : null);
  return h('div', { class: `ph-lightbar${compact ? ' compact' : ''}`, role: 'img', 'aria-label': `Light on ${r.date}: ${text || 'no golden or blue hour at this place on this day'}` }, track, compact ? null : hours, legend);
}

/** Light and weather where the shoot is, drawn: the day bar, then a big weather icon, the numbers as bars and an hour-by-hour strip. */
function lightAndWeather(shoot, d) {
  const box = h('div', { class: 'ph-lw' }, h('p', { class: 'muted small' }, 'Loading the light and weather…'));
  const day = shoot.earliestDate && shoot.earliestDate >= d.today ? shoot.earliestDate : d.today;
  const q = shoot.status === 'scheduled' && shoot.startUtc ? 'scheduled=1' : `date=${day}`;
  api(`/api/photography/weather?shootId=${shoot.id}&${q}`).then((r) => {
    const own = r.ownPlace ? ' (its own location)' : '';
    const kids = [h('div', { class: 'ph-lw-head' }, h('strong', {}, `Light and weather at ${r.place}${own}`), h('span', { class: 'muted small' }, r.date === d.today ? 'today' : r.date)), lightBar(r)];
    if (r.status === 'ok') kids.push(weatherPanel(r, shoot));
    else kids.push(h('p', { class: 'small' }, pill(r.message, 'amber'), r.status === 'off' ? h('span', {}, ' ', h('a', { href: '#/photography/settings' }, 'Turn the forecast on')) : null));
    box.replaceChildren(...kids);
  }).catch((e) => box.replaceChildren(h('p', { class: 'small' }, pill(e.message, 'amber'))));
  return box;
}

async function shoots(el, slot) {
  const d = await api('/api/photography');
  const tz = d.timezone;
  let today = null;
  if (d.settings.homeLocation) { try { today = (await api('/api/photography/light?days=1')).days[0]; } catch { /* the light is a bonus here */ } }
  const live = d.shoots.filter((s) => !['done', 'skipped'].includes(s.status));
  const past = d.shoots.filter((s) => ['done', 'skipped'].includes(s.status));
  const onCal = live.filter((s) => s.status === 'scheduled' && s.startUtc).sort((a, b) => a.startUtc.localeCompare(b.startUtc));
  const upcoming = onCal.filter((s) => Date.parse(s.endUtc) >= Date.now());

  slot.append(h('button', { class: 'btn', onclick: () => modal({ title: 'Add a shoot', body: newShoot(d), actions: [{ label: 'Close' }] }) }, '+ Quick add'));
  if (!d.settings.homeLocation) el.append(h('div', { class: 'banner amber' }, 'Your home location is not set, so the light cannot be worked out yet. ', h('a', { href: '#/photography/settings' }, 'Set it in Settings')));

  const tile = (label, big, small) => h('section', { class: 'card metric ph-tile' }, h('div', { class: 'ph-label' }, label), h('div', { class: 'big' }, String(big), small ? h('small', {}, small) : null));
  el.append(h('div', { class: 'ph-stats' }, tile('Shoots to do', live.length), tile('On your calendar', onCal.length, `/ ${live.length}`), tile('Done', past.filter((s) => s.status === 'done').length)));

  // the next shoot, big
  // the nearest one: by its calendar time, else by the first day it was meant for; undated ones come after dated ones
  const dayKey = (s) => (s.startUtc ? dayOf(s.startUtc, tz) : s.earliestDate || s.latestDate || null);
  const byDate = (a, b) => (dayKey(a) ?? '9999').localeCompare(dayKey(b) ?? '9999') || (a.startUtc ?? '').localeCompare(b.startUtc ?? '');
  const ahead = live.filter((s) => !s.pastDue && (dayKey(s) === null || dayKey(s) >= d.today)).sort(byDate);
  const next = ahead[0] ?? live.slice().sort(byDate).reverse()[0] ?? null;
  const main = h('div', { class: 'ph-main' });
  if (next) {
    const detail = h('div', { hidden: true });
    const more = h('button', { class: 'ph-link', onclick: () => { detail.hidden = !detail.hidden; if (!detail.firstChild) detail.append(shootCard(next, d)); more.firstChild.textContent = detail.hidden ? 'View details ' : 'Hide details '; } }, 'View details ', chev());
    main.append(h('section', { class: 'card ph-hero' },
      h('div', { class: 'row between' }, h('span', { class: 'ph-when' }, next.startUtc ? startsIn(next) : dayKey(next) ? `Planned for ${fmtDay(`${dayKey(next)}T12:00:00Z`, 'UTC', true)}, no time picked yet` : next.status === 'planned' ? 'Planned, no time picked yet' : 'An idea, no time picked yet'), pill(next.lightLabel, 'blue')),
      h('h2', {}, next.name),
      next.subject ? h('p', { class: 'muted' }, next.subject) : null,
      h('p', { class: 'ph-meta muted' }, [next.place, next.startUtc ? fmtDay(next.startUtc, tz, true) : null, next.startUtc ? `${fmtTime(next.startUtc, tz)} – ${fmtTime(next.endUtc, tz)}` : `${next.durationMinutes} min`].filter(Boolean).join('  ·  ')),
      lightAndWeather(next, d),
      h('div', { class: 'ph-more' }, more), detail));
  } else main.append(card(null, empty('No shoots yet. Use Quick add, or tell the Photography agent in Chat: "Plan a golden hour shoot at the reservoir".')));

  // the others, in a compact two-column list with a time filter
  const rest = live.filter((s) => s !== next);
  if (rest.length) {
    const grid = h('div', { class: 'ph-list' });
    let filter = 'all';
    const within = { all: () => true, next48: (s) => s.startUtc && Date.parse(s.startUtc) - Date.now() < 48 * 3600_000 && Date.parse(s.endUtc) > Date.now(), today: (s) => s.startUtc && dayOf(s.startUtc, tz) === d.today };
    const chips = h('div', { class: 'ph-chips', role: 'group', 'aria-label': 'Show' });
    const draw = () => {
      chips.replaceChildren(...[['all', 'All'], ['next48', 'Next 48h'], ['today', 'Today']].map(([k, label]) => h('button', { class: filter === k ? 'on' : '', 'aria-pressed': String(filter === k), onclick: () => { filter = k; draw(); } }, label)));
      const shown = rest.filter(within[filter]).sort(byDate);
      grid.replaceChildren(...(shown.length ? shown.map((s) => shootRow(s, d, tz)) : [h('p', { class: 'muted' }, 'Nothing in this range.')]));
    };
    draw();
    main.append(h('div', { class: 'ph-subhead' }, h('h3', {}, 'More shoots'), chips), grid);
  }
  if (past.length) main.append(h('details', {}, h('summary', {}, `Done and skipped (${past.length})`), h('div', { class: 'grid' }, past.map((s) => shootCard(s, d)))));

  // the side column: home, kinds of light, calendar
  const side = h('aside', { class: 'ph-side' });
  const head = (text, href) => h('a', { class: 'ph-head', href }, text, ' ', chev());
  const home = d.settings.homeLocation;
  const homeBox = h('div', { class: 'ph-home' });
  if (home) {
    api('/api/photography/weather').then((r) => {
      const w = r.status === 'ok' ? r.day : null;
      homeBox.replaceChildren(
        w ? h('div', { class: 'wx-line' }, weatherIcon(w.code, { size: 44 }), h('div', {}, h('strong', {}, `${w.highF}° / ${w.lowF}°F`), h('div', { class: 'muted small' }, w.conditions[0].toUpperCase() + w.conditions.slice(1), ` · rain ${w.rainChancePct ?? '?'}%`))) : h('div', { class: 'muted small' }, r.status === 'off' ? 'Weather check is off' : r.message ?? ''),
        lightBar(r, { compact: true }), h('div', { class: 'muted small' }, [today?.sunrise ? `Sunrise ${today.sunrise}` : null, today?.sunset ? `Sunset ${today.sunset}` : null].filter(Boolean).join(' · ')),
        ...(r.status === 'off' ? [h('a', { class: 'small', href: '#/photography/settings' }, 'Turn the forecast on')] : []));
    }).catch(() => {});
  }
  side.append(head('Home today', '#/photography/settings'),
    h('div', { class: 'card ph-item' }, home ? h('div', {}, h('strong', {}, home.name || 'Home', ' ', h('span', { class: 'ph-dot', title: 'Set' })), homeBox) : h('a', { href: '#/photography/settings' }, 'Set your home location')));
  const kinds = d.lights.map((l) => [l, live.filter((s) => s.light === l.id).length]).filter(([, n]) => n);
  side.append(head('Kinds of light', '#/photography/light'),
    ...(kinds.length ? kinds.map(([l, n]) => h('div', { class: 'card ph-item row between' }, h('span', {}, l.label), pill(`${n} shoot${n === 1 ? '' : 's'}`, 'green'))) : [h('div', { class: 'card ph-item muted small' }, 'Add a shoot to see its light.')]));
  side.append(head('Calendar', '#/calendar'),
    h('div', { class: 'card ph-item ph-cal' }, upcoming.length
      ? h('div', {}, h('strong', {}, `${upcoming.length} on your calendar`), h('div', { class: 'muted small' }, `Next: ${fmtDay(upcoming[0].startUtc, tz)} ${fmtTime(upcoming[0].startUtc, tz)}`))
      : h('div', { class: 'muted' }, 'Nothing on your calendar yet.', h('div', { class: 'small' }, 'Open a shoot and press Find times.'))));

  el.append(h('div', { class: 'ph-layout' }, main, side));
}

/** One compact line: when, what, where, and its status. Click it to open the full controls. */
function shootRow(s, d, tz) {
  const detail = h('div', { hidden: true });
  const when_ = s.startUtc ? h('div', { class: 'ph-time' }, h('span', { class: 'small muted' }, fmtDay(s.startUtc, tz).toUpperCase()), h('b', {}, fmtTime(s.startUtc, tz))) : h('div', { class: 'ph-time' }, h('span', { class: 'small muted' }, 'NO'), h('b', {}, 'time'));
  const row = h('button', { class: 'ph-row', 'aria-expanded': 'false', onclick: () => { detail.hidden = !detail.hidden; row.setAttribute('aria-expanded', String(!detail.hidden)); if (!detail.hidden && !detail.firstChild) detail.append(shootCard(s, d)); } },
    when_, h('div', { class: 'ph-row-main' }, h('strong', {}, s.name), h('div', { class: 'muted small' }, [s.place, s.lightLabel].filter(Boolean).join(' · ')), h('div', { class: 'ph-status' }, statusPill(s.status))));
  return h('div', { class: 'ph-cell' }, row, detail);
}

function shootCard(s, d) {
  const out = h('div', {});
  const day = h('input', { type: 'date', 'aria-label': 'Day (optional)', min: d.today });
  const find = h('button', { class: 'btn small', onclick: () => button(find, async () => {
    const r = await api(`/api/photography/windows?shootId=${s.id}${day.value ? `&date=${day.value}` : ''}`);
    out.replaceChildren(windowList(s, r, day.value));
  }) }, 'Find times');
  const own = h('button', { class: 'btn small', onclick: () => out.replaceChildren(ownTime(s, d, day.value)) }, 'Choose my own time');
  const actions = [];
  if (s.status === 'idea' || s.status === 'planned') actions.push(h('label', { class: 'row small' }, 'Day ', day), find, own);
  if (s.status === 'scheduled') actions.push(h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { out.replaceChildren(await forecastFor(s, 'scheduled=1')); }) }, 'Check light and weather'), h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { await act('photography_shoot_unschedule', { shootId: s.id, outcome: 'planned' }); reload(); }) }, 'Take off calendar'),
    h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { await act('photography_shoot_unschedule', { shootId: s.id, outcome: 'done' }); reload(); }) }, 'Mark done'));
  if (s.status === 'idea') actions.push(h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { await act('photography_shoot_update', { shootId: s.id, status: 'planned' }); reload(); }) }, 'Mark planned'));
  if (['idea', 'planned'].includes(s.status)) actions.push(h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { await act('photography_shoot_update', { shootId: s.id, status: 'skipped' }); reload(); }) }, 'Skip'));
  if (s.status !== 'scheduled') actions.push(h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { await act('photography_shoot_delete', { shootId: s.id }); reload(); }) }, 'Delete'));
  return h('section', { class: 'card' },
    h('div', { class: 'row between' }, h('strong', {}, s.name), statusPill(s.status)),
    h('p', { class: 'muted small' }, [s.subject, s.lightLabel, `${s.durationMinutes} min`, s.place || null].filter(Boolean).join(' · ')),
    s.scheduled ? h('p', { class: 'small' }, `On your calendar: ${s.scheduled}`) : null,
    s.calendarEventMissing ? h('p', { class: 'small' }, pill('The calendar event is gone (deleted on another device?)', 'amber')) : null,
    s.pastDue ? h('p', { class: 'small' }, pill('That time has passed: mark it done or skipped', 'amber')) : null,
    s.gear.length ? h('p', { class: 'small muted' }, `Bring: ${s.gear.join(', ')}`) : null,
    h('div', { class: 'row' }, actions), out);
}

const weatherLine = (w) => (w ? [w.conditions, w.tempF !== null && w.tempF !== undefined ? `${w.tempF}°F` : null, w.summary].filter(Boolean).join(' · ') : '');

const stat = (cls, label, value, pct, unit = '') => h('div', { class: `wx-stat ${cls}` }, h('div', { class: 'small' }, label, ' ', h('strong', {}, value === null || value === undefined ? '?' : `${value}${unit}`)),
  h('div', { class: 'wx-bar', 'aria-hidden': 'true' }, h('i', { style: `width:${Math.max(0, Math.min(100, pct ?? 0))}%` })));

/** The day's weather as a picture: a big animated icon, the numbers as bars, and an hour-by-hour strip. */
function weatherPanel(r, s) {
  const w = r.day, v = r.session;
  const night = s.light === 'night';
  const hero = h('div', { class: 'wx-hero' }, weatherIcon(w.code, { size: 84, night }),
    h('div', {}, h('div', { class: 'wx-big' }, `${w.highF}°`, h('small', {}, ` / ${w.lowF}°F`)), h('div', {}, w.conditions[0].toUpperCase() + w.conditions.slice(1)), h('div', { class: 'muted small' }, `${r.date} · ${r.place}`)),
    v ? h('div', { class: 'wx-line' }, weatherIcon(v.code, { size: 40, night }), h('div', { class: 'small' }, h('strong', {}, 'During the shoot'), h('div', {}, [v.conditions, v.tempF !== null ? `${v.tempF}°F` : null, v.summary].filter(Boolean).join(' · ')))) : null);
  const stats = h('div', { class: 'wx-stats' }, stat('rain', 'Chance of rain', w.rainChancePct, w.rainChancePct, '%'), stat('cloud', 'Cloud cover', w.cloudPct, w.cloudPct, '%'), stat('wind', 'Wind up to', w.windMph, ((w.windMph ?? 0) / 40) * 100, ' mph'));
  const hours = r.hourly?.length ? h('div', { class: 'wx-hours', 'aria-label': 'Hour by hour' }, r.hourly.map((x) => h('div', { class: `wx-hour${x.night ? ' night' : ''}`, title: x.conditions },
    h('span', { class: 'muted' }, x.label), weatherIcon(x.code, { size: 30, night: x.night }), h('b', {}, x.tempF === null ? '–' : `${x.tempF}°`), h('span', { class: 'rain' }, x.rainChancePct ? `${x.rainChancePct}%` : ''))) ) : null;
  return h('div', { class: 'wx-panel' }, hero, stats, hours, h('p', { class: 'muted small' }, r.note));
}

/** The light and the forecast for a shoot (`query` picks the day: either scheduled=1 or date=...&start=..&end=..). */
async function forecastFor(s, query) {
  const r = await api(`/api/photography/weather?shootId=${s.id}&${query}`);
  const light = h('p', { class: 'small' }, r.lightThatDay.length ? `Light that day: ${r.lightThatDay.map((l) => `${l.label} ${l.start.split(', ').pop()} – ${l.end}`).join('; ')}.` : 'This kind of light does not happen that day at this place.');
  if (r.status === 'ok') return h('div', {}, lightBar(r), light, weatherPanel(r, s));
  return h('div', {}, lightBar(r), light, h('p', { class: 'small' }, pill(r.message, 'amber'), r.status === 'off' ? h('span', {}, ' ', h('a', { href: '#/photography/settings' }, 'Open Settings')) : null));
}

/** Pick any day and any start and end time; see the light and the forecast for it, then put it on the calendar. */
function ownTime(s, d, day0) {
  const day = h('input', { type: 'date', value: day0 || d.today, min: d.today });
  const start = h('input', { type: 'time', value: '17:30' });
  const end = h('input', { type: 'time', value: '19:00' });
  const out = h('div', {});
  const check = h('button', { class: 'btn small', onclick: () => button(check, async () => {
    if (!day.value) throw new Error('Choose a day.');
    const fc = await forecastFor(s, `date=${day.value}&start=${start.value}&end=${end.value}`);
    const book = h('button', { class: 'btn small primary', onclick: () => button(book, async () => {
      const x = await act('photography_shoot_schedule', { shootId: s.id, start: `${day.value}T${start.value}`, end: `${day.value}T${end.value}` });
      if (x?.status === 'ok') reload();
    }) }, 'Put on calendar');
    out.replaceChildren(fc, book);
  }) }, 'Check light and weather');
  return h('div', {}, h('div', { class: 'row' }, h('label', { class: 'row small' }, 'Day ', day), h('label', { class: 'row small' }, 'From ', start), h('label', { class: 'row small' }, 'To ', end), check), out,
    h('p', { class: 'muted small' }, 'Times are in your home time zone. If something is already on your calendar then, the Hub says so and nothing is added.'));
}

function windowList(s, r, day) {
  const note = h('p', { class: 'muted small' }, [r.weather, ...(r.notes || [])].join(' '));
  if (!r.options.length) {
    const sk = r.skippedBecause;
    return h('div', {}, empty(day ? `Nothing fits on ${day}: the light, your calendar or being away rules it out. You can still choose your own time.` : 'Nothing fits in this range.'), h('p', { class: 'muted small' }, `Skipped: ${sk.busy} busy, ${sk.away} while away, ${sk.past} already past.`), note);
  }
  return h('div', {}, h('ul', { class: 'list' }, r.options.map((o) => h('li', {},
    h('div', { class: 'row between' }, h('span', { class: 'wx-line' }, o.weather && 'code' in o.weather ? weatherIcon(o.weather.code, { size: 40, night: s.light === 'night' }) : null, h('span', {}, h('strong', {}, o.when), h('div', { class: 'muted small' }, `${o.lightLabel} ${o.lightStart} – ${o.lightEnd}${o.weather?.summary ? ` · ${weatherLine(o.weather)}` : ''}`))),
      h('button', { class: 'btn small primary', onclick: (e) => button(e.target, async () => { const x = await act('photography_shoot_schedule', { shootId: s.id, start: o.sessionStart, end: o.sessionEnd }); if (x?.status === 'ok') reload(); }) }, 'Put on calendar'))))), note);
}

function newShoot(d) {
  const name = h('input', { placeholder: 'e.g. Sunset at the reservoir' });
  const subject = h('input', { placeholder: 'e.g. water and sky (optional)' });
  const light = h('select', {}, d.lights.map((l) => h('option', { value: l.id }, l.label)));
  light.value = 'golden_evening';
  const dur = h('input', { type: 'number', min: '15', max: '720', value: '90' });
  const place = h('input', { placeholder: 'e.g. Great Falls overlook (optional)' });
  const lat = h('input', { placeholder: 'Latitude, e.g. 38.9981' });
  const lon = h('input', { placeholder: 'Longitude, e.g. -77.2514' });
  const gear = h('input', { placeholder: 'e.g. tripod, 24mm, ND filter (optional)' });
  const go = h('button', { class: 'btn primary', onclick: () => button(go, async () => {
    const args = { name: name.value, light: light.value, durationMinutes: Number(dur.value) || 90 };
    if (subject.value) args.subject = subject.value;
    if (place.value) args.place = place.value;
    if (lat.value || lon.value) { args.lat = Number(lat.value); args.lon = Number(lon.value); }
    if (gear.value) args.gear = gear.value.split(',').map((x) => x.trim()).filter(Boolean);
    const r = await act('photography_shoot_create', args);
    if (r?.status === 'ok') reload();
  }) }, 'Add shoot');
  return card('Add a shoot', h('div', { class: 'grid' }, field('Name', name), field('What to photograph', subject)),
    h('div', { class: 'grid' }, field('Kind of light', light), field('How long (minutes)', dur), field('Place', place)),
    h('div', { class: 'grid' }, field('Latitude', lat, 'Only if it is not near home.'), field('Longitude', lon, 'West of Greenwich is negative.'), field('Gear to bring', gear)), go,
    h('p', { class: 'muted small' }, `Nothing goes on your calendar until you pick a time and approve it. Your time zone is ${d.timezone}.`));
}

// ---------- light ----------

async function light(el) {
  let d;
  try { d = await api('/api/photography/light?days=7'); } catch (e) { el.append(h('div', { class: 'banner amber' }, e.message, ' ', h('a', { href: '#/photography/settings' }, 'Open Settings'))); return; }
  const cell = (v) => h('td', {}, v ?? '—');
  el.append(card(`When the light happens near ${d.place}`,
    h('p', { class: 'muted small' }, `Worked out on this Mac from the position of the sun, in ${d.timezone}. Good to a couple of minutes; hills and buildings are not considered. Golden hour is the low warm light, blue hour the deep twilight.`),
    h('table', {}, h('thead', {}, h('tr', {}, ['Day', 'Sunrise', 'Morning golden', 'Evening golden', 'Sunset', 'Evening blue', 'Dark sky from'].map((x) => h('th', {}, x)))),
      h('tbody', {}, d.days.map((x) => h('tr', {}, h('td', {}, x.date), cell(x.sunrise), cell(x.goldenMorning), cell(x.goldenEvening), cell(x.sunset), cell(x.blueEvening), cell(x.darkSky && x.darkSky.split(' – ')[0])))))));
}

// ---------- settings ----------

async function settings(el) {
  const { settings: s } = await api('/api/photography');
  const home = s.homeLocation || {};
  const name = h('input', { value: home.name ?? '', placeholder: 'e.g. Home' });
  const lat = h('input', { value: home.lat ?? '', placeholder: 'e.g. 38.85' });
  const lon = h('input', { value: home.lon ?? '', placeholder: 'e.g. -77.30' });
  const buf = h('input', { type: 'number', min: '0', max: '240', value: s.travelBufferMin });
  const wx = h('input', { type: 'checkbox' });
  wx.checked = s.weatherEnabled;
  const save = h('button', { class: 'btn primary', onclick: () => button(save, async () => {
    await post('/api/photography/settings', { home: { name: name.value, lat: lat.value.trim(), lon: lon.value.trim() }, travelBufferMin: Number(buf.value), weatherEnabled: wx.checked });
    toast('Saved.'); reload();
  }) }, 'Save photography settings');
  el.append(card('Where home is', h('p', { class: 'muted small' }, 'Used on this Mac to work out sunrise, sunset and the rest. It is never shown to the assistant, put on your calendar, or sent anywhere. In Apple Maps, press and hold on your spot and the coordinates appear; west of Greenwich (the Americas) the longitude is negative.'),
      h('div', { class: 'grid' }, field('Name', name), field('Latitude', lat), field('Longitude', lon))),
    card('Getting to a spot', h('div', { class: 'grid' }, field('Minutes to get there (default)', buf, 'Blocked on your calendar before the light starts. A shoot can have its own number.'))),
    card('Weather', h('label', { class: 'row' }, wx, 'Check the weather forecast when finding times'),
      h('p', { class: 'muted small' }, s.weatherSource
        ? `When on, the Hub asks ${s.weatherSource} (a free forecast service, no account) for the forecast at an approximate place, rounded to about a kilometre. Nothing else about you is sent. It is a forecast, so it can be wrong. Off by default; with it off, times are chosen from the light and your calendar only.`
        : 'No forecast service is available.')), save);
}
