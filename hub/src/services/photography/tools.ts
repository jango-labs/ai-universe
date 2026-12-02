import type { ToolEnv, ToolRegistry } from '../../core/permissions/registry.ts';
import { formatLocal, formatRange, localDate, parseWhen } from '../../core/time.ts';
import { spansDays, type CalendarService } from '../calendar/service.ts';
import { PhotographyService, type ShootInput, type ShootRow } from './service.ts';
import { LIGHT_WORDS, type Light } from './sun.ts';

const ph = (e: ToolEnv): PhotographyService => e.photography as PhotographyService;
const cal = (e: ToolEnv): CalendarService => e.calendar as CalendarService;
const SHOOT_FIELDS = ['name', 'subject', 'place', 'lat', 'lon', 'light', 'durationMinutes', 'travelMinutes', 'status', 'earliestDate', 'latestDate', 'gear', 'notes'];

function unknownFields(a: object, allowed: string[], extra: string[] = []): string | null {
  for (const k of Object.keys(a)) if (!allowed.includes(k) && !extra.includes(k)) return `Unknown field "${k}".`;
  return null;
}
const attempt = (f: () => unknown): string | null => { try { f(); return null; } catch (x) { return (x as Error).message; } };

const clock = (iso: string, tz: string): string => new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

export function registerPhotographyTools(registry: ToolRegistry): void {
  // ---------- reading ----------
  registry.register<{ includeFinished?: boolean }>({
    name: 'photography_shoots_list',
    description: 'Your planned shoots (ideas, planned, on the calendar). Pass includeFinished to also see done and skipped ones.',
    permClass: 'READ',
    handler: (a, _c, e) => {
      const shoots = ph(e).listShoots({ includeFinished: Boolean(a.includeFinished) }).map((s) => ph(e).presentShoot(s));
      return { result: { shoots, count: shoots.length, today: ph(e).today(), homeLocationSet: ph(e).homeLocation() !== null }, accessed: [{ source: 'shoots', count: shoots.length }] };
    },
  });

  registry.register<{ from?: string; days?: number; shootId?: string; lat?: number; lon?: number; place?: string }>({
    name: 'photography_light',
    description: 'When the light happens each day (sunrise, sunset, golden hour, blue hour, dark sky), worked out on this Mac for your home location, a shoot, or a latitude and longitude. Times are in your home time zone. Says nothing about weather.',
    permClass: 'READ',
    validate: (a, e) => unknownFields(a, ['from', 'days', 'shootId', 'lat', 'lon', 'place']) ?? attempt(() => ph(e).placeFor(a.shootId ? ph(e).getShoot(a.shootId) : null, a)),
    handler: (a, _c, e) => {
      const svc = ph(e);
      const place = svc.placeFor(a.shootId ? svc.getShoot(a.shootId) : null, a);
      const tz = svc.homeTz();
      const from = a.from && /^\d{4}-\d{2}-\d{2}$/.test(a.from) ? a.from : svc.today();
      const days = svc.sun(place, from, Math.min(Math.max(Number(a.days ?? 3) || 3, 1), 14)).map((d) => {
        const t = (iso: string | null): string | null => (iso ? clock(iso, tz) : null);
        const r = (s: { start: string; end: string } | null): string | null => (s ? `${clock(s.start, tz)} – ${clock(s.end, tz)}` : null);
        return { date: d.date, sunrise: t(d.sunrise), sunset: t(d.sunset), goldenMorning: r(d.goldenMorning), goldenEvening: r(d.goldenEvening), blueMorning: r(d.blueMorning), blueEvening: r(d.blueEvening), darkSky: r(d.night), note: d.note };
      });
      return { result: { place: place.name, timezone: tz, days, note: 'Calculated from the position of the sun; accurate to a couple of minutes. Terrain and buildings are not considered.' }, accessed: [{ source: 'sun', count: days.length }] };
    },
  });

  interface FindArgs { date?: string; shootId?: string; light?: Light; durationMinutes?: number; travelMinutes?: number; lat?: number; lon?: number; place?: string; from?: string; to?: string; count?: number }
  registry.register<FindArgs>({
    name: 'photography_find_windows',
    description: 'The best times for a shoot: when the light is right, the whole outing (getting there plus shooting) fits in free time on your calendar, you are not away, and, if you have switched weather on, the forecast is good. Pass a shootId, or a light kind and a duration. Best first. Moves and books nothing.',
    permClass: 'READ',
    validate: (a, e) => {
      const bad = unknownFields(a, ['date', 'shootId', 'light', 'durationMinutes', 'travelMinutes', 'lat', 'lon', 'place', 'from', 'to', 'count']);
      if (bad) return bad;
      if (!a.shootId && (!a.light || !a.durationMinutes)) return 'Give a shootId, or both a light kind and durationMinutes.';
      for (const d of [a.date, a.from, a.to]) if (d !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return 'Dates must look like 2026-11-01.';
      return attempt(() => ph(e).placeFor(a.shootId ? ph(e).getShoot(a.shootId) : null, a));
    },
    handler: async (a, _c, e) => {
      const svc = ph(e);
      const s: ShootRow | null = a.shootId ? svc.getShoot(a.shootId) : null;
      const light = (a.light ?? s?.light) as Light;
      const dur = Number(a.durationMinutes ?? s?.duration_min);
      const own = Boolean(s && s.lat !== null) || (a.lat !== undefined && a.lon !== undefined);
      const r = await svc.findWindows({ light, durationMin: dur, travelMin: a.travelMinutes ?? s?.travel_min ?? null, place: svc.placeFor(s, a), ownPlace: own, from: a.date ?? a.from ?? s?.earliest_date ?? null, to: a.date ?? a.to ?? s?.latest_date ?? null, count: a.count });
      const out = { shoot: s?.name ?? null, light: LIGHT_WORDS[light], durationMinutes: dur, place: r.place.name, options: r.options, considered: r.considered, skippedBecause: r.skipped, weather: r.weather, notes: r.notes,
        next: r.options.length ? 'To put one on the calendar, use photography_shoot_schedule with that option\'s sessionStart and sessionEnd.' : 'Nothing fits in this range. Try more days or a different kind of light.' };
      return { result: out, accessed: [{ source: 'sun', count: r.considered }, { source: 'calendar', count: 1 }] };
    },
  });

  interface WeatherArgs { date?: string; shootId?: string; lat?: number; lon?: number; place?: string; start?: string; end?: string; timezone?: string }
  registry.register<WeatherArgs>({
    name: 'photography_weather',
    description: 'The weather forecast for one day at a shoot\'s place (or home, or a latitude and longitude): conditions, temperatures, chance of rain, cloud and wind, and for the light that day (golden hour, blue hour). Give start and end to see just that stretch. Only works when the owner has switched weather on; otherwise it says how. A forecast reaches about ten days ahead and can be wrong.',
    permClass: 'READ',
    validate: (a, e) => {
      const bad = unknownFields(a, ['date', 'shootId', 'lat', 'lon', 'place', 'start', 'end', 'timezone']);
      if (bad) return bad;
      if (!a.date) {
        const sc = a.shootId ? attempt(() => { if (ph(e).getShoot(a.shootId!).status !== 'scheduled') throw new Error('x'); }) : 'x';
        if (sc) return 'date is required, like 2026-10-18 (it can be left out only for a shoot that is on the calendar).';
      } else if (!/^\d{4}-\d{2}-\d{2}$/.test(a.date) || Number.isNaN(Date.parse(a.date))) return 'date must look like 2026-10-18.';
      if ((a.start && !a.end) || (a.end && !a.start)) return 'Give both start and end, or neither.';
      return attempt(() => { ph(e).placeFor(a.shootId ? ph(e).getShoot(a.shootId) : null, a); if (a.start) { const tz = a.timezone ?? ph(e).homeTz(); if (!(parseWhen(a.end!, tz) > parseWhen(a.start, tz))) throw new Error('The end must be after the start.'); } });
    },
    handler: async (a, _c, e) => {
      const svc = ph(e);
      const s = a.shootId ? svc.getShoot(a.shootId) : null;
      const tz = a.timezone ?? svc.homeTz();
      // a shoot already on the calendar: its own day and time
      const own = !a.date && s?.status === 'scheduled' && s.scheduled_start && s.scheduled_end ? { date: localDate(s.scheduled_start, svc.homeTz()), startUtc: s.scheduled_start, endUtc: s.scheduled_end } : null;
      const r = await svc.weatherForDay(svc.placeFor(s, a), own?.date ?? a.date!, { light: s?.light, startUtc: own?.startUtc ?? (a.start ? parseWhen(a.start, tz) : undefined), endUtc: own?.endUtc ?? (a.end ? parseWhen(a.end, tz) : undefined) });
      return { result: r, accessed: [{ source: 'weather', count: r.status === 'ok' ? 1 : 0 }] };
    },
  });

  // ---------- shoots ----------
  registry.register<ShootInput>({
    name: 'photography_shoot_create',
    description: 'Add a shoot you want to do: a name, what to photograph, the kind of light (golden/blue hour morning or evening, night, daylight), how long, and optionally a place (latitude and longitude) if it is not near home. Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => unknownFields(a, SHOOT_FIELDS) ?? attempt(() => ph(e).checkShoot(a)),
    describe: (a, e) => {
      const c = ph(e).checkShoot(a);
      return { human: `Add the shoot "${c.name}": ${LIGHT_WORDS[c.light]}, about ${c.durationMinutes} minutes${c.place ? ` at ${c.place}` : ''}, status ${c.status}. Nothing goes on your calendar yet and no one is contacted.`, affectedParties: [], undoable: true };
    },
    auditView: (a) => ({ name: a.name, light: a.light, status: a.status }),
    handler: (a, ctx, e) => {
      const s = ph(e).createShoot(a, ctx.agent === 'photography' ? 'assistant' : 'owner');
      return { result: { shoot: ph(e).presentShoot(s), next: 'Find a time with photography_find_windows.' }, target: [s.id], undoInfo: { deleteShoot: s.id } };
    },
  });

  registry.register<ShootInput & { shootId: string }>({
    name: 'photography_shoot_update',
    description: 'Change a shoot: name, subject, place, light, length, dates to look within, gear list, notes, or status (idea, planned, done, skipped). To put it on, or take it off, the calendar use the schedule and unschedule actions. Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => {
      if (!a.shootId) return 'shootId is required.';
      const bad = unknownFields(a, SHOOT_FIELDS, ['shootId']);
      if (bad) return bad;
      if (Object.keys(a).length === 1) return 'Nothing to change.';
      return attempt(() => ph(e).checkShoot(a, ph(e).getShoot(a.shootId)));
    },
    describe: (a, e) => {
      const s = ph(e).getShoot(a.shootId);
      const { shootId: _i, ...rest } = a;
      return { human: `Change the shoot "${s.name}": ${Object.keys(rest).join(', ')}. Nothing on your calendar changes.`, affectedParties: [], undoable: true };
    },
    auditView: (a) => ({ shootId: a.shootId, fields: Object.keys(a).filter((k) => k !== 'shootId') }),
    handler: (a, _c, e) => {
      const before = ph(e).getShoot(a.shootId);
      const { shootId, ...patch } = a;
      const s = ph(e).updateShoot(shootId, patch);
      return { result: { shoot: ph(e).presentShoot(s) }, target: [s.id], undoInfo: { restoreShoot: { stash: ph(e).keep(before) } } };
    },
  });

  registry.register<{ shootId: string }>({
    name: 'photography_shoot_delete',
    description: 'Remove a shoot you no longer want (it must not be on the calendar). Always asks first.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, e) => (!a.shootId ? 'shootId is required.' : attempt(() => { if (ph(e).getShoot(a.shootId).status === 'scheduled') throw new Error('Take that shoot off the calendar first.'); })),
    describe: (a, e) => ({ human: `Delete the shoot "${ph(e).getShoot(a.shootId).name}" from your shoot list. Your calendar is not touched.`, affectedParties: [], undoable: true }),
    handler: (a, _c, e) => {
      const before = ph(e).getShoot(a.shootId);
      ph(e).deleteShootRow(a.shootId);
      return { result: { deleted: before.name }, target: [a.shootId], undoInfo: { restoreShoot: { stash: ph(e).keep(before) } } };
    },
  });

  // ---------- calendar ----------
  interface ScheduleArgs { shootId: string; start: string; end: string; timezone?: string }
  const span = (a: ScheduleArgs, e: ToolEnv): { s: string; e: string } => {
    const tz = a.timezone ?? ph(e).homeTz();
    return { s: parseWhen(a.start, tz), e: parseWhen(a.end, tz) };
  };
  registry.register<ScheduleArgs>({
    name: 'photography_shoot_schedule',
    description: 'Put a shoot on your Hub calendar at a chosen time (usually one of the options from photography_find_windows). Refuses if it overlaps a timed event already on your calendar (all-day and multi-day entries such as a birthday or a trip do not count). Needs your approval. No one is invited.',
    permClass: 'CONFIRM',
    validate: (a, e) => {
      const bad = unknownFields(a, ['shootId', 'start', 'end', 'timezone']);
      if (bad) return bad;
      if (!a.shootId || !a.start || !a.end) return 'shootId, start and end are required.';
      try {
        const s = ph(e).getShoot(a.shootId);
        if (s.status === 'scheduled') return 'That shoot is already on the calendar. Take it off first to pick a new time.';
        if (s.status === 'done' || s.status === 'skipped') return `That shoot is ${s.status}. Set it back to planned first.`;
        const t = span(a, e);
        if (!(t.e > t.s)) return 'The end must be after the start.';
        if (t.e <= e.clock.now().toISOString()) return 'That time is already past.';
        if ((Date.parse(t.e) - Date.parse(t.s)) / 60_000 > 720) return 'A shoot can be at most 12 hours.';
        const clash = cal(e).conflictsFor(t.s, t.e).filter((c) => !spansDays(c)); // an all-day or multi-day entry (a birthday, a trip) does not occupy these hours
        if (clash.length) return `That overlaps ${clash.slice(0, 3).map((c) => `"${c.title_display}" (${formatRange(c.start_utc, c.end_utc, ph(e).homeTz())})`).join(', ')}. Pick a free time (photography_find_windows).`;
        return null;
      } catch (x) { return (x as Error).message; }
    },
    describe: (a, e) => {
      const s = ph(e).getShoot(a.shootId);
      const t = span(a, e);
      return { human: `Put "Shoot: ${s.name}" on your Hub calendar, ${formatRange(t.s, t.e, ph(e).homeTz())}${s.location_name ? ` at ${s.location_name}` : ''}. No one is invited or notified.`, affectedParties: [], undoable: true };
    },
    fingerprint: (a, e) => { const s = ph(e).getShoot(a.shootId); return `${s.updated_at}:${cal(e).conflictsFor(...(Object.values(span(a, e)) as [string, string])).filter((c) => !spansDays(c)).length}`; },
    handler: async (a, _c, e) => {
      const before = ph(e).getShoot(a.shootId);
      const t = span(a, e);
      const r = await ph(e).schedule(a.shootId, t.s, t.e);
      return { result: { shoot: ph(e).presentShoot(r.shoot), note: 'It is on your Hub calendar and will show on your phone.' }, target: [a.shootId], undoInfo: { unscheduleShoot: { shootId: a.shootId, prev: { status: before.status, scheduled_start: before.scheduled_start, scheduled_end: before.scheduled_end, event_ref: before.event_ref } } } };
    },
  });

  registry.register<{ shootId: string; outcome?: 'planned' | 'done' | 'skipped' }>({
    name: 'photography_shoot_unschedule',
    description: 'Take a shoot off your Hub calendar (removes only the event the Hub made) and set it back to planned, or mark it done or skipped. Needs your approval.',
    permClass: 'CONFIRM',
    validate: (a, e) => {
      if (!a.shootId) return 'shootId is required.';
      if (a.outcome !== undefined && !['planned', 'done', 'skipped'].includes(a.outcome)) return 'outcome must be planned, done or skipped.';
      return attempt(() => { if (ph(e).getShoot(a.shootId).status !== 'scheduled') throw new Error('That shoot is not on the calendar.'); });
    },
    describe: (a, e) => {
      const s = ph(e).getShoot(a.shootId);
      return { human: `Remove "Shoot: ${s.name}" from your Hub calendar${s.scheduled_start ? ` (${formatLocal(s.scheduled_start, ph(e).homeTz())})` : ''} and mark the shoot ${a.outcome ?? 'planned'}. Nothing else changes.`, affectedParties: [], undoable: false };
    },
    handler: async (a, _c, e) => {
      const s = await ph(e).unschedule(a.shootId, a.outcome ?? 'planned');
      return { result: { shoot: ph(e).presentShoot(s) }, target: [s.id] };
    },
  });
}
