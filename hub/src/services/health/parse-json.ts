import { activityName, ALIASES, BY_KEY, normalize, sleepStage, type MetricDef } from './metrics.ts';
import { parseStamp } from './dates.ts';
import type { ExportHandlers } from './parse-export.ts';
import { parseFhirJson, type RecordIn } from './parse-fhir.ts';

export interface AggregateNight { date: string; inBedMin: number; asleepMin: number; coreMin: number; deepMin: number; remMin: number; awakeMin: number; bedStart: string | null; wakeEnd: string | null }

export interface JsonHandlers extends ExportHandlers {
  night(n: AggregateNight): void;
  record(r: RecordIn): void;
}

export interface JsonResult {
  format: 'hub-health' | 'health-auto-export' | 'fhir' | 'unknown';
  samples: number;
  nights: number;
  workouts: number;
  records: number;
  skipped: number;
}

type J = Record<string, any>;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const MAX_ITEMS = 2_000_000;

function defFor(name: string): MetricDef | null {
  const key = ALIASES[name.toLowerCase().replace(/[\s-]+/g, '_')] ?? name.toLowerCase();
  return BY_KEY[key] ?? null;
}

/**
 * Two simple JSON shapes (the Hub's own, which a Shortcut can produce, and Health Auto Export's), plus FHIR.
 * The Hub's own:
 *   { "format": "hub-health", "samples": [{"metric":"steps","start":"2026-10-03T08:00:00-04:00","value":812,"unit":"count","source":"iPhone"}],
 *     "sleep": [{"start":"...","end":"...","stage":"asleep"}], "workouts": [{"activity":"Running","start":"...","end":"...","distance_m":5000,"energy_kcal":420}] }
 */
export function parseJsonPayload(j: unknown, tz: string, h: JsonHandlers): JsonResult {
  const res: JsonResult = { format: 'unknown', samples: 0, nights: 0, workouts: 0, records: 0, skipped: 0 };
  const root = j as J;
  if (!root || typeof root !== 'object') return res;

  if (root.resourceType) {
    res.format = 'fhir';
    for (const r of parseFhirJson(root)) { h.record(r); res.records++; }
    return res;
  }

  const sample = (def: MetricDef, value: unknown, unit: string, whenStr: unknown, endStr: unknown, source: string): void => {
    const at = parseStamp(whenStr, tz);
    const v = num(value);
    if (!at || v === null) { res.skipped++; return; }
    const n = normalize(def, v, unit);
    if (n === null) { res.skipped++; return; }
    const end = parseStamp(endStr ?? whenStr, tz);
    h.quantity({ def, value: n, at, source, endMs: end?.ms ?? at.ms });
    res.samples++;
  };

  if (root.format === 'hub-health') {
    res.format = 'hub-health';
    for (const s of (Array.isArray(root.samples) ? root.samples : []).slice(0, MAX_ITEMS) as J[]) {
      const def = typeof s.metric === 'string' ? defFor(s.metric) : null;
      if (!def) { res.skipped++; continue; }
      sample(def, s.value, String(s.unit ?? def.unit), s.start ?? s.date, s.end, String(s.source ?? ''));
    }
    for (const s of (Array.isArray(root.sleep) ? root.sleep : []).slice(0, MAX_ITEMS) as J[]) {
      const start = parseStamp(s.start, tz), end = parseStamp(s.end, tz);
      const stage = typeof s.stage === 'string' ? (sleepStage(s.stage) ?? (['in_bed', 'asleep', 'core', 'deep', 'rem', 'awake'].includes(s.stage) ? (s.stage as never) : null)) : null;
      if (!start || !end || !stage || end.ms <= start.ms) { res.skipped++; continue; }
      h.sleep({ stage, start, endMs: end.ms, source: String(s.source ?? '') });
      res.nights++;
    }
    for (const w of (Array.isArray(root.workouts) ? root.workouts : []).slice(0, MAX_ITEMS) as J[]) {
      const start = parseStamp(w.start, tz), end = parseStamp(w.end, tz);
      if (!start || !end || end.ms <= start.ms) { res.skipped++; continue; }
      h.workout({ activity: String(w.activity ?? 'Workout').slice(0, 60), start, endMs: end.ms, durationMin: num(w.duration_min) ?? (end.ms - start.ms) / 60000, distanceM: num(w.distance_m), energyKcal: num(w.energy_kcal), avgHr: num(w.avg_hr), maxHr: num(w.max_hr), source: String(w.source ?? '') });
      res.workouts++;
    }
    for (const r of (Array.isArray(root.records) ? root.records : []) as J[]) for (const p of parseFhirJson(r)) { h.record(p); res.records++; }
    return res;
  }

  const data = root.data;
  if (data && typeof data === 'object' && (Array.isArray(data.metrics) || Array.isArray(data.workouts))) {
    res.format = 'health-auto-export';
    for (const m of (Array.isArray(data.metrics) ? data.metrics : []) as J[]) {
      const name = String(m.name ?? '');
      const units = String(m.units ?? '');
      if (name === 'sleep_analysis') {
        for (const d of (Array.isArray(m.data) ? m.data : []) as J[]) {
          // per-night summaries, in hours
          const date = typeof d.date === 'string' ? d.date.slice(0, 10) : null;
          const hrs = (x: unknown): number => Math.round((num(x) ?? 0) * 60);
          const asleep = hrs(d.asleep ?? d.totalSleep);
          const inBed = hrs(d.inBed);
          if (!date || (!asleep && !inBed)) { res.skipped++; continue; }
          const ss = parseStamp(d.sleepStart ?? d.inBedStart, tz), se = parseStamp(d.sleepEnd ?? d.inBedEnd, tz);
          h.night({ date: se?.localDate ?? date, inBedMin: inBed || asleep, asleepMin: asleep || inBed, coreMin: hrs(d.core), deepMin: hrs(d.deep), remMin: hrs(d.rem), awakeMin: hrs(d.awake), bedStart: ss ? new Date(ss.ms).toISOString() : null, wakeEnd: se ? new Date(se.ms).toISOString() : null });
          res.nights++;
        }
        continue;
      }
      const def = defFor(name);
      if (!def) { res.skipped++; continue; }
      for (const d of (Array.isArray(m.data) ? m.data : []).slice(0, MAX_ITEMS) as J[]) {
        const value = d.qty ?? d.Avg ?? d.avg;
        const src = String(d.source ?? '');
        sample(def, value, units || def.unit, d.date, d.date, src);
        // a day summary of an averaged measure also carries its min and max
        if (def.agg === 'avg' && num(d.Min) !== null && num(d.Max) !== null) {
          sample(def, d.Min, units || def.unit, d.date, d.date, src);
          sample(def, d.Max, units || def.unit, d.date, d.date, src);
        }
      }
    }
    for (const w of (Array.isArray(data.workouts) ? data.workouts : []) as J[]) {
      const start = parseStamp(w.start, tz), end = parseStamp(w.end, tz);
      if (!start || !end || end.ms <= start.ms) { res.skipped++; continue; }
      const dur = num(w.duration);
      const dist = w.distance && typeof w.distance === 'object' ? normalize(BY_KEY.walk_run_distance!, num(w.distance.qty) ?? NaN, String(w.distance.units ?? 'km')) : null;
      const energy = w.activeEnergyBurned && typeof w.activeEnergyBurned === 'object' ? normalize(BY_KEY.active_energy!, num(w.activeEnergyBurned.qty) ?? NaN, String(w.activeEnergyBurned.units ?? 'kcal')) : null;
      h.workout({
        activity: activityName(String(w.name ?? 'Workout')).slice(0, 60), start, endMs: end.ms, durationMin: dur !== null ? dur / 60 : (end.ms - start.ms) / 60000,
        distanceM: dist !== null && Number.isFinite(dist) ? dist : null, energyKcal: energy !== null && Number.isFinite(energy) ? energy : null,
        avgHr: num(w.avgHeartRate?.qty ?? w.avgHeartRate), maxHr: num(w.maxHeartRate?.qty ?? w.maxHeartRate), source: 'Health Auto Export',
      });
      res.workouts++;
    }
  }
  return res;
}
