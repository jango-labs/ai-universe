import crypto from 'node:crypto';
import type { Clock } from '../../core/clock.ts';
import type { ContextService } from '../../core/context/service.ts';
import type { Db } from '../../core/db/index.ts';
import { addDays, formatLocal, formatRange, localDate } from '../../core/time.ts';
import { stash, unstash } from '../../core/undo-stash.ts';
import type { CalendarService } from '../calendar/service.ts';
import { LIGHTS, LIGHT_WORDS, lightWindows, sunDay, type Light, type SunDay } from './sun.ts';
import { conditionWords, judge, summariseDay, type DayWeather, type WeatherHour, type WeatherProvider, type WeatherVerdict } from './weather.ts';

export const SHOOT_STATUSES = ['idea', 'planned', 'scheduled', 'done', 'skipped'] as const;
export type ShootStatus = (typeof SHOOT_STATUSES)[number];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 21;

export interface ShootRow {
  id: string;
  name: string;
  subject: string | null;
  location_name: string | null;
  lat: number | null;
  lon: number | null;
  light: Light;
  duration_min: number;
  travel_min: number | null;
  status: ShootStatus;
  earliest_date: string | null;
  latest_date: string | null;
  gear: string;
  notes: string | null;
  scheduled_start: string | null;
  scheduled_end: string | null;
  event_ref: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface ShootInput {
  name?: string;
  subject?: string | null;
  place?: string | null;
  lat?: number | null;
  lon?: number | null;
  light?: Light;
  durationMinutes?: number;
  travelMinutes?: number | null;
  status?: ShootStatus;
  earliestDate?: string | null;
  latestDate?: string | null;
  gear?: string[];
  notes?: string | null;
}

/** One forecast hour for the little strip under the day's weather. */
export interface HourlyWeather { label: string; tempF: number | null; rainChancePct: number | null; code: number | null; conditions: string; night: boolean }

export interface Place { name: string; lat: number; lon: number; home: boolean }
export interface WindowOption {
  date: string;
  light: string;
  lightLabel: string;
  lightStart: string;
  lightEnd: string;
  sessionStart: string;
  sessionEnd: string;
  when: string;
  weather: (WeatherVerdict & { note?: string }) | { summary: string } | null;
  score: number;
}
export interface WindowSearch {
  place: Place;
  options: WindowOption[];
  considered: number;
  skipped: { busy: number; away: number; past: number };
  weather: string;
  notes: string[];
}

interface Deps {
  db: Db;
  clock: Clock;
  context: ContextService;
  calendar: CalendarService;
  defaultTz: string;
  weather: WeatherProvider | null;
}

function shortText(v: unknown, max: number, what: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > max) throw new Error(`${what} must be text up to ${max} characters.`);
  return v.trim() || null;
}
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Photography: shoots you want to do, when the light is right, and when you are free and the weather agrees. Plans only; nothing is booked or bought. */
export class PhotographyService {
  readonly d: Deps;
  private forecastCache = new Map<string, { at: number; hours: WeatherHour[] }>();
  constructor(deps: Deps) { this.d = deps; }

  private now(): string { return this.d.clock.now().toISOString(); }
  homeTz(): string { return this.d.context.value<string>('profile', 'home_timezone') ?? this.d.defaultTz; }
  today(): string { return localDate(this.now(), this.homeTz()); }
  weatherEnabled(): boolean { return Boolean(this.d.context.value<boolean>('photography', 'weather_enabled')); }
  travelBuffer(): number { return this.d.context.value<number>('photography', 'travel_buffer_min') ?? 30; }
  homeLocation(): Place | null {
    const h = this.d.context.value<{ name?: string; lat: number; lon: number }>('photography', 'home_location');
    return h ? { name: h.name ?? 'Home', lat: h.lat, lon: h.lon, home: true } : null;
  }

  // ---------- shoots ----------
  checkShoot(input: ShootInput, existing?: ShootRow): Required<Omit<ShootInput, 'place' | 'durationMinutes' | 'travelMinutes' | 'earliestDate' | 'latestDate'>> & { place: string | null; durationMinutes: number; travelMinutes: number | null; earliestDate: string | null; latestDate: string | null } {
    const name = input.name !== undefined ? shortText(input.name, 100, 'The name') : existing?.name ?? null;
    if (!name) throw new Error('A shoot needs a name, for example "Sunset at the reservoir".');
    const light = input.light ?? existing?.light ?? 'golden_any';
    if (!LIGHTS.includes(light)) throw new Error(`light must be one of: ${LIGHTS.join(', ')}.`);
    const dur = input.durationMinutes ?? existing?.duration_min ?? 90;
    if (!Number.isInteger(dur) || dur < 15 || dur > 720) throw new Error('durationMinutes must be a whole number from 15 to 720.');
    const travel = input.travelMinutes !== undefined ? input.travelMinutes : existing?.travel_min ?? null;
    if (travel !== null && (!Number.isInteger(travel) || travel < 0 || travel > 480)) throw new Error('travelMinutes must be a whole number from 0 to 480.');
    const status = input.status ?? existing?.status ?? 'idea';
    if (!SHOOT_STATUSES.includes(status)) throw new Error(`status must be one of: ${SHOOT_STATUSES.join(', ')}.`);
    if (existing && input.status !== undefined && input.status !== existing.status && (input.status === 'scheduled' || existing.status === 'scheduled')) {
      throw new Error('Use the schedule and unschedule actions to put a shoot on, or take it off, the calendar.');
    }
    if (!existing && status === 'scheduled') throw new Error('A new shoot cannot start out scheduled; schedule it once you have picked a time.');
    let lat = input.lat !== undefined ? input.lat : existing?.lat ?? null;
    let lon = input.lon !== undefined ? input.lon : existing?.lon ?? null;
    if ((lat === null) !== (lon === null)) throw new Error('Give both a latitude and a longitude, or neither (then the shoot is near home).');
    if (lat !== null && lon !== null) {
      if (!isNum(lat) || !isNum(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) throw new Error('Latitude must be -90 to 90 and longitude -180 to 180.');
      lat = Math.round(lat * 10000) / 10000; lon = Math.round(lon * 10000) / 10000;
    }
    const earliest = input.earliestDate !== undefined ? input.earliestDate : existing?.earliest_date ?? null;
    const latest = input.latestDate !== undefined ? input.latestDate : existing?.latest_date ?? null;
    for (const [d, w] of [[earliest, 'earliestDate'], [latest, 'latestDate']] as const) if (d !== null && (!DATE.test(d) || Number.isNaN(Date.parse(d)))) throw new Error(`${w} must be a date like 2026-11-01.`);
    if (earliest && latest && earliest > latest) throw new Error('The earliest date must not be after the latest date.');
    const gear = input.gear !== undefined ? input.gear : (JSON.parse(existing?.gear ?? '[]') as string[]);
    if (!Array.isArray(gear) || gear.length > 30 || gear.some((g) => typeof g !== 'string' || !g.trim() || g.length > 60)) throw new Error('gear must be a list of up to 30 short items.');
    return {
      name, subject: input.subject !== undefined ? shortText(input.subject, 200, 'The subject') : existing?.subject ?? null,
      place: input.place !== undefined ? shortText(input.place, 120, 'The place') : existing?.location_name ?? null,
      lat, lon, light, durationMinutes: dur, travelMinutes: travel, status, earliestDate: earliest, latestDate: latest, gear: gear.map((g) => g.trim()),
      notes: input.notes !== undefined ? shortText(input.notes, 1000, 'Notes') : existing?.notes ?? null,
    };
  }

  createShoot(input: ShootInput, by: string): ShootRow {
    const c = this.checkShoot(input);
    const id = crypto.randomUUID();
    const now = this.now();
    this.d.db.prepare('INSERT INTO shoots (id, name, subject, location_name, lat, lon, light, duration_min, travel_min, status, earliest_date, latest_date, gear, notes, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, c.name, c.subject, c.place, c.lat, c.lon, c.light, c.durationMinutes, c.travelMinutes, c.status, c.earliestDate, c.latestDate, JSON.stringify(c.gear), c.notes, by, now, now);
    return this.getShoot(id);
  }

  updateShoot(id: string, patch: ShootInput): ShootRow {
    const s = this.getShoot(id);
    const c = this.checkShoot(patch, s);
    this.d.db.prepare('UPDATE shoots SET name=?, subject=?, location_name=?, lat=?, lon=?, light=?, duration_min=?, travel_min=?, status=?, earliest_date=?, latest_date=?, gear=?, notes=?, updated_at=? WHERE id=?')
      .run(c.name, c.subject, c.place, c.lat, c.lon, c.light, c.durationMinutes, c.travelMinutes, c.status, c.earliestDate, c.latestDate, JSON.stringify(c.gear), c.notes, this.now(), id);
    return this.getShoot(id);
  }

  getShoot(id: string): ShootRow {
    const r = this.d.db.prepare('SELECT * FROM shoots WHERE id = ?').get(id) as unknown as ShootRow | undefined;
    if (!r) throw new Error('No such shoot.');
    return r;
  }

  listShoots(opts: { includeFinished?: boolean } = {}): ShootRow[] {
    const where = opts.includeFinished ? '' : "WHERE status NOT IN ('done','skipped')";
    return this.d.db.prepare(`SELECT * FROM shoots ${where} ORDER BY (scheduled_start IS NULL), scheduled_start, created_at`).all() as unknown as ShootRow[];
  }

  /** The row as the owner and the assistant see it. */
  presentShoot(s: ShootRow): Record<string, unknown> {
    const tz = this.homeTz();
    const ev = s.event_ref ? this.d.calendar.eventById(s.event_ref) : null;
    return {
      id: s.id, name: s.name, subject: s.subject, place: s.location_name, ownLocation: s.lat !== null, light: s.light, lightLabel: LIGHT_WORDS[s.light],
      durationMinutes: s.duration_min, travelMinutes: s.travel_min ?? this.travelBuffer(), status: s.status, earliestDate: s.earliest_date, latestDate: s.latest_date,
      gear: JSON.parse(s.gear) as string[], notes: s.notes,
      scheduled: s.scheduled_start && s.scheduled_end ? formatRange(s.scheduled_start, s.scheduled_end, tz) : null, startUtc: s.scheduled_start, endUtc: s.scheduled_end,
      calendarEventMissing: s.status === 'scheduled' && !(ev && !ev.deleted_flag),
      pastDue: s.status === 'scheduled' && s.scheduled_end !== null && s.scheduled_end < this.now(),
    };
  }

  // ---------- light, then free time, then weather ----------
  placeFor(s: Pick<ShootRow, 'lat' | 'lon' | 'location_name'> | null, override?: { lat?: number; lon?: number; place?: string }): Place {
    if (override?.lat !== undefined && override?.lon !== undefined) return { name: override.place ?? 'that place', lat: override.lat, lon: override.lon, home: false };
    if (s && s.lat !== null && s.lon !== null) return { name: s.location_name ?? 'that place', lat: s.lat, lon: s.lon, home: false };
    const h = this.homeLocation();
    if (!h) throw new Error('Your home location is not set. Set it under Photography > Settings (or give the shoot its own latitude and longitude) so the light can be worked out.');
    return h;
  }

  sun(place: Place, from: string, days: number): SunDay[] {
    const out: SunDay[] = [];
    const tz = this.homeTz();
    for (let i = 0; i < Math.min(Math.max(days, 1), MAX_RANGE_DAYS); i++) out.push(sunDay(addDays(from, i), place.lat, place.lon, tz));
    return out;
  }

  private awayRanges(): { from: string; to: string }[] {
    return this.d.context.listFacts({ status: 'active', zone: 'state' }).filter((f) => f.key.startsWith('away:')).map((f) => f.value as { from: string; to: string });
  }

  private async forecast(place: Place): Promise<WeatherHour[]> {
    const key = `${place.lat.toFixed(2)},${place.lon.toFixed(2)}`;
    const hit = this.forecastCache.get(key);
    if (hit && this.d.clock.now().getTime() - hit.at < 30 * 60_000) return hit.hours;
    const hours = await this.d.weather!.forecast(place.lat, place.lon);
    this.forecastCache.set(key, { at: this.d.clock.now().getTime(), hours });
    return hours;
  }

  /**
   * Windows when the light is right for this kind of shoot AND the whole outing (getting there, shooting) fits in free time AND you are
   * not away, best first. With the weather switched on, the forecast breaks ties and ranks the good days above the poor ones.
   */
  async findWindows(q: { light: Light; durationMin: number; travelMin?: number | null; place: Place; ownPlace: boolean; from?: string | null; to?: string | null; count?: number}): Promise<WindowSearch> {
    const tz = this.homeTz();
    const today = this.today();
    const from = q.from && q.from > today ? q.from : today;
    let to = q.to && q.to >= from ? q.to : addDays(from, 9);
    const notes: string[] = [];
    if (to > addDays(from, MAX_RANGE_DAYS - 1)) { to = addDays(from, MAX_RANGE_DAYS - 1); notes.push(`Looked at ${MAX_RANGE_DAYS} days at most.`); }
    const nowMs = this.d.clock.now().getTime();
    const travel = (q.travelMin ?? this.travelBuffer()) * 60_000;
    const dur = q.durationMin * 60_000;
    const fb = await this.d.calendar.freeBusy(new Date(Date.parse(`${from}T00:00:00Z`) - 86400_000).toISOString(), new Date(Date.parse(`${to}T00:00:00Z`) + 3 * 86400_000).toISOString(), { timedOnly: true });
    const busy = fb.busy.map((b) => ({ s: Date.parse(b.start), e: Date.parse(b.end) }));
    if (fb.stale) notes.push('The calendar could not be refreshed just now, so free time is based on the last copy.');
    const away = this.awayRanges();
    let weatherNote = 'Weather is switched off, so only light and your calendar were used.';
    let hours: WeatherHour[] | null = null;
    if (this.weatherEnabled()) {
      if (!this.d.weather) weatherNote = 'Weather is switched on but no forecast source is available.';
      else try { hours = await this.forecast(q.place); weatherNote = `Forecast from ${this.d.weather.name} for about ${q.place.lat.toFixed(2)}, ${q.place.lon.toFixed(2)}.`; } catch (e) { weatherNote = `The forecast could not be fetched (${(e as Error).message}), so only light and your calendar were used.`; }
    }
    const skipped = { busy: 0, away: 0, past: 0 };
    let considered = 0;
    const options: WindowOption[] = [];
    for (let date = from; date <= to; date = addDays(date, 1)) {
      const day = sunDay(date, q.place.lat, q.place.lon, tz);
      const inAway = away.some((a) => a.from <= date && date <= a.to);
      for (const w of lightWindows(day, q.light)) {
        considered++;
        const ls = Date.parse(w.span.start), le = Date.parse(w.span.end);
        const wide = w.kind === 'daylight';
        const rs = wide ? ls : ls - travel;
        const re = wide ? le : Math.max(le, ls + dur);
        if (re <= nowMs) { skipped.past++; continue; }
        if (inAway && !q.ownPlace) { skipped.away++; continue; }
        // narrow light (golden, blue, night): the whole outing around the light must be free; broad light: first free stretch that fits
        let start = Math.max(rs, Math.ceil(nowMs / 300_000) * 300_000), end = re;
        if (wide) {
          const need = travel + dur;
          let found: number | null = null;
          for (let t = Math.max(rs, Math.ceil(nowMs / 900_000) * 900_000); t + need <= re; t += 900_000) if (!busy.some((b) => b.s < t + need && b.e > t)) { found = t; break; }
          if (found === null) { skipped.busy++; continue; }
          start = found; end = found + need;
        } else {
          if (start > rs) { skipped.past++; continue; }
          if (busy.some((b) => b.s < end && b.e > start)) { skipped.busy++; continue; }
        }
        let weather: WindowOption['weather'] = null;
        let score = 50;
        if (hours) {
          const v = judge(hours, w.span.start, w.span.end, w.kind);
          if (v) { weather = v; score = v.score; } else weather = { summary: 'The forecast does not reach this far yet.' };
        }
        options.push({
          date, light: w.kind, lightLabel: LIGHT_WORDS[w.kind], lightStart: formatLocal(w.span.start, tz), lightEnd: new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(w.span.end)),
          sessionStart: new Date(start).toISOString(), sessionEnd: new Date(end).toISOString(), when: formatRange(new Date(start).toISOString(), new Date(end).toISOString(), tz), weather, score,
        });
      }
    }
    const scored = hours !== null && options.some((o) => o.weather && 'score' in o.weather);
    options.sort((a, b) => (scored ? b.score - a.score : 0) || a.sessionStart.localeCompare(b.sessionStart));
    return { place: q.place, options: options.slice(0, Math.min(Math.max(q.count ?? 5, 1), 10)), considered, skipped, weather: weatherNote, notes };
  }

  /**
   * The forecast for one day at one place, and (if a start and end are given) for that stretch of the day. Only when the owner has
   * switched weather on; otherwise it says how to, and nothing is sent anywhere.
   */
  async weatherForDay(place: Place, date: string, opts: { startUtc?: string; endUtc?: string; light?: Light } = {}): Promise<
    { status: 'ok'; place: string; date: string; source: string; day: DayWeather; hourly: HourlyWeather[]; light: { label: string; start: string; end: string; weather: WeatherVerdict | null }[]; session: WeatherVerdict | null; note: string }
    | { status: 'off' | 'unavailable' | 'out_of_range'; place: string; date: string; message: string }
  > {
    const base = { place: place.name, date };
    if (!this.weatherEnabled()) return { status: 'off', ...base, message: 'Weather is switched off. Turn it on under Photography > Settings (it sends only an approximate place, about a kilometre, to a free forecast service), then ask again.' };
    if (!this.d.weather) return { status: 'unavailable', ...base, message: 'No forecast source is available.' };
    let hours: WeatherHour[];
    try { hours = await this.forecast(place); } catch (e) { return { status: 'unavailable', ...base, message: `The forecast could not be fetched (${(e as Error).message}).` }; }
    const tz = this.homeTz();
    const dayHours = hours.filter((h) => localDate(h.timeUtc, tz) === date);
    const sd = sunDay(date, place.lat, place.lon, tz);
    const daylight = sd.sunrise && sd.sunset ? dayHours.filter((h) => h.timeUtc >= new Date(Date.parse(sd.sunrise!) - 3600_000).toISOString() && h.timeUtc <= sd.sunset!) : dayHours;
    const day = summariseDay(daylight.length ? daylight : dayHours);
    if (!day) return { status: 'out_of_range', ...base, message: `The forecast does not reach ${date} yet (it covers about ten days ahead), or that day is already past.` };
    const lights = lightWindows(sd, opts.light ?? 'any').map((w) => ({ label: LIGHT_WORDS[w.kind], start: w.span.start, end: w.span.end, weather: judge(hours, w.span.start, w.span.end, w.kind) }));
    return {
      status: 'ok', ...base, source: this.d.weather.name, day,
      hourly: (opts.light === 'night' ? dayHours : dayHours.filter((h) => !sd.sunrise || !sd.sunset || (h.timeUtc >= new Date(Date.parse(sd.sunrise) - 3600_000).toISOString() && h.timeUtc <= new Date(Date.parse(sd.sunset) + 2 * 3600_000).toISOString()))).map((h) => ({
        label: new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric' }).format(new Date(h.timeUtc)),
        tempF: h.tempC === null ? null : Math.round((h.tempC * 9) / 5 + 32), rainChancePct: h.rainChancePct, code: h.code ?? null, conditions: conditionWords(h.code),
        night: Boolean(sd.sunrise && sd.sunset && (h.timeUtc < sd.sunrise || h.timeUtc > sd.sunset)),
      })),
      light: lights.map((l) => ({ ...l, start: formatLocal(l.start, tz), end: new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(l.end)) })),
      session: opts.startUtc && opts.endUtc ? judge(hours, opts.startUtc, opts.endUtc, opts.light && opts.light !== 'any' && opts.light !== 'golden_any' && opts.light !== 'blue_any' ? (opts.light as Light) : 'daylight') : null,
      note: `Forecast from ${this.d.weather.name} for about ${place.lat.toFixed(2)}, ${place.lon.toFixed(2)}. A forecast can be wrong, especially several days out; check again closer to the day.`,
    };
  }

  // ---------- calendar ----------
  /** Put a shoot on the Hub calendar. Only the Hub calendar; nobody is invited. */
  async schedule(id: string, startUtc: string, endUtc: string): Promise<{ shoot: ShootRow; eventId: string }> {
    const s = this.getShoot(id);
    if (s.status === 'scheduled') throw new Error('That shoot is already on the calendar. Take it off first to pick a new time.');
    if (s.status === 'done' || s.status === 'skipped') throw new Error(`That shoot is ${s.status}. Set it back to planned first.`);
    const ev = await this.d.calendar.createEvent({
      title: `Shoot: ${s.name}`, startUtc, endUtc, timezone: this.homeTz(), allDay: false, location: s.location_name,
      notes: [s.subject, `Light: ${LIGHT_WORDS[s.light]}`, (JSON.parse(s.gear) as string[]).length ? `Gear: ${(JSON.parse(s.gear) as string[]).join(', ')}` : null].filter(Boolean).join('\n'), key: `shoot:${id}:${startUtc}`,
    });
    this.d.db.prepare("UPDATE shoots SET status='scheduled', scheduled_start=?, scheduled_end=?, event_ref=?, updated_at=? WHERE id=?").run(startUtc, endUtc, ev.id, this.now(), id);
    return { shoot: this.getShoot(id), eventId: ev.id };
  }

  /** Take a shoot off the calendar (removes only the event the Hub made) and set it back to planned. */
  async unschedule(id: string, to: 'planned' | 'done' | 'skipped' = 'planned'): Promise<ShootRow> {
    const s = this.getShoot(id);
    const ev = s.event_ref ? this.d.calendar.eventById(s.event_ref) : null;
    if (ev && !ev.deleted_flag && ev.created_by === 'hub') await this.d.calendar.deleteEvent(ev, 'this', `shoot:${id}`);
    this.d.db.prepare("UPDATE shoots SET status=?, scheduled_start=NULL, scheduled_end=NULL, event_ref=NULL, updated_at=? WHERE id=?").run(to, this.now(), id);
    return this.getShoot(id);
  }

  /** Undo of scheduling: back to exactly the row it was before. */
  async restoreAfterSchedule(id: string, prev: { status: ShootStatus; scheduled_start: string | null; scheduled_end: string | null; event_ref: string | null }): Promise<void> {
    const s = this.getShoot(id);
    const ev = s.event_ref ? this.d.calendar.eventById(s.event_ref) : null;
    if (ev && !ev.deleted_flag && ev.created_by === 'hub') await this.d.calendar.deleteEvent(ev, 'this', `shoot:${id}`);
    this.d.db.prepare('UPDATE shoots SET status=?, scheduled_start=?, scheduled_end=?, event_ref=?, updated_at=? WHERE id=?').run(prev.status, prev.scheduled_start, prev.scheduled_end, prev.event_ref, this.now(), id);
  }

  /** Keep an exact copy for undo (the activity log shortens long text, so it cannot hold a shoot's notes). */
  keep(payload: unknown): string { return stash(this.d.db, this.d.clock, payload); }
  kept<T>(id: string): T { return unstash<T>(this.d.db, id); }

  deleteShootRow(id: string): void { this.d.db.prepare('DELETE FROM shoots WHERE id = ?').run(id); }
  restoreShootRow(row: ShootRow): void {
    const cols = Object.keys(row);
    this.d.db.prepare(`INSERT OR REPLACE INTO shoots (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...(Object.values(row) as (string | number | null)[]));
  }
}
