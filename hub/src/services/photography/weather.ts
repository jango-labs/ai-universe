import type { Light } from './sun.ts';

/** One forecast hour. Times are UTC. */
export interface WeatherHour {
  timeUtc: string;
  cloudPct: number | null;
  rainChancePct: number | null;
  windKmh: number | null;
  tempC: number | null;
  /** WMO weather code (0 clear ... 99 thunderstorm), when the source gives one. */
  code?: number | null;
}

/**
 * A weather source. Optional and OFF until the owner switches it on (Photography > Settings): turning it on sends only an approximate
 * place (rounded to about a kilometre) to the forecast service, never your name, calendar or photos.
 */
export interface WeatherProvider {
  readonly name: string;
  forecast(lat: number, lon: number): Promise<WeatherHour[]>;
}

/** Open-Meteo: a free forecast service that needs no account or key. */
export class OpenMeteoWeather implements WeatherProvider {
  readonly name = 'Open-Meteo';
  async forecast(lat: number, lon: number): Promise<WeatherHour[]> {
    const q = new URLSearchParams({
      latitude: lat.toFixed(2), longitude: lon.toFixed(2), timezone: 'UTC', forecast_days: '10',
      hourly: 'cloud_cover,precipitation_probability,wind_speed_10m,temperature_2m,weather_code',
    });
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?${q}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`The forecast service answered ${r.status}.`);
    const j = (await r.json()) as { hourly?: { time: string[]; cloud_cover?: (number | null)[]; precipitation_probability?: (number | null)[]; wind_speed_10m?: (number | null)[]; temperature_2m?: (number | null)[]; weather_code?: (number | null)[] } };
    const h = j.hourly;
    if (!h?.time) throw new Error('The forecast service sent nothing usable.');
    return h.time.map((t, i) => ({
      timeUtc: new Date(`${t}:00Z`).toISOString(),
      cloudPct: h.cloud_cover?.[i] ?? null, rainChancePct: h.precipitation_probability?.[i] ?? null, windKmh: h.wind_speed_10m?.[i] ?? null, tempC: h.temperature_2m?.[i] ?? null, code: h.weather_code?.[i] ?? null,
    }));
  }
}

export interface WeatherVerdict {
  /** 0 (poor) to 100 (ideal) for this kind of light. */
  score: number;
  summary: string;
  cloudPct: number | null;
  rainChancePct: number | null;
  windKmh: number | null;
  tempC: number | null;
  tempF: number | null;
  conditions: string | null;
  /** WMO code of the worst weather in the window, for the picture. */
  code: number | null;
}

const avg = (xs: (number | null)[]): number | null => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
};

/** Judge the forecast hours that overlap a window. Returns null when the forecast does not reach that far. */
export function judge(hours: WeatherHour[], startUtc: string, endUtc: string, kind: Light): WeatherVerdict | null {
  const s = Date.parse(startUtc), e = Date.parse(endUtc);
  const within = hours.filter((h) => { const t = Date.parse(h.timeUtc); return t >= s - 3600_000 && t <= e; });
  if (!within.length) return null;
  const cloud = avg(within.map((h) => h.cloudPct)), rain = avg(within.map((h) => h.rainChancePct)), wind = avg(within.map((h) => h.windKmh)), temp = avg(within.map((h) => h.tempC));
  let score = 100;
  const notes: string[] = [];
  if (rain !== null) { score -= Math.round(rain * 0.7); if (rain >= 40) notes.push(`${rain}% chance of rain`); }
  if (cloud !== null) {
    if (kind === 'night') { score -= Math.round(cloud * 0.6); notes.push(cloud <= 25 ? 'clear sky' : `${cloud}% cloud`); }
    else if (kind === 'daylight') { score -= Math.round(Math.max(0, 30 - cloud) * 0.3); notes.push(`${cloud}% cloud`); }
    else {
      // Low light colours best with some cloud to catch it: wide open sky is fine, a solid overcast is flat.
      if (cloud > 80) score -= Math.round((cloud - 80) * 1.5); else if (cloud < 10) score -= 5;
      notes.push(cloud > 80 ? `${cloud}% cloud (likely flat light)` : cloud >= 20 ? `${cloud}% cloud (some sky to catch colour)` : `${cloud}% cloud`);
    }
  }
  if (wind !== null && wind > 25) { score -= Math.min(20, Math.round((wind - 25) / 2)); notes.push(`windy (${wind} km/h)`); }
  score = Math.max(0, Math.min(100, score));
  const codes = within.map((h) => h.code).filter((c): c is number => typeof c === 'number');
  const worst = codes.length ? codes.reduce((a, b) => (severity(b) > severity(a) ? b : a)) : null;
  return { score, summary: notes.join(', ') || 'no notable weather', cloudPct: cloud, rainChancePct: rain, windKmh: wind, tempC: temp, tempF: temp === null ? null : cToF(temp), conditions: worst === null ? null : conditionWords(worst), code: worst };
}

/** Plain words for a WMO weather code. */
export function conditionWords(code: number | null | undefined): string {
  if (code === null || code === undefined) return 'conditions unknown';
  if (code === 0) return 'clear';
  if (code === 1) return 'mostly clear';
  if (code === 2) return 'partly cloudy';
  if (code === 3) return 'overcast';
  if (code === 45 || code === 48) return 'fog';
  if (code >= 51 && code <= 57) return 'drizzle';
  if (code >= 61 && code <= 67) return 'rain';
  if (code >= 71 && code <= 77) return 'snow';
  if (code >= 80 && code <= 82) return 'rain showers';
  if (code === 85 || code === 86) return 'snow showers';
  if (code >= 95) return 'thunderstorms';
  return 'mixed conditions';
}

const cToF = (c: number): number => Math.round((c * 9) / 5 + 32);
const kmhToMph = (k: number): number => Math.round(k * 0.621371);

export interface DayWeather {
  conditions: string;
  code: number | null;
  highF: number | null; lowF: number | null; highC: number | null; lowC: number | null;
  cloudPct: number | null; rainChancePct: number | null; windMph: number | null;
  hoursUsed: number;
}

/** A day's weather from forecast hours (already filtered to that local day). Conditions are the worst the day gets between the hours given. */
export function summariseDay(hours: WeatherHour[]): DayWeather | null {
  if (!hours.length) return null;
  const nums = (f: (h: WeatherHour) => number | null | undefined): number[] => hours.map(f).filter((x): x is number => typeof x === 'number');
  const temps = nums((h) => h.tempC), rain = nums((h) => h.rainChancePct), wind = nums((h) => h.windKmh), codes = nums((h) => h.code);
  const worst = codes.length ? codes.reduce((a, b) => (severity(b) > severity(a) ? b : a)) : null;
  return {
    conditions: conditionWords(worst), code: worst,
    highC: temps.length ? Math.round(Math.max(...temps)) : null, lowC: temps.length ? Math.round(Math.min(...temps)) : null,
    highF: temps.length ? cToF(Math.max(...temps)) : null, lowF: temps.length ? cToF(Math.min(...temps)) : null,
    cloudPct: avg(hours.map((h) => h.cloudPct)), rainChancePct: rain.length ? Math.max(...rain) : null, windMph: wind.length ? kmhToMph(Math.max(...wind)) : null, hoursUsed: hours.length,
  };
}
/** Rough order of how much a code matters to someone standing outside with a camera. */
function severity(code: number): number {
  if (code >= 95) return 9; if (code >= 71 && code <= 77 || code === 85 || code === 86) return 8; if (code >= 61 && code <= 67 || code >= 80 && code <= 82) return 7;
  if (code >= 51 && code <= 57) return 6; if (code === 45 || code === 48) return 5; if (code === 3) return 3; if (code === 2) return 2; if (code === 1) return 1; return 0;
}
