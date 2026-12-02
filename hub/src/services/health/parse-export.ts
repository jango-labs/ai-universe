import type { Readable } from 'node:stream';
import { activityName, normalize, QUANTITY, sleepStage, type MetricDef, type SleepStage } from './metrics.ts';
import { parseStamp, type Stamp } from './dates.ts';

export interface QuantityIn { def: MetricDef; value: number; at: Stamp; source: string; endMs: number }
export interface SleepIn { stage: SleepStage; start: Stamp; endMs: number; source: string }
export interface WorkoutIn { activity: string; start: Stamp; endMs: number; durationMin: number; distanceM: number | null; energyKcal: number | null; avgHr: number | null; maxHr: number | null; source: string }

export interface ExportHandlers {
  quantity(q: QuantityIn): void;
  sleep(s: SleepIn): void;
  workout(w: WorkoutIn): void;
}

export interface ExportCounts {
  records: number;
  quantities: number;
  sleepSegments: number;
  workouts: number;
  skippedUnits: number;
  ignored: number;
  clinicalReferences: number;
  ecgFiles?: number;
}

const ATTR = /([A-Za-z_:][\w:.-]*)="([^"]*)"/g;
const ENT: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
const unescapeXml = (s: string): string => (s.includes('&') ? s.replace(/&(amp|lt|gt|quot|apos);|&#(\d+);/g, (m, n, num) => (n ? ENT[m]! : String.fromCodePoint(Number(num)))) : s);

export function attrs(tag: string): Record<string, string> {
  const o: Record<string, string> = {};
  ATTR.lastIndex = 0;
  for (let m = ATTR.exec(tag); m; m = ATTR.exec(tag)) o[m[1]!] = unescapeXml(m[2]!);
  return o;
}

const MINDFUL = 'HKCategoryTypeIdentifierMindfulSession';

/**
 * Read Apple's export.xml as a stream (it can be several gigabytes). Only the opening tag of each Record and each
 * Workout is looked at, which is all the data lives in. Nothing is ever executed or fetched from the file.
 */
export async function parseExportStream(input: Readable, tz: string, h: ExportHandlers): Promise<ExportCounts> {
  const counts: ExportCounts = { records: 0, quantities: 0, sleepSegments: 0, workouts: 0, skippedUnits: 0, ignored: 0, clinicalReferences: 0 };
  input.setEncoding('utf8');
  let buf = '';
  const TAG = /<(Record|Workout|ClinicalRecord)\b/g;

  const record = (a: Record<string, string>): void => {
    counts.records++;
    const type = a.type ?? '';
    const start = parseStamp(a.startDate, tz);
    const end = parseStamp(a.endDate ?? a.startDate, tz);
    if (!start || !end) { counts.ignored++; return; }
    const source = a.sourceName ?? '';
    if (type === 'HKCategoryTypeIdentifierSleepAnalysis') {
      const stage = sleepStage(a.value ?? '');
      if (!stage || end.ms <= start.ms) { counts.ignored++; return; }
      counts.sleepSegments++;
      h.sleep({ stage, start, endMs: end.ms, source });
      return;
    }
    if (type === MINDFUL) {
      counts.quantities++;
      h.quantity({ def: { key: 'mindful_min', label: 'Mindful minutes', unit: 'min', agg: 'sum', group: 'other' }, value: (end.ms - start.ms) / 60000, at: start, source, endMs: end.ms });
      return;
    }
    const def = QUANTITY[type.replace('HKQuantityTypeIdentifier', '')];
    if (!def) { counts.ignored++; return; }
    const raw = Number(a.value);
    if (!Number.isFinite(raw)) { counts.ignored++; return; }
    const v = normalize(def, raw, a.unit ?? '');
    if (v === null) { counts.skippedUnits++; return; }
    counts.quantities++;
    h.quantity({ def, value: v, at: start, source, endMs: end.ms });
  };

  const workout = (open: string, inner: string): void => {
    const a = attrs(open);
    const start = parseStamp(a.startDate, tz);
    const end = parseStamp(a.endDate, tz);
    if (!start || !end) { counts.ignored++; return; }
    let dur = Number(a.duration);
    if (!Number.isFinite(dur)) dur = (end.ms - start.ms) / 60000;
    const du = a.durationUnit ?? 'min';
    if (du === 'sec' || du === 's') dur /= 60; else if (du === 'hr' || du === 'h') dur *= 60;
    const dist = a.totalDistance ? normalize(QUANTITY.DistanceWalkingRunning!, Number(a.totalDistance), a.totalDistanceUnit ?? 'm') : null;
    let energy = a.totalEnergyBurned ? normalize(QUANTITY.ActiveEnergyBurned!, Number(a.totalEnergyBurned), a.totalEnergyBurnedUnit ?? 'kcal') : null;
    let avgHr: number | null = null;
    let maxHr: number | null = null;
    for (const st of inner.matchAll(/<WorkoutStatistics\b[^>]*>/g)) {
      const s = attrs(st[0]);
      if (s.type === 'HKQuantityTypeIdentifierHeartRate') { avgHr = Number(s.average) || null; maxHr = Number(s.maximum) || null; }
      else if (s.type === 'HKQuantityTypeIdentifierActiveEnergyBurned' && energy === null && s.sum) energy = normalize(QUANTITY.ActiveEnergyBurned!, Number(s.sum), s.unit ?? 'kcal');
    }
    counts.workouts++;
    h.workout({ activity: activityName(a.workoutActivityType ?? ''), start, endMs: end.ms, durationMin: Math.max(dur, 0), distanceM: dist !== null && Number.isFinite(dist) ? dist : null, energyKcal: energy !== null && Number.isFinite(energy) ? energy : null, avgHr, maxHr, source: a.sourceName ?? '' });
  };

  const drain = (final: boolean): void => {
    let pos = 0;
    for (;;) {
      TAG.lastIndex = pos;
      const m = TAG.exec(buf);
      if (!m) { pos = Math.max(pos, buf.length - 24); break; } // a tag name might be cut by the end of this chunk
      const s = m.index;
      const e = buf.indexOf('>', s);
      if (e < 0) { if (final) pos = buf.length; else pos = s; break; }
      const open = buf.slice(s, e + 1);
      if (m[1] === 'Record') { record(attrs(open)); pos = e + 1; }
      else if (m[1] === 'ClinicalRecord') { counts.clinicalReferences++; pos = e + 1; }
      else if (open.endsWith('/>')) { workout(open, ''); pos = e + 1; }
      else {
        const w = buf.indexOf('</Workout>', e);
        if (w < 0) { if (final) { workout(open, buf.slice(e + 1)); pos = buf.length; } else pos = s; break; }
        workout(open, buf.slice(e + 1, w));
        pos = w + 10;
      }
    }
    buf = buf.slice(pos);
  };

  for await (const chunk of input) {
    buf += chunk as string;
    drain(false);
  }
  drain(true);
  return counts;
}
