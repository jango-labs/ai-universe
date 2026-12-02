import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AGENT5_PROMPT_TEMPLATE } from '../src/agents/photography/prompt-template.ts';
import { buildAgent5Prompt, photographyTools } from '../src/agents/photography/prompt.ts';
import { PHOTOGRAPHY_SCHEMAS } from '../src/agents/photography/schemas.ts';
import { makeOrchestrator } from '../src/app.ts';
import { assembleContext } from '../src/core/context/assemble.ts';
import { text, toolUse } from '../src/core/model/index.ts';
import { ScriptedModel } from '../src/core/model/scripted.ts';
import { labelIntent } from '../src/core/orchestrator/index.ts';
import { planUndo } from '../src/core/undo.ts';
import { sunDay } from '../src/services/photography/sun.ts';
import { judge, type WeatherHour, type WeatherProvider } from '../src/services/photography/weather.ts';
import { syncAll } from '../src/services/sync.ts';
import { makeHub } from './helpers.ts';
import type { AddressInfo } from 'node:net';
import { createDevice, startServer } from '../src/interfaces/http/server.ts';
import { handleMcp } from '../src/interfaces/mcp/protocol.ts';
import { AGENTS } from '../src/agents/registry.ts';

type Hub = ReturnType<typeof makeHub>;
const TZ = 'America/New_York';
const APPROVER = { channel: 'cli' as const, name: 'owner' };
const PHOTO = { agent: 'photography', origin: 'user' as const };
const FAIRFAX = { name: 'Home', lat: 38.85, lon: -77.3 };
const localTime = (iso: string) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: false }).format(new Date(iso));
const minutes = (iso: string) => { const [h, m] = localTime(iso).split(':').map(Number); return h! * 60 + m!; };

async function world(withHome = true) {
  const h = makeHub();
  const personal = h.backend.addCalendar('Personal');
  await h.app.calendar.discover();
  h.app.calendar.setInclusion('Personal', { access: 'write' });
  await h.app.calendar.setupHub();
  await h.app.tasks.discoverLists();
  h.app.context.setActive({ namespace: 'profile', key: 'home_timezone', value: TZ, decidedBy: 'owner' });
  if (withHome) h.app.context.setActive({ namespace: 'photography', key: 'home_location', value: FAIRFAX, decidedBy: 'owner' });
  await syncAll(h.app);
  return { h, personal };
}
async function doIt(h: Hub, tool: string, args: unknown) {
  const r = await h.app.gateway.invoke(tool, args, PHOTO);
  assert.equal(r.status, 'pending_confirmation', `${tool}: ${JSON.stringify(r)}`);
  const d = await h.app.gateway.decide((r as { confirmationId: string }).confirmationId, 'approve', APPROVER);
  assert.equal(d.status, 'approved', JSON.stringify(d));
  assert.equal((d as unknown as { result: { status: string } }).result.status, 'ok', JSON.stringify(d));
  return (d as unknown as { result: { result: Record<string, any> } }).result.result;
}
const read = async (h: Hub, tool: string, args: unknown = {}) => {
  const r = await h.app.gateway.invoke(tool, args, PHOTO);
  assert.equal(r.status, 'ok', `${tool}: ${JSON.stringify(r)}`);
  return (r as unknown as { result: Record<string, any> }).result;
};
/** "Undo that", the way the owner does it: asked, approved, then done. */
const undo = async (h: Hub) => {
  const r = await h.app.gateway.invoke('undo_last', {}, { agent: 'schedule', origin: 'user' });
  assert.equal(r.status, 'pending_confirmation', JSON.stringify(r));
  const d = await h.app.gateway.decide((r as { confirmationId: string }).confirmationId, 'approve', APPROVER);
  assert.equal((d as unknown as { result: { status: string } }).result.status, 'ok', JSON.stringify(d));
};
const shoot = async (h: Hub, over: Record<string, unknown> = {}) => (await doIt(h, 'photography_shoot_create', { name: 'Sunset at the reservoir', subject: 'water and sky', light: 'golden_evening', durationMinutes: 90, ...over })).shoot.id as string;

// ---------- the sun ----------

test('sun: times are sensible, in order, and agree with the length of the day', () => {
  const d = sunDay('2026-10-16', FAIRFAX.lat, FAIRFAX.lon, TZ);
  const rise = minutes(d.sunrise!), set = minutes(d.sunset!);
  assert.ok(rise > 7 * 60 + 10 && rise < 7 * 60 + 30, `sunrise ${localTime(d.sunrise!)}`);
  assert.ok(set > 18 * 60 + 20 && set < 18 * 60 + 40, `sunset ${localTime(d.sunset!)}`);
  // evening: daylight ends, golden hour straddles sunset, then blue hour, then dark
  assert.ok(d.goldenEvening!.start < d.sunset! && d.sunset! < d.goldenEvening!.end);
  assert.equal(d.blueEvening!.start, d.goldenEvening!.end);
  assert.ok(d.night!.start > d.blueEvening!.end);
  assert.ok(d.night!.end > d.night!.start && d.night!.end.slice(0, 10) > '2026-10-16', 'dark sky runs into the next morning');
  // the morning mirrors it
  assert.ok(d.blueMorning!.end === d.goldenMorning!.start && d.goldenMorning!.end === d.daylight!.start);
  // days get shorter into November
  const n = sunDay('2026-11-16', FAIRFAX.lat, FAIRFAX.lon, TZ);
  assert.ok(Date.parse(n.sunset!) - Date.parse(n.sunrise!) < Date.parse(d.sunset!) - Date.parse(d.sunrise!));
});

test('sun: the far north in midsummer has no sunset, and the other hemisphere works too', () => {
  const t = sunDay('2026-06-21', 69.6, 18.9, 'Europe/Oslo');
  assert.equal(t.sunset, null);
  assert.match(t.note ?? '', /does not set/);
  const s = sunDay('2026-10-16', -33.87, 151.2, 'Australia/Sydney');
  const sunrise = new Intl.DateTimeFormat('en-US', { timeZone: 'Australia/Sydney', hour: 'numeric', minute: '2-digit', hour12: false }).format(new Date(s.sunrise!));
  assert.match(sunrise, /^0?6:/, `Sydney sunrise ${sunrise}`);
});

test('weather judging: rain and a flat overcast hurt a sunset, clear sky is best for night, wind counts', () => {
  const hr = (h: number, o: Partial<WeatherHour>): WeatherHour => ({ timeUtc: `2026-10-16T${String(h).padStart(2, '0')}:00:00.000Z`, cloudPct: 30, rainChancePct: 0, windKmh: 5, tempC: 15, ...o });
  const good = judge([hr(22, {})], '2026-10-16T22:00:00.000Z', '2026-10-16T22:50:00.000Z', 'golden_evening')!;
  const rainy = judge([hr(22, { rainChancePct: 80 })], '2026-10-16T22:00:00.000Z', '2026-10-16T22:50:00.000Z', 'golden_evening')!;
  const flat = judge([hr(22, { cloudPct: 100 })], '2026-10-16T22:00:00.000Z', '2026-10-16T22:50:00.000Z', 'golden_evening')!;
  const windy = judge([hr(22, { windKmh: 55 })], '2026-10-16T22:00:00.000Z', '2026-10-16T22:50:00.000Z', 'golden_evening')!;
  assert.ok(good.score > flat.score && good.score > rainy.score && good.score > windy.score);
  assert.match(rainy.summary, /80% chance of rain/);
  const clearNight = judge([hr(3, { cloudPct: 0 })], '2026-10-16T03:00:00.000Z', '2026-10-16T04:00:00.000Z', 'night')!;
  const cloudyNight = judge([hr(3, { cloudPct: 90 })], '2026-10-16T03:00:00.000Z', '2026-10-16T04:00:00.000Z', 'night')!;
  assert.ok(clearNight.score > cloudyNight.score + 40);
  assert.equal(judge([hr(22, {})], '2026-10-20T22:00:00.000Z', '2026-10-20T22:50:00.000Z', 'golden_evening'), null, 'beyond the forecast');
});

// ---------- the brief, the walls ----------

test('the Photography prompt is word-for-word the design document, every placeholder is filled, and every tool has a schema', async () => {
  const doc = fs.readFileSync(path.join(import.meta.dirname, '..', 'docs', 'Agent-5-Photography-Design.md'), 'utf8');
  const i = doc.indexOf('## 9. Agent 5 System Prompt');
  const j = doc.indexOf('```\n', i) + 4;
  assert.equal(AGENT5_PROMPT_TEMPLATE, doc.slice(j, doc.indexOf('\n```', j)));
  const { h } = await world();
  try {
    const ctx = await assembleContext('photography', { context: h.app.context, memory: h.app.memory, now: h.clock.now(), defaultTimezone: TZ });
    const p = buildAgent5Prompt(ctx, photographyTools(h.app.registry.list()), 'none');
    assert.equal(/\{\{[a-z_0-9]+\}\}/.test(p), false);
    assert.match(p, /photography_find_windows — READ/);
    assert.match(p, /photography_shoot_delete — ALWAYS CONFIRM/);
    assert.match(p, /photography_shoot_schedule — EXECUTE WITH CONFIRMATION/);
    assert.doesNotMatch(p, /calendar_create_event —/);
    assert.doesNotMatch(p, /demo_/);
    assert.equal(p.includes('38.85'), false, 'the exact home coordinates are not put in the prompt');
    const mine = h.app.registry.list().map((t) => t.name).filter((n) => n.startsWith('photography_')).sort();
    assert.deepEqual(Object.keys(PHOTOGRAPHY_SCHEMAS).sort(), mine);
  } finally { h.cleanup(); }
});

test('agents are walled off: nobody else can use photography tools, and Photography cannot change the calendar, tasks or mail itself', async () => {
  const { h } = await world();
  try {
    for (const agent of ['schedule', 'travel', 'health']) {
      for (const t of ['photography_shoots_list', 'photography_shoot_create']) assert.equal((await h.app.gateway.invoke(t, {}, { agent, origin: 'user' })).status, 'denied', `${agent} ${t}`);
    }
    for (const t of ['calendar_create_event', 'calendar_delete_event', 'tasks_create', 'email_search', 'permissions_grant', 'away_state_set', 'travel_trips_list', 'health_overview', 'data_export']) {
      const r = await h.app.gateway.invoke(t, {}, PHOTO);
      assert.equal(r.status, 'denied', t);
    }
    assert.notEqual((await h.app.gateway.invoke('calendar_free_busy', { from: '2026-10-05T00:00', to: '2026-10-06T00:00' }, PHOTO)).status, 'denied');
    assert.ok(h.app.db.prepare("SELECT 1 FROM audit_log WHERE agent='photography' AND tool='calendar_create_event' AND result='denied'").get());
  } finally { h.cleanup(); }
});

// ---------- shoots ----------

test('shoots: creating one waits for approval; bad input is refused with a plain reason; update, undo and delete work', async () => {
  const { h } = await world();
  try {
    const waiting = await h.app.gateway.invoke('photography_shoot_create', { name: 'Fog at the lake', light: 'blue_morning' }, PHOTO);
    assert.equal(waiting.status, 'pending_confirmation');
    assert.equal(h.app.photography.listShoots().length, 0, 'nothing yet');
    for (const [args, why] of [
      [{}, /needs a name/], [{ name: 'x', light: 'purple' }, /light must be one of/], [{ name: 'x', lat: 10 }, /both a latitude and a longitude/],
      [{ name: 'x', durationMinutes: 5 }, /15 to 720/], [{ name: 'x', bogus: 1 }, /Unknown field/], [{ name: 'x', earliestDate: '2026-12-01', latestDate: '2026-11-01' }, /earliest date/], [{ name: 'x', status: 'scheduled' }, /cannot start out scheduled/],
    ] as [Record<string, unknown>, RegExp][]) {
      const r = await h.app.gateway.invoke('photography_shoot_create', args, PHOTO);
      assert.equal(r.status, 'denied', JSON.stringify(args));
      assert.match((r as { reason: string }).reason, why);
    }
    const id = await shoot(h);
    const upd = await doIt(h, 'photography_shoot_update', { shootId: id, durationMinutes: 120, gear: ['tripod', '24mm'] });
    assert.equal(upd.shoot.durationMinutes, 120);
    assert.deepEqual(upd.shoot.gear, ['tripod', '24mm']);
    // undo the change, then the creation
    const p = planUndo(h.app)!;
    assert.equal(p.kind, 'restoreShoot');
    await undo(h);
    assert.equal(h.app.photography.getShoot(id).duration_min, 90);
    const p2 = planUndo(h.app)!;
    assert.equal(p2.kind, 'deleteShoot');
    await undo(h);
    assert.equal(h.app.photography.listShoots().length, 0);
    // delete always asks, and can be undone
    const id2 = await shoot(h, { name: 'Barn' });
    await doIt(h, 'photography_shoot_delete', { shootId: id2 });
    assert.equal(h.app.photography.listShoots().length, 0);
    await undo(h);
    assert.equal(h.app.photography.getShoot(id2).name, 'Barn');
  } finally { h.cleanup(); }
});

// ---------- the light, then free time ----------

test('light: needs a home location (or a place); then gives times for the days asked, in the home time zone', async () => {
  const { h } = await world(false);
  try {
    const r = await h.app.gateway.invoke('photography_light', {}, PHOTO);
    assert.equal(r.status, 'denied');
    assert.match((r as { reason: string }).reason, /home location is not set/);
    const far = await read(h, 'photography_light', { lat: 69.6, lon: 18.9, from: '2026-06-21', days: 2 });
    assert.equal(far.days.length, 2);
    assert.match(far.days[0].note, /does not set/);
    h.app.context.setActive({ namespace: 'photography', key: 'home_location', value: FAIRFAX, decidedBy: 'owner' });
    const ok = await read(h, 'photography_light', { from: '2026-10-16', days: 3 });
    assert.equal(ok.days.length, 3);
    assert.match(ok.days[0].goldenEvening, /^\d{1,2}:\d{2} [AP]M – \d{1,2}:\d{2} [AP]M$/);
    assert.equal(ok.timezone, TZ);
  } finally { h.cleanup(); }
});

test('windows: the whole outing must be free, a clash moves the answer to another day, and being away hides home-area days', async () => {
  const { h, personal } = await world();
  try {
    const id = await shoot(h);
    const base = await read(h, 'photography_find_windows', { shootId: id, from: '2026-10-05', to: '2026-10-11', count: 10 });
    assert.equal(base.options.length, 7, 'one evening golden hour a day');
    assert.match(base.weather, /switched off/);
    const first = base.options[0];
    assert.equal(first.date, '2026-10-05');
    // the session = travel buffer (30 min) before the light, and at least the shoot's length after it starts
    const day = sunDay('2026-10-05', FAIRFAX.lat, FAIRFAX.lon, TZ);
    assert.equal(Date.parse(first.sessionStart), Date.parse(day.goldenEvening!.start) - 30 * 60_000);
    assert.ok(Date.parse(first.sessionEnd) - Date.parse(first.sessionStart) >= 120 * 60_000);
    // a dinner in the way removes that day only
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Dinner', startUtc: day.goldenEvening!.start, endUtc: new Date(Date.parse(day.goldenEvening!.start) + 3600_000).toISOString() });
    await syncAll(h.app);
    const clash = await read(h, 'photography_find_windows', { shootId: id, from: '2026-10-05', to: '2026-10-11', count: 10 });
    assert.equal(clash.options.length, 6);
    assert.equal(clash.options[0].date, '2026-10-06');
    assert.equal(clash.skippedBecause.busy, 1);
    // away for 8-9 Oct: those evenings go too, but a shoot with its own place is still offered
    h.app.context.setActive({ namespace: 'state', key: 'away:t1', value: { from: '2026-10-08', to: '2026-10-09' }, decidedBy: 'owner' });
    const away = await read(h, 'photography_find_windows', { shootId: id, from: '2026-10-05', to: '2026-10-11', count: 10 });
    assert.deepEqual(away.options.map((o: { date: string }) => o.date), ['2026-10-06', '2026-10-07', '2026-10-10', '2026-10-11']);
    assert.equal(away.skippedBecause.away, 2);
    const trip = await read(h, 'photography_find_windows', { light: 'golden_evening', durationMinutes: 60, lat: 41.4, lon: -8.6, place: 'Porto', from: '2026-10-08', to: '2026-10-09' });
    assert.equal(trip.options.length, 2, 'a place of its own is not hidden by an away period');
    // ad hoc search needs both light and length; daylight finds the first free stretch
    const bad = await h.app.gateway.invoke('photography_find_windows', { light: 'night' }, PHOTO);
    assert.equal(bad.status, 'denied');
    const dl = await read(h, 'photography_find_windows', { light: 'daylight', durationMinutes: 120, from: '2026-10-06', to: '2026-10-06' });
    assert.equal(dl.options.length, 1);
    assert.ok(Date.parse(dl.options[0].sessionEnd) - Date.parse(dl.options[0].sessionStart) === 150 * 60_000, 'travel plus shooting');
  } finally { h.cleanup(); }
});

test('windows: with weather switched on the forecast ranks the options; a failing or short forecast never breaks the answer', async () => {
  const { h } = await world();
  try {
    const id = await shoot(h);
    const hours: WeatherHour[] = [];
    for (let d = 5; d <= 9; d++) for (let hr = 0; hr < 24; hr++) hours.push({ timeUtc: `2026-10-${String(d).padStart(2, '0')}T${String(hr).padStart(2, '0')}:00:00.000Z`, cloudPct: 35, rainChancePct: d === 5 ? 90 : d === 7 ? 0 : 30, windKmh: 8, tempC: 14 });
    const calls: string[] = [];
    const fake: WeatherProvider = { name: 'Fake', forecast: async (lat, lon) => { calls.push(`${lat},${lon}`); return hours; } };
    h.app.photography.d.weather = fake;
    h.app.context.setActive({ namespace: 'photography', key: 'weather_enabled', value: true, decidedBy: 'owner' });
    const r = await read(h, 'photography_find_windows', { shootId: id, from: '2026-10-05', to: '2026-10-11', count: 7 });
    assert.equal(r.options[0].date, '2026-10-07', 'the dry day comes first');
    assert.equal(r.options[1].date, '2026-10-06', 'then the 30% rain day');
    assert.equal(r.options.find((o: { date: string }) => o.date === '2026-10-10').weather.summary, 'The forecast does not reach this far yet.');
    assert.match(r.weather, /Forecast from Fake/);
    assert.equal(calls.length, 1);
    await read(h, 'photography_find_windows', { shootId: id, from: '2026-10-05', to: '2026-10-07' });
    assert.equal(calls.length, 1, 'the forecast is reused for half an hour');
    // the forecast service is down
    h.app.photography.d.weather = { name: 'Broken', forecast: async () => { throw new Error('no network'); } };
    (h.app.photography as unknown as { forecastCache: Map<string, unknown> }).forecastCache.clear();
    const down = await read(h, 'photography_find_windows', { shootId: id, from: '2026-10-05', to: '2026-10-07' });
    assert.equal(down.options.length, 3);
    assert.match(down.weather, /could not be fetched \(no network\)/);
    assert.equal(down.options[0].weather, null);
  } finally { h.cleanup(); }
});

// ---------- a particular day ----------

test('a chosen day: find_windows takes a date; the weather tool gives that day\'s conditions, temperatures, rain, wind and the light, and says so when it cannot', async () => {
  const { h } = await world();
  try {
    const id = await shoot(h);
    const one = await read(h, 'photography_find_windows', { shootId: id, date: '2026-10-09' });
    assert.deepEqual(one.options.map((o: { date: string }) => o.date), ['2026-10-09']);
    assert.equal((await h.app.gateway.invoke('photography_find_windows', { shootId: id, date: 'friday' }, PHOTO)).status, 'denied');
    // weather off: a plain explanation, nothing fetched
    const off = await read(h, 'photography_weather', { shootId: id, date: '2026-10-09' });
    assert.equal(off.status, 'off');
    assert.match(off.message, /Photography > Settings/);
    const calls: string[] = [];
    const hours: WeatherHour[] = [];
    for (let d = 8; d <= 10; d++) for (let hr = 0; hr < 24; hr++) hours.push({ timeUtc: `2026-10-${String(d).padStart(2, '0')}T${String(hr).padStart(2, '0')}:00:00.000Z`, cloudPct: d === 9 ? 85 : 20, rainChancePct: d === 9 ? (hr >= 23 ? 70 : 20) : 0, windKmh: d === 9 ? 30 : 5, tempC: 10 + (hr >= 12 && hr <= 20 ? 8 : 0), code: d === 9 ? (hr >= 23 ? 63 : 3) : 0 });
    h.app.photography.d.weather = { name: 'Fake', forecast: async (la, lo) => { calls.push(`${la},${lo}`); return hours; } };
    h.app.context.setActive({ namespace: 'photography', key: 'weather_enabled', value: true, decidedBy: 'owner' });
    const ok = await read(h, 'photography_weather', { shootId: id, date: '2026-10-09', start: '2026-10-09T17:00', end: '2026-10-09T18:30' });
    assert.equal(ok.status, 'ok');
    assert.equal(ok.day.conditions, 'overcast', 'daytime hours only: the evening rain starts after sunset');
    assert.deepEqual([ok.day.highC, ok.day.lowC, ok.day.highF, ok.day.lowF], [18, 10, 64, 50]);
    assert.equal(ok.day.code, 3, 'the picture code is the worst of the day');
    assert.ok(ok.hourly.length >= 10 && ok.hourly.every((x: { label: string; conditions: string; night: boolean }) => x.label && x.conditions));
    assert.equal(ok.hourly[0].night, true, 'the hour before sunrise is drawn as night');
    assert.equal(ok.session.code, 3);
    assert.equal(ok.day.rainChancePct, 20);
    assert.equal(ok.day.windMph, 19);
    assert.equal(ok.light[0].label, 'evening golden hour');
    assert.ok(ok.session.score < 100 && ok.session.conditions === 'overcast');
    assert.match(ok.note, /Forecast from Fake/);
    assert.equal(calls.length, 1);
    // a clear day, and a day the forecast does not reach (or is past)
    assert.equal((await read(h, 'photography_weather', { shootId: id, date: '2026-10-10' })).day.conditions, 'clear');
    const far = await read(h, 'photography_weather', { shootId: id, date: '2026-10-25' });
    assert.equal(far.status, 'out_of_range');
    assert.match(far.message, /does not reach 2026-10-25/);
    // another place by coordinates, and bad input
    const porto = await read(h, 'photography_weather', { date: '2026-10-09', lat: 41.15, lon: -8.61, place: 'Porto' });
    assert.equal(porto.place, 'Porto');
    for (const bad of [{}, { date: '10/09' }, { date: '2026-10-09', start: '2026-10-09T17:00' }, { date: '2026-10-09', start: '2026-10-09T19:00', end: '2026-10-09T18:00' }, { date: '2026-10-09', bogus: 1 }]) assert.equal((await h.app.gateway.invoke('photography_weather', bad, PHOTO)).status, 'denied', JSON.stringify(bad));
    // the forecast service is down
    h.app.photography.d.weather = { name: 'Broken', forecast: async () => { throw new Error('offline'); } };
    (h.app.photography as unknown as { forecastCache: Map<string, unknown> }).forecastCache.clear();
    const down = await read(h, 'photography_weather', { shootId: id, date: '2026-10-09' });
    assert.equal(down.status, 'unavailable');
    assert.match(down.message, /offline/);
    // a shoot already on the calendar is checked at its own day and time, with no date needed
    const sc = await doIt(h, 'photography_shoot_schedule', { shootId: id, start: '2026-10-09T17:00', end: '2026-10-09T18:30' });
    assert.equal(sc.shoot.status, 'scheduled');
    h.app.photography.d.weather = { name: 'Fake', forecast: async () => hours };
    (h.app.photography as unknown as { forecastCache: Map<string, unknown> }).forecastCache.clear();
    const mine = await read(h, 'photography_weather', { shootId: id });
    assert.equal([mine.status, mine.date].join(' '), 'ok 2026-10-09');
    assert.equal(mine.session.conditions, 'overcast');
    assert.equal((await h.app.gateway.invoke('photography_weather', { shootId: id, date: undefined }, PHOTO)).status, 'ok');
    const unsched = await doIt(h, 'photography_shoot_unschedule', { shootId: id });
    assert.equal(unsched.shoot.status, 'planned');
    const nodate = await h.app.gateway.invoke('photography_weather', { shootId: id }, PHOTO);
    assert.equal(nodate.status, 'denied');
    assert.match((nodate as { reason: string }).reason, /date is required/);
    // any day and time can be put on the calendar, not just the suggested ones
    const own = await doIt(h, 'photography_shoot_schedule', { shootId: id, start: '2026-10-14T06:15', end: '2026-10-14T08:00' });
    assert.equal(own.shoot.status, 'scheduled');
    assert.match(own.shoot.scheduled, /Oct 14.*6:15 AM/);
  } finally { h.cleanup(); }
});

// ---------- the calendar ----------

test('schedule: puts a Hub-made event on the calendar, refuses clashes and past times, undo removes it; unschedule removes only the Hub event', async () => {
  const { h, personal } = await world();
  try {
    const id = await shoot(h, { place: 'Reservoir', gear: ['tripod'] });
    const win = (await read(h, 'photography_find_windows', { shootId: id, from: '2026-10-06', to: '2026-10-06' })).options[0];
    const bad = await h.app.gateway.invoke('photography_shoot_schedule', { shootId: id, start: '2026-10-02T06:00', end: '2026-10-02T07:00' }, PHOTO);
    assert.match((bad as { reason: string }).reason, /already past/);
    const s = await doIt(h, 'photography_shoot_schedule', { shootId: id, start: win.sessionStart, end: win.sessionEnd });
    assert.equal(s.shoot.status, 'scheduled');
    assert.equal(s.shoot.calendarEventMissing, false);
    const ev = h.backend.events.find((e) => e.title === 'Shoot: Sunset at the reservoir')!;
    assert.equal(ev.startUtc, win.sessionStart);
    assert.equal(ev.location, 'Reservoir');
    assert.equal(h.app.calendar.eventById(h.app.photography.getShoot(id).event_ref!)!.created_by, 'hub');
    // the same hour is no longer free, and a second schedule of the same shoot is refused
    const again = await h.app.gateway.invoke('photography_shoot_schedule', { shootId: id, start: win.sessionStart, end: win.sessionEnd }, PHOTO);
    assert.match((again as { reason: string }).reason, /already on the calendar/);
    const id2 = await shoot(h, { name: 'Second' });
    const overlap = await h.app.gateway.invoke('photography_shoot_schedule', { shootId: id2, start: win.sessionStart, end: win.sessionEnd }, PHOTO);
    assert.equal(overlap.status, 'denied');
    assert.match((overlap as { reason: string }).reason, /overlaps "Shoot: Sunset at the reservoir"/);
    const tooLong = await h.app.gateway.invoke('photography_shoot_schedule', { shootId: id2, start: '2026-10-09T05:00', end: '2026-10-09T20:00' }, PHOTO);
    assert.match((tooLong as { reason: string }).reason, /at most 12 hours/);
    // find_windows now sees that evening as busy
    const after = await read(h, 'photography_find_windows', { shootId: id2, from: '2026-10-06', to: '2026-10-06' });
    assert.equal(after.options.length, 0);
    assert.equal(after.skippedBecause.busy, 1);
    // undo: first the second shoot's creation, then the scheduling itself
    assert.equal(planUndo(h.app)!.kind, 'deleteShoot');
    await undo(h);
    const p = planUndo(h.app)!;
    assert.equal(p.kind, 'unscheduleShoot');
    await undo(h);
    assert.equal(h.backend.events.some((e) => e.title === 'Shoot: Sunset at the reservoir'), false);
    assert.equal(h.app.photography.getShoot(id).status, 'idea');
    assert.equal(h.app.photography.getShoot(id).event_ref, null);
    // schedule again, then unschedule as done; a user's own event is never touched
    const mine = h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Mine', startUtc: '2026-10-20T14:00:00.000Z', endUtc: '2026-10-20T15:00:00.000Z' });
    await syncAll(h.app);
    await doIt(h, 'photography_shoot_schedule', { shootId: id, start: win.sessionStart, end: win.sessionEnd });
    const done = await doIt(h, 'photography_shoot_unschedule', { shootId: id, outcome: 'done' });
    assert.equal(done.shoot.status, 'done');
    assert.equal(h.backend.events.some((e) => e.title === 'Shoot: Sunset at the reservoir'), false);
    assert.ok(h.backend.events.some((e) => e.id === mine.id));
    const nope = await h.app.gateway.invoke('photography_shoot_unschedule', { shootId: id }, PHOTO);
    assert.match((nope as { reason: string }).reason, /not on the calendar/);
  } finally { h.cleanup(); }
});

test('a scheduled shoot whose event was deleted on the phone is flagged, and one whose time passed says so', async () => {
  const { h } = await world();
  try {
    const id = await shoot(h);
    const win = (await read(h, 'photography_find_windows', { shootId: id, from: '2026-10-06', to: '2026-10-06' })).options[0];
    await doIt(h, 'photography_shoot_schedule', { shootId: id, start: win.sessionStart, end: win.sessionEnd });
    const ev = h.backend.events.find((e) => e.title.startsWith('Shoot:'))!;
    h.backend.events.splice(h.backend.events.indexOf(ev), 1);
    await syncAll(h.app);
    let list = (await read(h, 'photography_shoots_list')).shoots;
    assert.equal(list[0].calendarEventMissing, true);
    assert.equal(list[0].pastDue, false);
    (h.clock as unknown as { t: number }).t = Date.parse('2026-10-07T12:00:00Z');
    list = (await read(h, 'photography_shoots_list')).shoots;
    assert.equal(list[0].pastDue, true);
    assert.equal((await read(h, 'photography_shoots_list', { includeFinished: true })).count, 1);
  } finally { h.cleanup(); }
});

// ---------- chat, audit ----------

test('chat: photography requests route to the Photography agent, which has its own tools only and still waits for approval', async () => {
  const { h } = await world();
  try {
    assert.equal(labelIntent('When is golden hour on Saturday?'), 'photography');
    assert.equal(labelIntent('plan a shoot at the reservoir this weekend'), 'photography');
    assert.equal(labelIntent('best time for sunset photos'), 'photography');
    assert.equal(labelIntent('Plan a trip to Lisbon Nov 10 to 17'), 'travel');
    assert.equal(labelIntent('add a dentist appointment tomorrow at 3'), 'schedule');
    assert.equal(labelIntent('how did I sleep'), 'health');
    const seen: { system: string; tools: string[] }[] = [];
    const model = new ScriptedModel([
      (req) => { seen.push({ system: req.system, tools: req.tools.map((t) => t.name) }); return [toolUse('photography_shoot_create', { name: 'Reservoir sunset', light: 'golden_evening' })]; },
      [text('I proposed the shoot. It is waiting for your approval.')],
    ]);
    const { orchestrator } = makeOrchestrator(h.app, model);
    const reply = await orchestrator.handle('Plan a golden hour shoot at the reservoir');
    assert.equal(reply.agent, 'photography');
    assert.equal(reply.result!.pendingConfirmations.length, 1);
    assert.match(seen[0]!.system, /Photography Planner/);
    assert.match(seen[0]!.system, /Home location is set/);
    assert.equal(seen[0]!.system.includes('38.85'), false);
    assert.equal(seen[0]!.tools.includes('calendar_create_event'), false);
    assert.ok(seen[0]!.tools.includes('photography_find_windows'));
    assert.equal(h.app.photography.listShoots().length, 0);
    const r2 = await makeOrchestrator(h.app, new ScriptedModel([[toolUse('travel_trips_list', {})], [text('no')]])).orchestrator.handle('best light for a photo outing', { agent: 'photography' });
    assert.equal(r2.result!.trace[0]!.status, 'not_allowed');
  } finally { h.cleanup(); }
});

test('what happened: shoot changes are listed in the day summary, by whose approval', async () => {
  const { h } = await world();
  try {
    const id = await shoot(h);
    const win = (await read(h, 'photography_find_windows', { shootId: id, from: '2026-10-06', to: '2026-10-06' })).options[0];
    await doIt(h, 'photography_shoot_schedule', { shootId: id, start: win.sessionStart, end: win.sessionEnd });
    const s = h.app.auditReport.summary();
    const text = JSON.stringify(s);
    assert.match(text, /Added shoot/);
    assert.match(text, /shoots put on the calendar/);
    assert.match(text, /Put on the calendar: shoot \\"Sunset at the reservoir\\"/);
  } finally { h.cleanup(); }
});

// ---------- the dashboard and the Claude connection ----------

const HDR = { 'x-hub-csrf': '1', 'content-type': 'application/json' };
async function withDash(fn: (h: Hub, base: string, cookie: string) => Promise<void>): Promise<void> {
  const { h } = await world(false);
  const codes: string[] = [];
  const server = await startServer(h.app, 0, { pairing: { show: (c) => codes.push(c) } });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await fetch(base + '/api/pair/start', { method: 'POST', headers: HDR });
    const f = await fetch(base + '/api/pair/finish', { method: 'POST', headers: HDR, body: JSON.stringify({ code: codes.at(-1), deviceName: 'Test browser' }) });
    h.clock.advanceMs(30_000);
    await fn(h, base, f.headers.get('set-cookie')!.split(';')[0]!);
  } finally { server.close(); h.cleanup(); }
}

test('dashboard: settings are owner-only and validated, the light and windows load, shoots go through the approval step, and the agent list shows it live', async () => {
  await withDash(async (h, base, cookie) => {
    const get = (p: string) => fetch(base + p, { headers: { cookie } });
    const post = (p: string, body: unknown) => fetch(base + p, { method: 'POST', headers: { ...HDR, cookie }, body: JSON.stringify(body) });
    const mcp = createDevice(h.app, 'claude-mcp', false);
    assert.equal((await fetch(base + '/api/photography/settings', { method: 'POST', headers: { authorization: `Bearer ${mcp.token}`, 'content-type': 'application/json' }, body: '{}' })).status, 403, 'the assistant connection cannot change settings');
    assert.equal((await fetch(base + '/api/photography')).status, 401);
    // no home location yet: a plain explanation, not a crash
    const early = await get('/api/photography/light');
    assert.equal(early.status, 400);
    assert.match(((await early.json()) as { error: string }).error, /home location is not set/);
    assert.equal((await post('/api/photography/settings', { home: { name: 'Home', lat: 'abc', lon: '-77' } })).status, 400);
    assert.equal((await post('/api/photography/settings', { home: { name: 'Home', lat: 138, lon: -77 } })).status, 400);
    assert.equal((await post('/api/photography/settings', { travelBufferMin: 9999 })).status, 400);
    const ok = await post('/api/photography/settings', { home: { name: 'Home', lat: '38.85', lon: '-77.30' }, travelBufferMin: 20, weatherEnabled: false });
    assert.equal(ok.status, 200);
    const info = (await (await get('/api/photography')).json()) as { settings: { homeLocation: { lat: number }; travelBufferMin: number; weatherEnabled: boolean }; lights: unknown[]; shoots: unknown[] };
    assert.deepEqual([info.settings.homeLocation.lat, info.settings.travelBufferMin, info.settings.weatherEnabled, info.shoots.length], [38.85, 20, false, 0]);
    assert.ok(info.lights.length >= 8);
    const audit = JSON.stringify(h.app.db.prepare('SELECT * FROM audit_log').all());
    assert.ok(audit.includes('photography_settings'));
    assert.equal(audit.includes('38.85') || audit.includes('77.3'), false, 'the activity log never holds the home coordinates');
    const light = (await (await get('/api/photography/light?days=3&from=2026-10-16')).json()) as { days: { date: string; sunset: string }[] };
    assert.deepEqual(light.days.map((d) => d.date), ['2026-10-16', '2026-10-17', '2026-10-18']);
    // a shoot is added through /api/act, which asks first; the owner's approval is the button press
    const pend = (await (await post('/api/act', { tool: 'photography_shoot_create', args: { name: 'Dusk', light: 'blue_evening', durationMinutes: 60 } })).json()) as { status: string; confirmationId: string };
    assert.equal(pend.status, 'pending_confirmation');
    await post(`/api/confirmations/${pend.confirmationId}/decide`, { decision: 'approve' });
    const shoots = ((await (await get('/api/photography')).json()) as { shoots: { id: string; name: string }[] }).shoots;
    assert.equal(shoots[0]!.name, 'Dusk');
    const w = (await (await get(`/api/photography/windows?shootId=${shoots[0]!.id}`)).json()) as { options: unknown[]; weather: string };
    assert.ok(w.options.length >= 5);
    assert.match(w.weather, /switched off/);
    assert.equal((await get('/api/photography/windows?shootId=nope')).status, 400);
    // one chosen day, and the forecast for it
    const day = (await (await get(`/api/photography/windows?shootId=${shoots[0]!.id}&date=2026-10-09`)).json()) as { options: { date: string }[] };
    assert.deepEqual(day.options.map((o) => o.date), ['2026-10-09']);
    assert.equal((await get(`/api/photography/windows?shootId=${shoots[0]!.id}&date=tomorrow`)).status, 400);
    const wx0 = (await (await get(`/api/photography/weather?shootId=${shoots[0]!.id}&date=2026-10-09&start=17:30&end=18:30`)).json()) as { status: string; lightThatDay: { label: string }[]; message: string };
    assert.equal(wx0.status, 'off');
    assert.equal(wx0.lightThatDay[0]!.label, 'evening blue hour');
    h.app.photography.d.weather = { name: 'Fake', forecast: async () => Array.from({ length: 72 }, (_, i) => ({ timeUtc: new Date(Date.parse('2026-10-08T00:00:00Z') + i * 3600_000).toISOString(), cloudPct: 40, rainChancePct: 10, windKmh: 10, tempC: 15, code: 2 })) };
    await post('/api/photography/settings', { weatherEnabled: true });
    const wx = (await (await get(`/api/photography/weather?shootId=${shoots[0]!.id}&date=2026-10-09&start=17:30&end=18:30`)).json()) as { status: string; day: { conditions: string; highF: number }; session: { tempF: number }; startUtc: string };
    assert.deepEqual([wx.status, wx.day.conditions, wx.day.highF, wx.session.tempF], ['ok', 'partly cloudy', 59, 59]);
    assert.equal(wx.startUtc, '2026-10-09T21:30:00.000Z');
    const book = await post('/api/act', { tool: 'photography_shoot_schedule', args: { shootId: shoots[0]!.id, start: '2026-10-09T17:00', end: '2026-10-09T18:00' } });
    await post(`/api/confirmations/${((await book.json()) as { confirmationId: string }).confirmationId}/decide`, { decision: 'approve' });
    const own = (await (await get(`/api/photography/weather?shootId=${shoots[0]!.id}&scheduled=1`)).json()) as { status: string; date: string; session: { tempF: number } };
    assert.deepEqual([own.status, own.date, own.session.tempF], ['ok', '2026-10-09', 59]);
    for (const q of ['date=2026-10-09&start=17:30', 'date=2026-10-09&start=18:30&end=17:30', 'date=nope', 'date=2026-10-09&start=25:00&end=26:00']) assert.equal((await get(`/api/photography/weather?shootId=${shoots[0]!.id}&${q}`)).status, 400, q);
    assert.equal((await get('/api/photography/weather?shootId=nope&date=2026-10-09')).status, 400, 'a malformed shoot id is refused');
    // with no shoot it is Home, and the day comes back as a picture: spans of real time between local midnights
    const home = (await (await get('/api/photography/weather?date=2026-10-09')).json()) as { status: string; ownPlace: boolean; bands: { dayStartUtc: string; dayEndUtc: string; sunrise: string; sunset: string; goldenEvening: { start: string; end: string }; blueEvening: { start: string; end: string }; daylight: { start: string; end: string } } };
    assert.equal(home.ownPlace, false);
    const b = home.bands;
    assert.equal((Date.parse(b.dayEndUtc) - Date.parse(b.dayStartUtc)) / 3600_000, 24);
    assert.ok(b.sunrise <= b.daylight.start && b.daylight.end <= b.sunset, 'daylight sits between sunrise and sunset');
    assert.ok(b.goldenEvening.end <= b.blueEvening.end && b.goldenEvening.start >= b.dayStartUtc, 'blue hour follows golden hour, inside the day');
    // an unknown tool name through /api/act is still refused, and the agent list shows Agent 5 live
    assert.equal((await post('/api/act', { tool: 'photography_nothing', args: {} })).status, 400);
    const agents = (await (await get('/api/agents')).json()) as { agents: { id: string; status: string; tools: number }[] };
    const a5 = agents.agents.find((a) => a.id === 'photography')!;
    assert.equal(a5.status, 'live');
    assert.equal(a5.tools, photographyTools(h.app.registry.list()).length);
    const detail = (await (await get('/api/agents/photography')).json()) as { tools: { name: string; level: string }[] };
    assert.equal(detail.tools.find((t) => t.name === 'photography_shoot_delete')!.level, 'CONFIRM_ALWAYS');
    assert.equal(AGENTS.find((a) => a.id === 'photography')!.status, 'live');
    // the Schedule agent's own page does not list photography tools
    const sched = (await (await get('/api/agents/schedule')).json()) as { tools: { name: string }[] };
    assert.equal(sched.tools.some((t) => t.name.startsWith('photography_')), false);
    // turning weather on is saved; clearing the home location works
    await post('/api/photography/settings', { weatherEnabled: true, home: null });
    const after = (await (await get('/api/photography')).json()) as { settings: { homeLocation: unknown; weatherEnabled: boolean } };
    assert.deepEqual([after.settings.homeLocation, after.settings.weatherEnabled], [null, true]);
  });
});

test('Claude connection: photography tools and prompt are offered, calls run as the Photography agent and still wait for approval', async () => {
  const { h } = await world();
  try {
    const session = { id: 's1', deviceId: 'd1', tainted: false };
    const call = async (method: string, params: Record<string, unknown> = {}) => (await handleMcp(h.app, session as never, { jsonrpc: '2.0', id: 1, method, params } as never)) as { result: any };
    const names = ((await call('tools/list')).result.tools as { name: string }[]).map((t) => t.name);
    for (const n of Object.keys(PHOTOGRAPHY_SCHEMAS)) assert.ok(names.includes(n), n);
    const prompts = ((await call('prompts/list')).result.prompts as { name: string }[]).map((p) => p.name);
    assert.ok(prompts.includes('photography_planner'));
    const pr = (await call('prompts/get', { name: 'photography_planner' })).result.messages[0].content.text as string;
    assert.match(pr, /Photography Planner/);
    assert.equal(pr.includes('38.85'), false);
    const light = (await call('tools/call', { name: 'photography_light', arguments: { from: '2026-10-16', days: 1 } })).result;
    assert.equal(light.isError, false);
    assert.match(light.content[0].text, /goldenEvening/);
    const create = (await call('tools/call', { name: 'photography_shoot_create', arguments: { name: 'From Claude' } })).result;
    assert.match(create.content[0].text, /pending_confirmation|waiting|approve/i);
    assert.equal(h.app.photography.listShoots().length, 0);
    assert.ok(h.app.db.prepare("SELECT 1 FROM audit_log WHERE agent='photography' AND tool='photography_shoot_create'").get());
  } finally { h.cleanup(); }
});

test('an all-day entry (a birthday, a trip) does not stop a timed shoot that day; a timed event still does', async () => {
  const { h, personal } = await world();
  try {
    const id = await shoot(h, { name: 'Cabo evening', place: 'Cabo', light: 'any', durationMinutes: 120 });
    h.backend.phoneAddEvent({ calendarId: personal.id, title: "Robin's birthday", startUtc: '2026-10-10T04:00:00.000Z', endUtc: '2026-10-11T04:00:00.000Z', allDay: true });
    await syncAll(h.app);
    const ok = await doIt(h, 'photography_shoot_schedule', { shootId: id, start: '2026-10-10T17:30', end: '2026-10-10T19:30' });
    assert.equal(ok.shoot.status, 'scheduled', 'the birthday is not in the way');
    const id2 = await shoot(h, { name: 'Another' });
    h.backend.phoneAddEvent({ calendarId: personal.id, title: 'Dinner', startUtc: '2026-10-11T00:30:00.000Z', endUtc: '2026-10-11T02:30:00.000Z' });
    await syncAll(h.app);
    const bad = await h.app.gateway.invoke('photography_shoot_schedule', { shootId: id2, start: '2026-10-10T21:00', end: '2026-10-10T22:00' }, PHOTO);
    assert.equal(bad.status, 'denied');
    assert.match((bad as { reason: string }).reason, /overlaps "Dinner"/);
    assert.doesNotMatch((bad as { reason: string }).reason, /birthday/);
  } finally { h.cleanup(); }
});
