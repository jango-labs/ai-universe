import { addDays, localDate } from '../../core/time.ts';

/**
 * Where the sun is, worked out on this Mac (NOAA's solar position formulas, good to about two minutes). No network and no
 * account: only a latitude, a longitude and a date.
 */
const RAD = Math.PI / 180;
const DAY_MS = 86400_000;

interface SunParams { eqTimeMin: number; declRad: number }

function sunParams(ms: number): SunParams {
  const jd = ms / DAY_MS + 2440587.5;
  const t = (jd - 2451545) / 36525;
  const l0 = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360;
  const m = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const c = Math.sin(m * RAD) * (1.914602 - t * (0.004817 + 0.000014 * t)) + Math.sin(2 * m * RAD) * (0.019993 - 0.000101 * t) + Math.sin(3 * m * RAD) * 0.000289;
  const omega = 125.04 - 1934.136 * t;
  const lambda = l0 + c - 0.00569 - 0.00478 * Math.sin(omega * RAD);
  const eps = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60 + 0.00256 * Math.cos(omega * RAD);
  const decl = Math.asin(Math.sin(eps * RAD) * Math.sin(lambda * RAD));
  const y = Math.tan((eps * RAD) / 2) ** 2;
  const eq = 4 * (y * Math.sin(2 * l0 * RAD) - 2 * e * Math.sin(m * RAD) + 4 * e * y * Math.sin(m * RAD) * Math.cos(2 * l0 * RAD) - 0.5 * y * y * Math.sin(4 * l0 * RAD) - 1.25 * e * e * Math.sin(2 * m * RAD)) / RAD;
  return { eqTimeMin: eq, declRad: decl };
}

/** The UTC instant of local solar noon on the civil date `date` (YYYY-MM-DD) at this place. */
function solarNoonMs(date: string, lon: number, tz: string): number {
  const base = Date.parse(`${date}T00:00:00Z`);
  const at = (b: number): number => {
    let noon = b + (720 - 4 * lon) * 60_000;
    noon = b + (720 - 4 * lon - sunParams(noon).eqTimeMin) * 60_000;
    return noon;
  };
  let noon = at(base);
  if (localDate(new Date(noon).toISOString(), tz) !== date) noon = at(base + (localDate(new Date(noon).toISOString(), tz) < date ? DAY_MS : -DAY_MS));
  return noon;
}

/** When the sun is at `elevationDeg` on that day: [rising, setting] as UTC ms, or null when it never gets that high/low there that day. */
function crossings(date: string, lat: number, lon: number, tz: string, elevationDeg: number): [number, number] | null {
  const noon = solarNoonMs(date, lon, tz);
  const { declRad } = sunParams(noon);
  const cosH = (Math.sin(elevationDeg * RAD) - Math.sin(lat * RAD) * Math.sin(declRad)) / (Math.cos(lat * RAD) * Math.cos(declRad));
  if (cosH < -1 || cosH > 1) return null;
  const h = Math.acos(cosH) / RAD;
  return [noon - 4 * h * 60_000, noon + 4 * h * 60_000];
}

export interface Span { start: string; end: string }
export interface SunDay {
  date: string;
  sunrise: string | null;
  sunset: string | null;
  solarNoon: string;
  /** The sun between 4° below and 6° above the horizon: the warm, low light. */
  goldenMorning: Span | null;
  goldenEvening: Span | null;
  /** The sun between 8° and 4° below the horizon: the deep blue twilight. */
  blueMorning: Span | null;
  blueEvening: Span | null;
  /** The sun more than 6° up, hard light. */
  daylight: Span | null;
  /** Fully dark sky (sun more than 18° down). Null in places and seasons that never get that dark. */
  night: Span | null;
  note: string | null;
}

const iso = (ms: number): string => new Date(ms).toISOString();
const span = (a: number, b: number): Span | null => (b > a ? { start: iso(a), end: iso(b) } : null);

export function sunDay(date: string, lat: number, lon: number, tz: string): SunDay {
  const c = (el: number): [number, number] | null => crossings(date, lat, lon, tz, el);
  const rise = c(-0.833), gUp = c(6), gDown = c(-4), bDown = c(-8), astro = c(-18), nextAstro = crossings(addDays(date, 1), lat, lon, tz, -18);
  const noon = solarNoonMs(date, lon, tz);
  let note: string | null = null;
  if (!rise) note = c(-0.833) === null && sunParams(noon).declRad * lat > 0 ? 'The sun does not set today at this latitude.' : 'The sun does not rise today at this latitude.';
  return {
    date,
    sunrise: rise ? iso(rise[0]) : null,
    sunset: rise ? iso(rise[1]) : null,
    solarNoon: iso(noon),
    goldenMorning: gDown && gUp ? span(gDown[0], gUp[0]) : null,
    goldenEvening: gDown && gUp ? span(gUp[1], gDown[1]) : null,
    blueMorning: bDown && gDown ? span(bDown[0], gDown[0]) : null,
    blueEvening: bDown && gDown ? span(gDown[1], bDown[1]) : null,
    daylight: gUp ? span(gUp[0], gUp[1]) : null,
    night: astro && nextAstro ? span(astro[1], nextAstro[0]) : null,
    note,
  };
}

export type Light = 'golden_morning' | 'golden_evening' | 'golden_any' | 'blue_morning' | 'blue_evening' | 'blue_any' | 'night' | 'daylight' | 'any';
export const LIGHTS: readonly Light[] = ['golden_morning', 'golden_evening', 'golden_any', 'blue_morning', 'blue_evening', 'blue_any', 'night', 'daylight', 'any'];

export const LIGHT_WORDS: Record<Light, string> = {
  golden_morning: 'morning golden hour', golden_evening: 'evening golden hour', golden_any: 'golden hour (morning or evening)',
  blue_morning: 'morning blue hour', blue_evening: 'evening blue hour', blue_any: 'blue hour (morning or evening)',
  night: 'dark night sky', daylight: 'daylight', any: 'any usable light',
};

/** The stretches of the given light on that day (one or two). */
export function lightWindows(d: SunDay, light: Light): { kind: Exclude<Light, 'golden_any' | 'blue_any' | 'any'>; span: Span }[] {
  const pick = (kind: Exclude<Light, 'golden_any' | 'blue_any' | 'any'>, s: Span | null) => (s ? [{ kind, span: s }] : []);
  switch (light) {
    case 'golden_morning': return pick('golden_morning', d.goldenMorning);
    case 'golden_evening': return pick('golden_evening', d.goldenEvening);
    case 'golden_any': return [...pick('golden_morning', d.goldenMorning), ...pick('golden_evening', d.goldenEvening)];
    case 'blue_morning': return pick('blue_morning', d.blueMorning);
    case 'blue_evening': return pick('blue_evening', d.blueEvening);
    case 'blue_any': return [...pick('blue_morning', d.blueMorning), ...pick('blue_evening', d.blueEvening)];
    case 'night': return pick('night', d.night);
    case 'daylight': return pick('daylight', d.daylight);
    case 'any': return [...pick('golden_morning', d.goldenMorning), ...pick('daylight', d.daylight), ...pick('golden_evening', d.goldenEvening)];
  }
}
