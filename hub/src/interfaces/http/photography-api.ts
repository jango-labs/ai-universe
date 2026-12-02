import type { App } from '../../app.ts';
import { addDays, formatLocal, localDate, localToUtc } from '../../core/time.ts';
import { LIGHTS, LIGHT_WORDS, lightWindows, sunDay, type Light } from '../../services/photography/sun.ts';
import { auditOwner, json, type ApiContext } from './api.ts';

const bad = (c: ApiContext, msg: string, code = 400): boolean => json(c.res, code, { error: msg });
const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.slice(0, max) : '');
const ID = /^[0-9a-f-]{36}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function settings(app: App): Record<string, unknown> {
  const home = app.photography.homeLocation();
  return { homeLocation: home ? { name: home.name, lat: home.lat, lon: home.lon } : null, weatherEnabled: app.photography.weatherEnabled(), travelBufferMin: app.photography.travelBuffer(), weatherSource: app.photography.d.weather?.name ?? null };
}

/** Photography settings, light and free windows for the dashboard. Shoots themselves are added and changed through /api/act so they go through the same approval step as everything else. */
export async function handlePhotographyApi(app: App, c: ApiContext): Promise<boolean> {
  const { url, req, res } = c;
  const p = url.pathname;
  const m = req.method ?? 'GET';
  const ph = app.photography;

  if (m === 'GET' && p === '/api/photography') {
    return json(res, 200, { today: ph.today(), timezone: ph.homeTz(), settings: settings(app), lights: LIGHTS.map((l) => ({ id: l, label: LIGHT_WORDS[l] })), shoots: ph.listShoots({ includeFinished: true }).map((s) => ph.presentShoot(s)) });
  }

  if (m === 'GET' && p === '/api/photography/light') {
    try {
      const shoot = url.searchParams.get('shootId');
      const place = ph.placeFor(shoot && ID.test(shoot) ? ph.getShoot(shoot) : null);
      const from = url.searchParams.get('from');
      const days = Math.min(Math.max(Number(url.searchParams.get('days') ?? 7) || 7, 1), 14);
      const tz = ph.homeTz();
      const t = (iso: string | null): string | null => (iso ? new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(iso)) : null);
      const r = (s: { start: string; end: string } | null): string | null => (s ? `${t(s.start)} – ${t(s.end)}` : null);
      return json(res, 200, { place: place.name, timezone: tz, days: ph.sun(place, from && DATE.test(from) ? from : ph.today(), days).map((d) => ({ date: d.date, sunrise: t(d.sunrise), sunset: t(d.sunset), goldenMorning: r(d.goldenMorning), goldenEvening: r(d.goldenEvening), blueMorning: r(d.blueMorning), blueEvening: r(d.blueEvening), darkSky: r(d.night), note: d.note })) });
    } catch (e) { return bad(c, (e as Error).message); }
  }

  if (m === 'GET' && p === '/api/photography/windows') {
    const id = url.searchParams.get('shootId') ?? '';
    if (!ID.test(id)) return bad(c, 'Choose a shoot.');
    try {
      const s = ph.getShoot(id);
      const day = url.searchParams.get('date');
      if (day !== null && !DATE.test(day)) return bad(c, 'The day must look like 2026-10-18.');
      const r = await ph.findWindows({ light: s.light as Light, durationMin: s.duration_min, travelMin: s.travel_min, place: ph.placeFor(s), ownPlace: s.lat !== null, from: day ?? s.earliest_date, to: day ?? s.latest_date, count: day ? 8 : 6 });
      return json(res, 200, { place: r.place.name, options: r.options, skippedBecause: r.skipped, weather: r.weather, notes: r.notes });
    } catch (e) { return bad(c, (e as Error).message); }
  }

  // The forecast and the light for one day, and optionally one stretch of it ("my own time"). With no shoot it is for home, and for today.
  if (m === 'GET' && p === '/api/photography/weather') {
    const id = url.searchParams.get('shootId') ?? '';
    let date = url.searchParams.get('date') ?? '';
    const start = url.searchParams.get('start'), end = url.searchParams.get('end');
    if (id && !ID.test(id)) return bad(c, 'Choose a shoot.');
    try {
      const s = id ? ph.getShoot(id) : null;
      const tz = ph.homeTz();
      // "scheduled=1": the shoot's own day and time, for one already on the calendar
      const own = s && url.searchParams.get('scheduled') === '1' && s.status === 'scheduled' && s.scheduled_start && s.scheduled_end ? { startUtc: s.scheduled_start, endUtc: s.scheduled_end } : null;
      if (own) date = localDate(own.startUtc, tz);
      else if (!date && !s) date = ph.today();
      if (!DATE.test(date) || Number.isNaN(Date.parse(date))) return bad(c, 'Choose a day.');
      const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
      let startUtc: string | undefined, endUtc: string | undefined;
      if (own) { startUtc = own.startUtc; endUtc = own.endUtc; }
      else if (start || end) {
        if (!start || !end || !clock.test(start) || !clock.test(end)) return bad(c, 'Give a start and an end time.');
        startUtc = localToUtc(`${date}T${start}`, tz); endUtc = localToUtc(`${date}T${end}`, tz);
        if (endUtc <= startUtc) return bad(c, 'The end must be after the start.');
      }
      const place = ph.placeFor(s);
      const light = (s?.light ?? 'any') as Light;
      const r = await ph.weatherForDay(place, date, { light, startUtc, endUtc });
      const sd = sunDay(date, place.lat, place.lon, tz);
      const lights = lightWindows(sd, light).map((w) => ({ label: LIGHT_WORDS[w.kind], start: formatLocal(w.span.start, tz), end: new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(w.span.end)) }));
      // the day as a picture: where the sun is, as spans of real time between local midnights
      const span = (x: { start: string; end: string } | null): { start: string; end: string } | null => (x ? { start: x.start, end: x.end } : null);
      const bands = { sunrise: sd.sunrise, sunset: sd.sunset, dayStartUtc: localToUtc(`${date}T00:00`, tz), dayEndUtc: localToUtc(`${addDays(date, 1)}T00:00`, tz), timezone: tz, night: span(sd.night), blueMorning: span(sd.blueMorning), goldenMorning: span(sd.goldenMorning), daylight: span(sd.daylight), goldenEvening: span(sd.goldenEvening), blueEvening: span(sd.blueEvening) };
      return json(res, 200, { ...r, ownPlace: Boolean(s && s.lat !== null), lightThatDay: lights, bands, startUtc: startUtc ?? null, endUtc: endUtc ?? null });
    } catch (e) { return bad(c, (e as Error).message); }
  }

  if (m === 'POST' && p === '/api/photography/settings') {
    const b = c.body;
    try {
      if ('home' in b) {
        const cur = app.context.activeFact('photography', 'home_location');
        const h = b.home as { name?: unknown; lat?: unknown; lon?: unknown } | null;
        if (h === null || (h.lat === '' && h.lon === '')) { if (cur) app.context.forget(cur.id); }
        else {
          const lat = Number(h?.lat), lon = Number(h?.lon);
          if (h?.lat === '' || h?.lon === '' || !Number.isFinite(lat) || !Number.isFinite(lon)) return bad(c, 'Give both a latitude and a longitude as numbers, for example 38.85 and -77.30 (west is negative).');
          app.context.setActive({ namespace: 'photography', key: 'home_location', value: { name: str(h?.name, 80).trim() || 'Home', lat: Math.round(lat * 10000) / 10000, lon: Math.round(lon * 10000) / 10000 }, decidedBy: 'owner' });
        }
      }
      if ('weatherEnabled' in b) app.context.setActive({ namespace: 'photography', key: 'weather_enabled', value: Boolean(b.weatherEnabled), decidedBy: 'owner' });
      if ('travelBufferMin' in b) app.context.setActive({ namespace: 'photography', key: 'travel_buffer_min', value: Number(b.travelBufferMin), decidedBy: 'owner' });
    } catch (e) { return bad(c, (e as Error).message.replace(/^photography\.([a-z_]+):/, (_m, k: string) => `${({ home_location: 'Home location', travel_buffer_min: 'Minutes to get there', weather_enabled: 'Weather' } as Record<string, string>)[k] ?? k}:`)); }
    auditOwner(app, c, 'photography_settings', 'saved photography settings');
    return json(res, 200, { ok: true, settings: settings(app) });
  }
  return false;
}
