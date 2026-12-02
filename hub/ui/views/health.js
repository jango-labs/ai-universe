import { h, card, empty, pill, field, modal, toast, when, levelPill } from '../lib.js';
import { api, post, act, button } from '../api.js';
import { lineChart, barChart, sparkline, legend, fmt } from '../charts.js';
import { askChips } from '../ask.js';

const reload = () => window.dispatchEvent(new Event('hub-refresh'));
const TABS = [['overview', 'Overview'], ['sleep', 'Sleep'], ['activity', 'Activity'], ['vitals', 'Vitals'], ['records', 'Records'], ['checkups', 'Check-ups'], ['connect', 'Connect your phone'], ['privacy', 'Privacy & settings']];
const hm = (m) => (m === null || m === undefined ? '–' : `${Math.floor(m / 60)} h ${String(Math.round(m % 60)).padStart(2, '0')} min`);
const ONE_LINE = 'These compare the recent past with your own usual. They are not a diagnosis. Raise anything that worries you with your clinician.';

export async function render(el, { tab }) {
  const cur = TABS.some((t) => t[0] === tab) ? tab : 'overview';
  el.append(h('h1', {}, 'Health'), h('p', { class: 'muted' }, 'Your Apple Health data, kept on this Mac. It is described here, never interpreted: nothing on these pages is medical advice.'));
  el.append(h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([id, label]) => h('button', { class: id === cur ? 'on' : '', role: 'tab', onclick: () => { location.hash = `#/health/${id}`; } }, label))));
  const body = h('div', {});
  el.append(body);
  await { overview, sleep, activity, vitals, records, checkups, connect, privacy }[cur](body);
}

function numbers(headers, rows, summary = 'Show the numbers') {
  return h('details', {}, h('summary', {}, summary), h('table', {}, h('thead', {}, h('tr', {}, headers.map((x) => h('th', {}, x)))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, c)))))));
}

function metricCard(title, big, unit, sub, spark, href) {
  return h('a', { class: 'card link metric', href, style: 'text-decoration:none;color:inherit' },
    h('div', { class: 'muted small' }, title), h('div', { class: 'big' }, big, unit ? h('small', {}, unit) : null), sub ? h('div', { class: 'sub' }, sub) : null, spark || null);
}

function compareText(c, unit, fmtFn = (n) => fmt(n)) {
  if (!c || c.recentMean === null || c.baselineMean === null) return 'Not enough days yet to compare with your usual.';
  const word = c.direction === 'steady' ? 'about the same as' : `${c.direction} than`;
  const u = unit ? ` ${unit}` : '';
  return `Last ${c.recentDays} days averaged ${fmtFn(c.recentMean)}${u}, ${word} your usual ${fmtFn(c.baselineMean)}${u}${c.enough ? '' : ' (little data, so take it lightly)'}.`;
}

// ---------- overview ----------
async function overview(el) {
  const d = await api('/api/health/home');
  const st = d.status, ov = d.overview;
  if (!st.hasData) {
    el.append(card('Bring your health data in', h('p', {}, 'Nothing has been imported yet. Apple keeps Health on your iPhone, so the Hub needs your phone to send it. The quickest way is the Health app\'s own export: it includes your workouts, sleep, vitals, immunizations and medical records.'),
      h('p', {}, h('a', { class: 'btn primary', href: '#/health/connect' }, 'Connect your phone')),
      h('p', { class: 'muted small' }, 'Everything stays on this Mac. You can delete it all at any time.')));
    return;
  }
  if (st.stale) el.append(h('div', { class: 'banner amber' }, `The newest data is from ${st.latestDataDate} (${st.daysSinceData} days ago). Your phone has not sent anything since. `, h('a', { href: '#/health/connect' }, 'Check the connection')));
  if (!d.settings.assistantAccess) el.append(h('div', { class: 'banner gray' }, 'Health questions are answered by the AI on this Mac when it is running (nothing leaves the Mac). The cloud AI cannot see your health data unless you allow it. ', h('a', { href: '#/health/privacy' }, 'Privacy settings'), ' · ', h('a', { href: '#/settings' }, 'AI settings')));

  const [stepsS, hrS, hrvS, wtS] = await Promise.all(['steps', 'resting_hr', 'hrv', 'weight'].map((m) => api(`/api/health/series?metric=${m}&days=30`).catch(() => null)));
  const spark = (s, n) => (s && s.points.length > 1 ? sparkline(s.points.map((p) => p.value), n) : null);
  const cards = [];
  const sl = ov.sleep;
  cards.push(metricCard('Sleep, last night', sl.lastNight ? hm(sl.lastNight.asleepMin) : '–', '', sl.avg7Min ? `7-night average ${hm(sl.avg7Min)}${sl.lastNight ? ` · night ending ${sl.lastNight.date}` : ''}` : null, null, '#/health/sleep'));
  cards.push(metricCard('Steps, newest day', ov.activity.steps.yesterday === null ? '–' : ov.activity.steps.yesterday.toLocaleString(), '', ov.activity.steps.avg7 ? `7-day average ${ov.activity.steps.avg7.toLocaleString()}` : null, spark(stepsS, 'Steps, last 30 days'), '#/health/activity'));
  cards.push(metricCard('Workouts, last 7 days', String(ov.activity.workouts7.count), '', ov.activity.workouts7.count ? `${ov.activity.workouts7.minutes} minutes in total` : 'None recorded', null, '#/health/activity'));
  for (const m of ov.measures.filter((x) => ['resting_hr', 'hrv', 'weight'].includes(x.metric))) {
    const s = { resting_hr: hrS, hrv: hrvS, weight: wtS }[m.metric];
    cards.push(metricCard(m.label, m.latest === null ? '–' : fmt(m.latest), m.unit, m.latestDate ? `as of ${m.latestDate}${m.changed ? ' · changed from your usual' : ''}` : null, spark(s, `${m.label}, last 30 days`), '#/health/vitals'));
  }
  el.append(card('Ask about your health', h('p', { class: 'muted small' }, 'The Health agent reads your data and answers in plain words. With the AI on this Mac nothing leaves it. It describes and compares; it never diagnoses.'), askChips('health', ['How have I been sleeping lately?', 'Has my resting heart rate changed from my usual?', 'How consistent have my workouts been this month?', 'Summarize my most recent lab results.'])));
  el.append(h('div', { class: 'grid' }, cards));
  el.append(card('Anything that changed?', ov.changes.length ? h('ul', {}, ov.changes.map((c) => h('li', {}, c))) : h('p', {}, 'Nothing stands out. The last week looks within your own usual range.'), h('p', { class: 'muted small' }, ONE_LINE)));
  const c = st.counts;
  el.append(card('What is stored', h('p', { class: 'muted' }, `Newest data: ${st.latestDataDate}. ${c.dailySummaries.toLocaleString()} daily summaries, ${c.nights.toLocaleString()} nights of sleep, ${c.workouts.toLocaleString()} workouts, ${c.readings.toLocaleString()} individual readings, ${Object.values(c.records).reduce((a, b) => a + b, 0).toLocaleString()} medical records.`),
    h('p', { class: 'muted small' }, d.fileVaultNote)));
}

// ---------- sleep ----------
async function sleep(el) {
  const range = h('select', {}, [[14, 'Last 14 nights'], [30, 'Last 30 nights'], [90, 'Last 90 nights'], [365, 'Last year']].map(([v, t]) => h('option', { value: String(v) }, t)));
  range.value = '30';
  const box = h('div', {});
  const draw = async () => {
    const s = await api(`/api/health/sleep?days=${range.value}`);
    const nights = s.nights;
    if (!nights.length) { box.replaceChildren(card(null, empty('No sleep data in this period. Sleep comes from the Health export or your daily file.'))); return; }
    const parts = (n) => (n.staged ? [{ value: n.deepMin / 60, cls: 'ch-s1', name: 'deep' }, { value: n.remMin / 60, cls: 'ch-s2', name: 'REM' }, { value: n.coreMin / 60, cls: 'ch-s3', name: 'core' }] : [{ value: n.asleepMin / 60, cls: 'ch-s4', name: 'asleep' }]);
    const goal = (await api('/api/health/home')).settings.sleepGoalHours;
    const sum = s.summary;
    box.replaceChildren(
      h('div', { class: 'grid' }, card('Average asleep', h('div', { class: 'metric' }, h('div', { class: 'big' }, hm(sum.averageAsleepMin)), h('div', { class: 'sub' }, `${sum.nights} nights`))),
        card('Shortest / longest', h('div', { class: 'metric' }, h('div', { class: 'big' }, `${hm(sum.shortestMin)}`), h('div', { class: 'sub' }, `longest ${hm(sum.longestMin)}`)))),
      card('Time asleep each night', h('p', { class: 'muted small' }, compareText(s.comparison, '', (n) => hm(n))), barChart({ bars: nights.map((n) => ({ label: n.date, value: n.asleepMin / 60, parts: parts(n) })), unit: 'h', label: 'Hours asleep per night', goal: goal || null }),
        legend([['ch-s1', 'Deep'], ['ch-s2', 'REM'], ['ch-s3', 'Core'], ['ch-s4', 'Asleep (no stages)']]), h('p', { class: 'muted small' }, 'A night belongs to the morning it ends. Several devices are merged, so time is not counted twice. Stages are shown only when a watch recorded them.'),
        numbers(['Night ending', 'Asleep', 'In bed', 'Deep', 'REM', 'Core', 'Awake', 'Naps'], [...nights].reverse().map((n) => [n.date, hm(n.asleepMin), hm(n.inBedMin), n.staged ? hm(n.deepMin) : '–', n.staged ? hm(n.remMin) : '–', n.staged ? hm(n.coreMin) : '–', hm(n.awakeMin), n.napMin ? hm(n.napMin) : '–']))));
  };
  range.addEventListener('change', () => draw().catch((e) => toast(e.message, 'error')));
  el.append(h('div', { class: 'row' }, field('Show', range)), box);
  await draw();
}

// ---------- activity ----------
async function activity(el) {
  const home = await api('/api/health/home');
  const range = h('select', {}, [[14, 'Last 14 days'], [30, 'Last 30 days'], [90, 'Last 90 days'], [365, 'Last year']].map(([v, t]) => h('option', { value: String(v) }, t)));
  range.value = '30';
  const box = h('div', {});
  const draw = async () => {
    const days = Number(range.value);
    const [steps, wk] = await Promise.all([api(`/api/health/series?metric=steps&days=${days}`), api(`/api/health/workouts?days=${Math.max(days, 56)}`)]);
    const goal = home.settings.stepGoal;
    const out = [];
    out.push(card('Steps per day', steps.points.length ? [h('p', { class: 'muted small' }, compareText(steps.comparison, 'steps', (n) => Math.round(n).toLocaleString())), barChart({ bars: steps.points.map((p) => ({ label: p.date, value: p.value })), unit: 'steps', label: 'Steps per day', goal: goal || null }),
      h('p', { class: 'muted small' }, 'Phone and watch both count steps, so only the device with the larger total is used for each day.'), numbers(['Day', 'Steps'], [...steps.points].reverse().map((p) => [p.date, Math.round(p.value).toLocaleString()]))] : empty('No step data in this period.')));
    out.push(card('Workouts per week', wk.weekly.length ? [barChart({ bars: wk.weekly.map((w) => ({ label: w.weekStart, value: w.minutes })), unit: 'min', label: 'Workout minutes per week' }), h('p', { class: 'muted small' }, 'Minutes of workouts each week (weeks start on Monday).'),
      h('p', {}, wk.byActivity.slice(0, 5).map((a) => pill(`${a.activity}: ${a.count}`, 'blue')).flatMap((x) => [x, ' '])),
      h('table', {}, h('thead', {}, h('tr', {}, ['Date', 'Activity', 'Minutes', 'Distance', 'Energy', 'Avg heart rate'].map((x) => h('th', {}, x)))),
        h('tbody', {}, wk.workouts.slice(0, 20).map((w) => h('tr', {}, h('td', {}, w.date), h('td', {}, w.activity), h('td', {}, String(w.durationMin)), h('td', {}, w.distance === null ? '–' : `${w.distance} ${w.distanceUnit}`), h('td', {}, w.energyKcal === null ? '–' : `${w.energyKcal} kcal`), h('td', {}, w.avgHr === null ? '–' : `${w.avgHr} bpm`)))))] : empty('No workouts in this period.')));
    box.replaceChildren(...out);
  };
  range.addEventListener('change', () => draw().catch((e) => toast(e.message, 'error')));
  el.append(h('div', { class: 'row' }, field('Show', range)), box);
  await draw();
  const sug = await api('/api/health/routine-suggestion');
  const sc = card('A routine from your real habits');
  if (!sug.suggestion) sc.append(h('p', { class: 'muted' }, sug.note));
  else {
    const s = sug.suggestion;
    sc.append(h('p', {}, `You usually do ${sug.mainActivity} about ${sug.perWeek} time${sug.perWeek === 1 ? '' : 's'} a week, on ${sug.usualDays.map((d) => d[0].toUpperCase() + d.slice(1)).join(', ')}, around ${String(sug.usualStartHour).padStart(2, '0')}:00, for about ${sug.typicalMinutes} minutes.`),
      h('p', { class: 'muted small' }, sug.note), h('p', { class: 'muted small' }, 'The Schedule agent can plan time for it. You approve it first; only the name, days, length and times are passed on, never any readings.'));
    const add = h('button', { class: 'btn primary', onclick: () => button(add, async () => { const r = await act('routines_create', { name: s.name, cadence: s.cadence, durationMinutes: s.durationMinutes, goalPerWeek: s.goalPerWeek, preferredWindows: s.preferredWindows }); if (r) { toast('Routine created.'); } }) }, 'Add it as a routine');
    sc.append(add);
  }
  el.append(sc);
}

// ---------- vitals ----------
const VITAL_ORDER = ['resting_hr', 'hrv', 'heart_rate', 'spo2', 'weight', 'bp', 'glucose', 'body_temp', 'vo2max', 'resp_rate', 'walking_hr', 'bmi', 'body_fat', 'walking_speed', 'walking_steadiness'];
async function vitals(el) {
  const { measures } = await api('/api/health/measures');
  const have = new Map(measures.map((m) => [m.metric, m]));
  const bp = (await api('/api/health/blood-pressure?days=365')).readings;
  const opts = VITAL_ORDER.filter((k) => (k === 'bp' ? bp.length : have.has(k))).map((k) => [k, k === 'bp' ? 'Blood pressure' : have.get(k).label]);
  if (!opts.length) { el.append(card(null, empty('No vitals have been imported yet.'))); return; }
  const pick = h('select', {}, opts.map(([v, t]) => h('option', { value: v }, t)));
  const range = h('select', {}, [[30, 'Last 30 days'], [90, 'Last 90 days'], [365, 'Last year'], [1095, 'Last 3 years']].map(([v, t]) => h('option', { value: String(v) }, t)));
  range.value = '90';
  const box = h('div', {});
  const draw = async () => {
    const days = Number(range.value);
    if (pick.value === 'bp') {
      const from = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
      const r = bp.filter((x) => x.date >= from);
      box.replaceChildren(card('Blood pressure', r.length ? [lineChart({ points: r.map((x) => ({ date: x.date, value: x.systolic })), unit: 'mmHg', label: 'Top number over time' }), h('p', { class: 'muted small' }, 'Top number (systolic) over time. Each reading is kept with its bottom number.'),
        numbers(['Date', 'Top', 'Bottom'], [...r].reverse().map((x) => [x.date, String(x.systolic), String(x.diastolic)]))] : empty('No readings in this period.'), h('p', { class: 'muted small' }, 'Only you and your clinician can say what these numbers mean for you.')));
      return;
    }
    const s = await api(`/api/health/series?metric=${pick.value}&days=${days}`);
    const sum = s.summary;
    box.replaceChildren(
      h('div', { class: 'grid' }, card('Latest', h('div', { class: 'metric' }, h('div', { class: 'big' }, sum.latest === null ? '–' : fmt(sum.latest, 2), h('small', {}, s.unit)), h('div', { class: 'sub' }, s.points.length ? `on ${s.points[s.points.length - 1].date}` : ''))),
        card('Over this period', h('div', { class: 'metric' }, h('div', { class: 'big' }, fmt(sum.mean, 2), h('small', {}, `${s.unit} average`)), h('div', { class: 'sub' }, `lowest ${fmt(sum.min, 2)}, highest ${fmt(sum.max, 2)} across ${sum.daysWithData} days`)))),
      card(s.label, s.note ? h('p', { class: 'banner amber' }, s.note) : null, h('p', { class: 'muted small' }, compareText(s.comparison, s.unit)),
        lineChart({ points: s.points, unit: s.unit, label: `${s.label} over time`, baseline: s.comparison.baselineMean }),
        s.points.some((p) => p.min !== undefined) ? h('p', { class: 'muted small' }, 'The shaded band is each day\'s lowest to highest reading.') : null,
        numbers(['Day', s.unit, 'Lowest', 'Highest'], [...s.points].reverse().map((p) => [p.date, fmt(p.value, 2), p.min === undefined ? '–' : fmt(p.min, 1), p.max === undefined ? '–' : fmt(p.max, 1)])),
        h('p', { class: 'muted small' }, 'Trends over weeks say more than any single reading, and different devices measure differently.')));
  };
  pick.addEventListener('change', () => draw().catch((e) => toast(e.message, 'error')));
  range.addEventListener('change', () => draw().catch((e) => toast(e.message, 'error')));
  el.append(h('div', { class: 'row' }, field('Measure', pick), field('Period', range)), box);
  await draw();
}

// ---------- records ----------
const KINDS = [['immunization', 'Immunizations'], ['lab', 'Lab results'], ['medication', 'Medications'], ['allergy', 'Allergies'], ['condition', 'Conditions'], ['procedure', 'Procedures'], ['report', 'Reports'], ['vital', 'Vitals from visits'], ['document', 'Documents']];
const flagText = (f) => (f === 'high' ? h('span', { class: 'flag-high' }, 'above range') : f === 'low' ? h('span', { class: 'flag-low' }, 'below range') : f === 'abnormal' ? h('span', { class: 'flag-high' }, 'flagged abnormal') : f === 'normal' ? h('span', { class: 'flag-normal' }, 'within range') : '');

function addRecordCard(onDone, open = false) {
  const KIND_OPTS = [['immunization', 'Vaccine or shot'], ['medication', 'Medication'], ['allergy', 'Allergy'], ['condition', 'Health condition'], ['procedure', 'Procedure or test'], ['lab', 'Lab result']];
  const kind = h('select', {}, KIND_OPTS.map(([v, t]) => h('option', { value: v }, t)));
  const name = h('input', { placeholder: 'e.g. Flu shot' });
  const date = h('input', { type: 'date', max: new Date().toISOString().slice(0, 10) });
  const place = h('input', { placeholder: 'e.g. Costco Pharmacy (optional)' });
  const notes = h('input', { placeholder: 'Anything to remember (optional)' });
  const lot = h('input', { placeholder: 'Lot number (optional)' });
  const directions = h('input', { placeholder: 'e.g. 1 tablet daily (optional)' });
  const reactions = h('input', { placeholder: 'e.g. hives, swelling (optional)' });
  const value = h('input', { type: 'number', step: 'any', placeholder: 'e.g. 5.4' });
  const unit = h('input', { placeholder: 'e.g. mg/dL' });
  const extra = h('div', {});
  const draw = () => extra.replaceChildren(...({ immunization: [field('Lot number', lot)], medication: [field('Directions', directions)], allergy: [field('Reactions', reactions)], lab: [h('div', { class: 'row' }, field('Value', value), field('Unit', unit))] }[kind.value] || []));
  kind.addEventListener('change', draw); draw();
  const save = h('button', { class: 'btn primary', onclick: () => button(save, async () => {
    await post('/api/health/records/manual', { kind: kind.value, name: name.value, date: date.value, place: place.value, notes: notes.value, lot: lot.value, directions: directions.value, reactions: reactions.value, value: value.value, unit: unit.value });
    toast('Added to your health records.'); onDone();
  }) }, 'Add to my records');
  return h('details', { open }, h('summary', {}, 'Add a record yourself'), card(null, h('p', { class: 'muted small' }, 'For something Apple Health does not have, such as a flu shot given at a pharmacy. It is stored on this Mac like every other record, marked "entered by you", and you can delete it later. Dates cannot be in the future.'),
    h('div', { class: 'grid' }, field('What kind', kind), field('Name', name), field('Date it happened', date), field('Where (clinic, pharmacy)', place)), extra, field('Notes', notes), save));
}

async function records(el) {
  const first = await api('/api/health/records?limit=1');
  const counts = first.counts;
  el.append(addRecordCard(reload, !Object.keys(counts).length));
  if (!Object.keys(counts).length) { el.append(card(null, empty('No medical records have been imported. They come only from the full Health export (Health app > your picture > Export All Health Data); the daily file does not include them.'), h('p', {}, h('a', { href: '#/health/connect' }, 'How to connect')))); return; }
  let kind = KINDS.find(([k]) => counts[k])?.[0] ?? 'lab';
  const search = h('input', { placeholder: 'Search by name, e.g. LDL, tetanus', 'aria-label': 'Search records' });
  const tabs = h('div', { class: 'row' });
  const box = h('div', {});
  const summary = h('button', { class: 'btn', onclick: () => visitSummary() }, 'Prepare a doctor-visit summary');
  const draw = async () => {
    tabs.replaceChildren(...KINDS.filter(([k]) => counts[k]).map(([k, label]) => h('button', { class: `btn small ${k === kind ? 'primary' : ''}`, onclick: () => { kind = k; draw(); } }, `${label} (${counts[k]})`)));
    const r = await api(`/api/health/records?kind=${kind}&q=${encodeURIComponent(search.value)}&limit=500`);
    if (!r.records.length) { box.replaceChildren(card(null, empty('Nothing matches.'))); return; }
    const rows = r.records.map((x) => h('tr', {},
      h('td', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); recordModal(x); } }, x.name)), h('td', {}, x.date || '–'),
      kind === 'lab' || kind === 'vital' ? h('td', {}, x.value || '–') : kind === 'medication' ? h('td', {}, x.extra.directions || '') : kind === 'immunization' ? h('td', {}, [x.extra.location, x.extra.lot ? `lot ${x.extra.lot}` : null].filter(Boolean).join(' · ')) : kind === 'allergy' ? h('td', {}, [...(x.extra.reactions || [])].join(', ')) : h('td', {}, x.status || ''),
      kind === 'lab' ? h('td', {}, x.range || '', ' ', flagText(x.flag)) : h('td', {}, x.status || '')));
    const headers = kind === 'lab' ? ['Test', 'Date', 'Result', 'Printed range'] : kind === 'vital' ? ['Measure', 'Date', 'Value', 'Status'] : kind === 'medication' ? ['Medication', 'Date', 'Directions', 'Status'] : kind === 'immunization' ? ['Vaccine', 'Date', 'Details', 'Status'] : ['Name', 'Date', 'Details', 'Status'];
    box.replaceChildren(card(null, h('table', { class: 'records' }, h('thead', {}, h('tr', {}, headers.map((x) => h('th', {}, x)))), h('tbody', {}, rows)),
      h('p', { class: 'muted small' }, 'Names, notes and results were written by your clinics and labs. The Hub shows them as they are and never acts on what they say. Ranges and flags are the ones printed on the result, not the Hub\'s opinion.')));
  };
  search.addEventListener('input', () => { clearTimeout(search._t); search._t = setTimeout(() => draw().catch((e) => toast(e.message, 'error')), 250); });
  el.append(h('div', { class: 'row between' }, search, summary), tabs, box);
  await draw();
}

async function recordModal(x) {
  const body = [h('p', { class: 'muted' }, [x.kind, x.date, x.status].filter(Boolean).join(' · '))];
  if (x.value) body.push(h('p', {}, h('strong', {}, x.value), x.range ? ` (printed range ${x.range})` : '', ' ', flagText(x.flag)));
  for (const [k, v] of Object.entries(x.extra || {})) if (v !== null && v !== '' && !(Array.isArray(v) && !v.length)) body.push(h('p', {}, h('span', { class: 'muted' }, `${k}: `), Array.isArray(v) ? v.join(', ') : String(v)));
  if (x.kind === 'lab' || x.kind === 'vital') {
    const t = await api(`/api/health/lab-trend?name=${encodeURIComponent(x.name)}`).catch(() => null);
    const g = t?.tests?.find((z) => z.name === x.name) || t?.tests?.[0];
    if (g && g.results.filter((r) => r.date).length > 1) body.push(h('h3', {}, 'Over time'), lineChart({ points: g.results.filter((r) => r.date).map((r) => ({ date: r.date, value: r.value })), unit: g.unit || '', label: `${x.name} over time`, height: 180 }),
      numbers(['Date', 'Result', 'Flag'], [...g.results].reverse().map((r) => [r.date || '–', `${r.value}${g.unit ? ` ${g.unit}` : ''}`, r.flag || ''])));
  }
  if (String(x.id).startsWith('manual-')) body.push(h('p', { class: 'muted small' }, 'Entered by you.'), h('button', { class: 'btn small danger', onclick: (e) => button(e.target, async () => { if (confirm('Delete this record you entered?')) { await post(`/api/health/records/${x.id}/delete`); toast('Deleted.'); document.querySelector('.backdrop')?.remove(); reload(); } }) }, 'Delete this record'));
  const full = h('details', {}, h('summary', {}, 'Show the full record'), h('pre', { id: 'rec-full' }, 'Loading…'));
  full.addEventListener('toggle', async () => { if (full.open && !full._done) { full._done = true; try { const r = await api(`/api/health/records/${encodeURIComponent(x.id)}`); full.querySelector('pre').textContent = JSON.stringify(r.details, null, 2); } catch (e) { full.querySelector('pre').textContent = e.message; } } });
  body.push(full);
  modal({ title: x.name, body, actions: [{ label: 'Close' }] });
}

async function visitSummary() {
  const s = await api('/api/health/visit-summary?days=90');
  const m = (x) => (x ? `${fmt(x.latest.value, 1)} ${x.unit} (average ${fmt(x.mean, 1)}, ${x.days} days)` : null);
  const list = (title, items) => [h('h3', {}, title), items.length ? h('ul', {}, items.map((i) => h('li', {}, i))) : h('p', { class: 'muted' }, 'None on record.')];
  const v = s.vitals;
  const body = h('div', { class: 'printable' },
    h('h2', {}, 'Health summary for a visit'), h('p', {}, `Period ${s.period.from} to ${s.period.to}. Data through ${s.dataThrough}.`), h('p', { class: 'small' }, s.caution),
    ...list('Medications', s.medications.map((x) => `${x.name}${x.directions ? ` — ${x.directions}` : ''}${x.status ? ` (${x.status})` : ''}`)),
    ...list('Allergies', s.allergies.map((x) => `${x.name}${x.reactions?.length ? ` — ${x.reactions.join(', ')}` : ''}${x.criticality ? ` (${x.criticality})` : ''}`)),
    ...list('Conditions on record', s.conditions.map((x) => `${x.name}${x.since ? ` (since ${x.since})` : ''}`)),
    ...list('Recent measurements', [m(v.restingHeartRate) && `Resting heart rate: ${m(v.restingHeartRate)}`, m(v.hrv) && `Heart rate variability: ${m(v.hrv)}`, m(v.weight) && `Weight: ${m(v.weight)}`, m(v.bloodOxygen) && `Blood oxygen: ${m(v.bloodOxygen)}`, s.sleep.averageAsleepMin && `Sleep: average ${hm(s.sleep.averageAsleepMin)} over ${s.sleep.nights} nights`, ...v.bloodPressure.slice(-4).map((b) => `Blood pressure ${b.date}: ${b.systolic}/${b.diastolic}`)].filter(Boolean)),
    ...list('Recent lab results', s.recentLabs.map((l) => `${l.name} (${l.date || '?'}): ${l.value || '–'}${l.range ? `, printed range ${l.range}` : ''}${l.flag && l.flag !== 'normal' ? `, ${l.flag}` : ''}`)),
    ...list('Immunizations', s.immunizations.map((i) => `${i.name}${i.date ? ` (${i.date})` : ''}`)));
  modal({ title: 'Doctor-visit summary', body, actions: [{ label: 'Close' }, { label: 'Print', kind: 'primary', close: false, run: async () => window.print() }] });
}

// ---------- connect ----------
const code = (t) => h('code', {}, t);

async function connect(el) {
  const d = await api('/api/health/connect');
  const bar = h('div', {});
  const showJob = (j) => {
    if (j.state === 'idle') { bar.replaceChildren(); return; }
    const kind = j.state === 'running' ? 'blue' : j.state === 'done' ? 'green' : 'red';
    bar.replaceChildren(h('div', { class: `banner ${kind}` }, j.state === 'running' ? `Importing ${j.file}… large exports can take a few minutes. You can leave this page.` : j.state === 'done' ? `Imported ${j.file}. ${j.report?.note || ''}` : `The import did not work: ${j.error || j.report?.note || 'unknown problem'}`));
  };
  showJob(d.job);
  let timer = null;
  const poll = () => { clearInterval(timer); timer = setInterval(async () => { if (!document.body.contains(bar)) { clearInterval(timer); return; } const j = await api('/api/health/import-status').catch(() => null); if (!j) return; showJob(j); if (j.state !== 'running') { clearInterval(timer); setTimeout(reload, 800); } }, 2000); };
  if (d.job.state === 'running') poll();
  el.append(bar);

  // A. full export
  const file = h('input', { type: 'file', accept: '.zip,.xml,.json' });
  const up = h('button', { class: 'btn primary', onclick: () => button(up, async () => {
    const f = file.files[0];
    if (!f) throw new Error('Choose the export file first.');
    const res = await fetch('/api/health/upload', { method: 'POST', credentials: 'same-origin', headers: { 'x-hub-csrf': '1', 'x-file-name': f.name, 'content-type': 'application/octet-stream' }, body: f });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || 'The upload failed.');
    toast('Uploaded. Importing now…');
    showJob({ state: 'running', file: f.name });
    poll();
  }) }, 'Import this file');
  el.append(card('1. Your whole Health history (do this first)',
    h('p', {}, 'This is the only way to get everything, including medical records and immunizations. It takes a few taps and you can repeat it whenever you like (importing the same data again is always safe).'),
    h('ol', {}, [
      'On your iPhone open the Health app and tap your picture (top right).',
      'Scroll down and tap Export All Health Data, then Export. It can take a minute.',
      'Choose Save to Files (or AirDrop it to this Mac). You get a file called export.zip.',
      'Pick that file below, or save it into the Hub\'s folder in iCloud Drive (step 2) and the Hub imports it by itself.'].map((t) => h('li', {}, t))),
    h('div', { class: 'row' }, file, up), h('p', { class: 'muted small' }, 'The file can be large (hundreds of MB). It is read here on the Mac and not sent anywhere else.')));

  const path = h('input', { placeholder: 'e.g. /Users/you/Library/Mobile Documents/com~apple~CloudDocs/apple_health_export', style: 'max-width:640px' });
  const imp = h('button', { class: 'btn', onclick: () => button(imp, async () => { await post('/api/health/import-path', { path: path.value }); toast('Importing…'); showJob({ state: 'running', file: path.value.split('/').pop() }); poll(); }) }, 'Import this folder or file');
  el.append(card('Already have an export on this Mac?', h('p', {}, 'Type the full path of the export.zip, the apple_health_export folder, or export.xml. It is read in place and left where it is.'), h('div', { class: 'row' }, path, imp),
    h('p', { class: 'muted small' }, 'Files that iCloud has not downloaded yet are requested automatically; if some are still on the way you will be told, and the Hub finishes the import on its own later.')));

  // B. folder
  const ic = d.folders.find((f) => f.kind === 'icloud');
  const mk = h('button', { class: 'btn', onclick: () => button(mk, async () => { await post('/api/health/icloud-folder'); toast('Folder created in iCloud Drive.'); reload(); }) }, ic?.exists ? 'Folder is ready' : 'Create the folder in iCloud Drive');
  mk.disabled = Boolean(ic?.exists);
  const scan = h('button', { class: 'btn', onclick: () => button(scan, async () => { const r = await post('/api/health/scan'); toast(r.found ? `Imported ${r.found} new file${r.found === 1 ? '' : 's'}.` : 'Nothing new.'); reload(); }) }, 'Look for new files now');
  el.append(card('2. A folder your iPhone can drop files into (automatic)',
    h('p', {}, `The Hub watches a folder in iCloud Drive called "${d.icloudFolderName}" and imports anything new every 10 minutes. It never deletes or moves your files.`),
    d.icloudAvailable ? null : h('p', { class: 'banner amber' }, 'iCloud Drive is not turned on for this Mac. Turn it on in System Settings > [your name] > iCloud > Drive, then come back.'),
    h('div', { class: 'row' }, mk, scan),
    h('ul', { class: 'list' }, d.folders.map((f) => h('li', { class: 'row between' }, h('span', {}, code(f.path), ' ', pill(f.kind === 'hub' ? 'Hub folder' : f.kind === 'icloud' ? 'iCloud Drive' : 'added by you', 'blue'), f.exists ? '' : pill('not created yet', 'gray')), f.kind === 'custom' ? h('button', { class: 'btn small', onclick: (e) => button(e.target, async () => { await post('/api/health/folders', { action: 'remove', path: f.path }); reload(); }) }, 'Stop watching') : null))),
    h('p', { class: 'muted small' }, 'iCloud sometimes keeps files "in the cloud" until they are opened. The Hub asks iCloud to download them and says so if some are still on the way. In Finder you can right-click the folder and choose Keep Downloaded.')));

  // C. daily automatic
  const key = h('div', {});
  const showKey = async () => {
    const dd = await api('/api/health/connect');
    key.replaceChildren(dd.syncKey ? h('p', {}, pill('A key exists', 'green'), ' ', dd.syncKey.lastSeenAt ? `last used ${when(dd.syncKey.lastSeenAt)}` : 'never used yet') : h('p', { class: 'muted' }, 'No key yet.'));
  };
  await showKey();
  const gen = h('button', { class: 'btn', onclick: () => button(gen, async () => { const r = await post('/api/health/sync-key', { action: 'create' }); modal({ title: 'Your upload key', body: [h('p', {}, r.note), h('pre', {}, r.token), h('p', { class: 'muted small' }, 'Paste it into the app\'s automation as a header named Authorization with the value  Bearer  followed by this key.')], actions: [{ label: 'Copy', close: false, run: async () => { await navigator.clipboard.writeText(r.token).catch(() => {}); toast('Copied.'); } }, { label: 'Done', kind: 'primary' }] }); showKey(); }) }, d.syncKey ? 'Make a new key (the old one stops working)' : 'Make an upload key');
  const rev = h('button', { class: 'btn danger', onclick: () => button(rev, async () => { await post('/api/health/sync-key', { action: 'revoke' }); toast('Key turned off.'); showKey(); }) }, 'Turn the key off');
  el.append(card('3. Keep it fresh every day (automatic)',
    h('p', {}, 'Apple does not let any program on a Mac read Health, so something on your phone has to send new data each day. Pick one:'),
    h('h3', {}, 'Easiest: the Health Auto Export app (paid, from the App Store)'),
    h('ol', {}, [
      'Install Health Auto Export on your iPhone and let it read the Health categories you want (sleep, workouts, heart, activity, body).',
      'In the app, create an Automation. Choose either Export to iCloud Drive (JSON) into the folder in step 2, or REST API with the address and key below.',
      'Set it to run daily (or hourly). Turn on "background" so it can run while the phone is locked.'].map((t) => h('li', {}, t))),
    h('p', { class: 'muted small' }, 'This app\'s exact menu names change between versions. The Hub reads its JSON format; I could not test it against the live app, so tell me if an import comes out wrong.'),
    h('h3', {}, 'Private push (REST API)'),
    d.pushUrl ? h('p', {}, 'Address: ', code(d.pushUrl)) : h('p', { class: 'banner amber' }, 'The private remote address is not on yet, so the phone cannot reach the Hub away from home. Turn on remote access in Settings (it uses Tailscale, and the phone needs the Tailscale app too).'),
    key, h('div', { class: 'row' }, gen, d.syncKey ? rev : null),
    h('p', { class: 'muted small' }, 'This key can do exactly one thing: send health data to that one address. It cannot read anything, approve anything, or open the dashboard.'),
    h('details', {}, h('summary', {}, 'Free alternative: an iPhone Shortcut'), h('p', {}, 'A Shortcut can use Find Health Samples for each measure, build text in the Hub\'s JSON format, and Save File into the iCloud folder in step 2 on a daily automation. It works with no app and no network, but takes about twenty minutes to build. The format:'),
      h('pre', {}, '{ "format": "hub-health",\n  "samples": [ {"metric":"steps","start":"2026-10-03T08:00:00-04:00","value":812,"source":"iPhone"},\n               {"metric":"resting_hr","start":"2026-10-03T07:00:00-04:00","value":57} ],\n  "sleep":   [ {"start":"2026-10-02T23:10:00-04:00","end":"2026-10-03T06:50:00-04:00","stage":"asleep"} ],\n  "workouts":[ {"activity":"Running","start":"2026-10-03T06:30:00-04:00","end":"2026-10-03T07:10:00-04:00","distance_m":5000,"energy_kcal":410} ] }'))));

  el.append(card('What has been imported', d.imports.length ? h('table', {}, h('thead', {}, h('tr', {}, ['When', 'What', 'Result'].map((x) => h('th', {}, x)))),
    h('tbody', {}, d.imports.map((i) => h('tr', {}, h('td', {}, when(i.at)), h('td', {}, `${i.file} `, pill(i.kind.replace('_', ' '))), h('td', {}, pill(i.status, i.status === 'done' ? 'green' : i.status === 'partial' ? 'amber' : 'red'), ' ', i.note || ''))))) : empty('Nothing yet.')));
}

// ---------- check-ups: the repeat schedule for procedures, with a reminder ----------
const STATE = { ok: ['', 'gray'], reminder_time: ['time to book', 'amber'], overdue: ['date has passed', 'red'], paused: ['paused', 'gray'] };

function planForm(existing, onDone, defaults) {
  const name = h('input', { placeholder: 'e.g. Colonoscopy', value: existing?.name ?? '' });
  const every = h('input', { type: 'number', min: 1, max: 50, step: 1, value: existing ? existing.intervalMonths / 12 : '', placeholder: 'e.g. 5' });
  const unitSel = h('select', {}, [['years', 'years'], ['months', 'months']].map(([v, t]) => h('option', { value: v }, t)));
  if (existing && existing.intervalMonths % 12 !== 0) { unitSel.value = 'months'; every.value = existing.intervalMonths; }
  const last = h('input', { type: 'date', max: new Date().toISOString().slice(0, 10), value: existing?.lastDone ?? '' });
  const next = h('input', { type: 'date', value: existing?.nextDue ?? '' });
  const lead = h('input', { type: 'number', min: 0, max: 60, step: 1, value: existing?.remindMonthsBefore ?? defaults, placeholder: String(defaults) });
  const showName = h('input', { type: 'checkbox', checked: existing?.showNameInReminder ?? false });
  const notes = h('input', { placeholder: 'Anything to remember (optional)', value: existing?.notes ?? '' });
  const save = h('button', { class: 'btn primary', onclick: () => button(save, async () => {
    const body = { name: name.value, remindMonthsBefore: lead.value, showNameInReminder: showName.checked, notes: notes.value };
    if (every.value) body[unitSel.value === 'years' ? 'intervalYears' : 'intervalMonths'] = every.value;
    // the date the owner typed last wins; the other is worked out from the interval
    if (next.value && (!existing || next.value !== existing.nextDue)) body.nextDueOn = next.value;
    if (last.value && last.value !== existing?.lastDone) body.lastDoneOn = last.value;
    await post(existing ? `/api/health/procedures/${existing.planId}` : '/api/health/procedures', body);
    toast('Saved. The reminder is on your Reminders list.'); onDone();
  }) }, existing ? 'Save changes' : 'Save and set the reminder');
  return h('div', {},
    h('div', { class: 'grid' }, field('Procedure', name), h('div', {}, field('Repeats every', h('div', { class: 'row' }, every, unitSel), 'As your doctor set it. The Hub does not suggest how often.'))),
    h('div', { class: 'grid' }, field('Last done', last, 'If you know it, the next date is worked out for you.'), field('Next due', next, 'Or type the date it is next due.'), field('Remind me this many months before', lead)),
    field('Notes', notes),
    h('label', { class: 'row' }, showName, 'Show the name in the reminder (otherwise it says only "Book a health appointment")'), save);
}

async function checkups(el) {
  const d = await api('/api/health/procedures');
  el.append(card('Procedures and screenings you keep on a repeat schedule',
    h('p', {}, 'Tell the Hub how often something repeats and when it was last done (or when it is next due). It puts one reminder on your Reminders list ahead of the date, and moves the date on when you record that it was done.'),
    h('p', { class: 'muted small' }, 'You set the interval from what your doctor said. The Hub never suggests how often anything should be done, and a reminder is not medical advice. The names stay in the encrypted Health file; the reminder on your phone says only "Book a health appointment" unless you choose to show the name.')));
  const list = d.plans.map((p) => {
    const [txt, kind] = STATE[p.state];
    const edit = h('div', { hidden: true });
    const toggle = h('button', { class: 'btn small', onclick: () => { edit.hidden = !edit.hidden; if (!edit.hidden && !edit.firstChild) edit.append(planForm(p, reload, d.defaultRemindMonthsBefore)); } }, 'Change');
    const doneOn = h('input', { type: 'date', max: d.today, value: d.today, 'aria-label': 'Date it was done' });
    const done = h('button', { class: 'btn small primary', onclick: () => button(done, async () => { await post(`/api/health/procedures/${p.planId}/done`, { doneOn: doneOn.value }); toast('Recorded. The next date and reminder are set.'); reload(); }) }, 'I had it done');
    const del = h('button', { class: 'btn small danger', onclick: () => { if (confirm(`Stop keeping the schedule for ${p.name}? Its open reminder is removed.`)) button(del, async () => { await post(`/api/health/procedures/${p.planId}/delete`, {}); toast('Removed.'); reload(); }); } }, 'Remove');
    return card(null,
      h('div', { class: 'row between' }, h('strong', {}, p.name), txt ? pill(txt, kind) : null),
      h('p', {}, `Every ${p.every}. ${p.lastDone ? `Last done ${p.lastDone}. ` : ''}Next due ${p.nextDue}${p.status === 'active' ? ` (${p.daysUntilDue < 0 ? `${-p.daysUntilDue} days ago` : p.daysUntilDue === 0 ? 'today' : `in ${p.daysUntilDue} days`}).` : '.'}`),
      p.status === 'active' ? h('p', { class: 'muted small' }, p.reminderOnYourList ? `Reminder on your list for ${p.remindOn} (${p.remindMonthsBefore} month${p.remindMonthsBefore === 1 ? '' : 's'} ahead).` : p.daysUntilReminder <= 0 ? 'The reminder time has come; tick off or reschedule the reminder on your list when you have booked it.' : `Reminder will show on ${p.remindOn}.`) : null,
      p.notes ? h('p', { class: 'muted small' }, p.notes) : null,
      h('div', { class: 'row' }, doneOn, done, toggle, del), edit);
  });
  el.append(...list);
  if (!list.length) el.append(card(null, empty('Nothing yet. Add one below, for example a colonoscopy every 5 years.')));
  el.append(h('details', { open: !list.length }, h('summary', {}, 'Add a procedure'), card(null, planForm(null, reload, d.defaultRemindMonthsBefore))));
}

// ---------- privacy and settings ----------
async function privacy(el) {
  const d = await api('/api/health/home');
  const s = d.settings;
  const save = async (patch) => { await post('/api/health/settings', patch); toast('Saved.'); reload(); };
  el.append(card('Asking the AI about your health',
    h('p', {}, 'The AI on this Mac (Ollama) answers health questions with no permission needed, because nothing leaves this Mac. This switch is only about the CLOUD AI: when it is on, Claude can also answer, and the parts of your health data it reads are sent to Claude (Anthropic) to produce the answer.'),
    h('p', { class: 'muted small' }, 'When it is off, nothing from your health data is ever sent to the AI. The charts, records and imports on these pages never use the AI either way.'),
    h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: s.assistantAccess, onchange: (e) => save({ assistantAccess: e.target.checked }).catch((x) => toast(x.message, 'error')) }), 'Also let Claude (cloud) read my health data to answer my questions'),
    h('p', { class: 'muted small' }, 'The AI is told it is not a clinician: it describes your data and compares it with your own usual, and never diagnoses or gives medical advice.')));
  const units = h('select', {}, [['us', 'US (lb, miles, °F)'], ['metric', 'Metric (kg, km, °C)']].map(([v, t]) => h('option', { value: v }, t))); units.value = s.units || 'us';
  const num = (v, ph, min, max) => h('input', { type: 'number', value: v ?? '', placeholder: ph, min, max });
  const sleepG = num(s.sleepGoalHours, 'e.g. 8', 4, 12), stepG = num(s.stepGoal, 'e.g. 8000', 1000, 50000), wkG = num(s.workoutsPerWeekGoal, 'e.g. 3', 1, 14), stale = num(s.staleAfterDays, '3', 2, 30);
  const notify = h('input', { type: 'checkbox', checked: s.notifyChanges });
  const saveAll = h('button', { class: 'btn primary', onclick: () => button(saveAll, () => save({ units: units.value, sleepGoalHours: sleepG.value, stepGoal: stepG.value, workoutsPerWeekGoal: wkG.value, staleAfterDays: stale.value, notifyChanges: notify.checked })) }, 'Save');
  el.append(card('Your preferences', h('div', { class: 'grid' }, field('Units', units), field('Sleep goal (hours)', sleepG), field('Step goal', stepG), field('Workouts per week goal', wkG), field('Tell me if data stops updating after (days)', stale)),
    h('label', { class: 'row' }, notify, 'Add a line to my brief when something changes from my usual'), h('p', { class: 'muted small' }, 'Health notices never put details on your phone: they say only that something changed and wait for your morning brief.'), saveAll));
  el.append(card('Where it is kept', h('ul', {}, [
    'Everything is stored on this Mac Mini in its own database file, separate from calendar, tasks and email. No other part of the Hub opens it.',
    'Medical record names and details are encrypted inside that file. Daily summaries and workouts are not.',
    'The activity log records that something was imported or read, never a value or a name.',
    'The Schedule and Travel agents cannot see any of it. The Health agent cannot see your calendar or email.'].map((t) => h('li', {}, t))),
    h('p', { class: 'banner amber' }, 'FileVault (whole-disk encryption) is OFF on this Mac Mini unless you have turned it on since I last checked. With it on, a stolen Mac or drive cannot be read. Turn it on in System Settings > Privacy & Security > FileVault.')));
  const typed = h('input', { placeholder: 'Type DELETE' });
  const del = h('button', { class: 'btn danger', onclick: () => button(del, async () => { await post('/api/health/delete-all', { confirm: typed.value }); toast('All health data deleted.'); location.hash = '#/health'; reload(); }) }, 'Delete all my health data');
  el.append(card('Delete everything', h('p', {}, 'This erases every health reading, sleep night, workout, medical record and import record the Hub holds. Your iPhone\'s Health app is not touched, and you can import again later. It cannot be undone.'), h('div', { class: 'row' }, typed, del)));
}

// ---------- the Health agent's own page (under Agents) ----------
export function tabs() {
  return [
    { id: 'overview', label: 'Overview', render: (el, { agent, tools }) => { el.append(h('p', {}, h('a', { class: 'btn primary', href: '#/health' }, 'Open my health data'), ' ', h('a', { class: 'btn', href: '#/chat' }, 'Chat')), h('div', { class: 'grid' }, card('What it does', h('ul', {}, agent.responsibilities.map((r) => h('li', {}, r)))), card('What it will never do', h('ul', {}, agent.notResponsible.map((r) => h('li', {}, r)))), card('What it works with', h('p', {}, agent.relies), h('p', { class: 'muted small' }, `${tools.length} tools. Reading your data is all it does, except keeping your procedure schedule and its reminders, which always ask you first. It cannot see your calendar, tasks or email, and no other agent can see its data.`)))); } },
    { id: 'permissions', label: 'Permissions', render: (el, { tools }) => { el.append(card('Everything it can do', h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Action'), h('th', {}, 'What happens'))), h('tbody', {}, tools.map((t) => h('tr', {}, h('td', {}, h('code', {}, t.name)), h('td', {}, levelPill(t.level), h('div', { class: 'small muted' }, t.description)))))))); } },
    { id: 'activity', label: 'Activity', render: (el, { recent }) => { const mine = recent.filter((r) => /^(health_|document_)/.test(r.tool)); el.append(card('Recent health activity', mine.length ? h('ul', { class: 'list' }, mine.map((r) => h('li', {}, h('span', { class: 'muted small' }, when(r.at)), '  ', h('code', {}, r.tool), ' ', pill(r.result, r.result === 'success' ? 'green' : 'red'), h('span', { class: 'muted small' }, ` — ${r.by}`)))) : empty('Nothing yet.'), h('p', { class: 'muted small' }, 'The log records that something was read or imported, never what it contained.'))); } },
  ];
}
