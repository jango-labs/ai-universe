import type { Clock } from '../../core/clock.ts';
import type { ContextService } from '../../core/context/service.ts';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { snapshotDb } from '../../core/db/index.ts';
import { localDate } from '../../core/time.ts';
import { compare, mean, median, trend, type Comparison, type DayValue } from './analysis.ts';
import { HealthImporter } from './importer.ts';
import { BY_KEY, type MetricDef } from './metrics.ts';
import type { RecordKind } from './parse-fhir.ts';
import type { ProcedurePlans } from './procedures.ts';
import type { HealthStore } from './store.ts';

const addDays = (d: string, n: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const fmt = (n: number): string => String(Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 10) / 10);
const round = (n: number | null, d = 1): number | null => (n === null ? null : Math.round(n * 10 ** d) / 10 ** d);

export interface HealthDeps {
  store: HealthStore;
  clock: Clock;
  context: ContextService;
  defaultTz: string;
}

export type Units = 'metric' | 'us';

/** Present a stored (metric) value in the owner's preferred units. */
export function display(def: MetricDef, v: number, units: Units): { value: number; unit: string } {
  if (units === 'us') {
    switch (def.unit) {
      case 'kg': return { value: v / 0.45359237, unit: 'lb' };
      case 'm': return def.key === 'height' || def.key === 'waist' || def.key === 'step_length' ? { value: v / 0.0254, unit: 'in' } : { value: v / 1609.344, unit: 'mi' };
      case 'degC': return { value: (v * 9) / 5 + 32, unit: '°F' };
      case 'm/s': return { value: v / 0.44704, unit: 'mph' };
      default: break;
    }
  } else if (def.unit === 'm' && !['height', 'waist', 'step_length', 'six_min_walk'].includes(def.key)) return { value: v / 1000, unit: 'km' };
  return { value: v, unit: def.unit === 'degC' ? '°C' : def.unit };
}

export class HealthService {
  /** The owner's own repeat schedule for procedures (colonoscopy every 5 years ...). Set up in app.ts once the shared task list exists. */
  procedures!: ProcedurePlans;
  readonly store: HealthStore;
  readonly importer: HealthImporter;
  private clock: Clock;
  private ctx: ContextService;
  private defaultTz: string;
  constructor(d: HealthDeps) {
    this.store = d.store;
    this.clock = d.clock;
    this.ctx = d.context;
    this.defaultTz = d.defaultTz;
    this.importer = new HealthImporter(d.store, d.clock, () => this.tz());
  }

  tz(): string { return this.ctx.value<string>('profile', 'home_timezone') ?? this.defaultTz; }
  today(): string { return localDate(this.clock.now().toISOString(), this.tz()); }
  units(): Units { return (this.ctx.value<string>('health', 'units') as Units | undefined) ?? 'us'; }
  private q = <T>(sql: string, ...args: (string | number)[]): T[] => this.store.db.prepare(sql).all(...args) as unknown as T[];

  // ---------- status ----------
  status(): {
    hasData: boolean; today: string; lastImportAt: string | null; latestDataDate: string | null; daysSinceData: number | null; stale: boolean;
    counts: { dailySummaries: number; nights: number; workouts: number; readings: number; records: Record<string, number> };
    ranges: Record<string, { from: string; to: string }>;
    imports: { id: string; kind: string; file: string; at: string; status: string; note: string | null; counts: Record<string, unknown> }[];
  } {
    const one = <T>(sql: string): T => this.store.db.prepare(sql).get() as unknown as T;
    const daily = one<{ n: number; lo: string | null; hi: string | null }>('SELECT COUNT(*) AS n, MIN(date) AS lo, MAX(date) AS hi FROM metric_daily');
    const nights = one<{ n: number; lo: string | null; hi: string | null }>('SELECT COUNT(*) AS n, MIN(date) AS lo, MAX(date) AS hi FROM sleep_nights');
    const wk = one<{ n: number; lo: string | null; hi: string | null }>('SELECT COUNT(*) AS n, MIN(local_date) AS lo, MAX(local_date) AS hi FROM workouts');
    const pts = one<{ n: number; lo: string | null; hi: string | null }>('SELECT COUNT(*) AS n, MIN(local_date) AS lo, MAX(local_date) AS hi FROM metric_points');
    const recs: Record<string, number> = {};
    for (const r of this.q<{ kind: string; n: number }>('SELECT kind, COUNT(*) AS n FROM records GROUP BY kind')) recs[r.kind] = r.n;
    const highs = [daily.hi, nights.hi, wk.hi, pts.hi].filter((x): x is string => Boolean(x)).sort();
    const latest = highs.length ? highs[highs.length - 1]! : null;
    const today = this.today();
    const since = latest ? Math.round((Date.parse(today) - Date.parse(latest)) / 86400_000) : null;
    const ranges: Record<string, { from: string; to: string }> = {};
    if (daily.lo) ranges.daily = { from: daily.lo, to: daily.hi! };
    if (nights.lo) ranges.sleep = { from: nights.lo, to: nights.hi! };
    if (wk.lo) ranges.workouts = { from: wk.lo, to: wk.hi! };
    if (pts.lo) ranges.readings = { from: pts.lo, to: pts.hi! };
    const imports = this.q<{ id: string; kind: string; file_name: string; started_at: string; status: string; note: string | null; counts: string }>('SELECT * FROM imports ORDER BY started_at DESC LIMIT 12')
      .map((i) => ({ id: i.id, kind: i.kind, file: i.file_name, at: i.started_at, status: i.status, note: i.note, counts: JSON.parse(i.counts) as Record<string, unknown> }));
    const total = Object.values(recs).reduce((a, b) => a + b, 0);
    return {
      hasData: daily.n + nights.n + wk.n + pts.n + total > 0, today, lastImportAt: this.store.getMeta('last_import_at'), latestDataDate: latest, daysSinceData: since, stale: since !== null && since > 3,
      counts: { dailySummaries: daily.n, nights: nights.n, workouts: wk.n, readings: pts.n, records: recs }, ranges, imports,
    };
  }

  // ---------- measures ----------
  def(metric: string): MetricDef {
    const d = BY_KEY[metric];
    if (!d) throw new Error(`Unknown measure "${metric}". Known measures: ${Object.keys(BY_KEY).join(', ')}.`);
    return d;
  }

  /** One value per day for a measure, in the stored (metric) unit. */
  daily(metric: string, from: string, to: string): DayValue[] {
    const def = this.def(metric);
    if (def.agg === 'point') {
      return this.q<{ d: string; v: number }>('SELECT local_date AS d, AVG(value) AS v FROM metric_points WHERE metric = ? AND local_date >= ? AND local_date <= ? GROUP BY local_date ORDER BY local_date', metric, from, to).map((r) => ({ date: r.d, value: r.v }));
    }
    return this.q<{ date: string; sum: number; n: number }>('SELECT date, sum, n FROM metric_daily WHERE metric = ? AND date >= ? AND date <= ? ORDER BY date', metric, from, to)
      .map((r) => ({ date: r.date, value: def.agg === 'sum' ? r.sum : r.sum / r.n }));
  }

  private dayMinMax(metric: string, from: string, to: string): { date: string; min: number; max: number }[] {
    return this.q<{ date: string; min: number; max: number }>('SELECT date, min, max FROM metric_daily WHERE metric = ? AND date >= ? AND date <= ? ORDER BY date', metric, from, to);
  }

  series(metric: string, days: number): { metric: string; label: string; unit: string; days: number; points: { date: string; value: number; min?: number; max?: number }[]; summary: ReturnType<typeof trend> & { daysWithData: number }; comparison: Comparison; note: string | null } {
    const def = this.def(metric);
    const end = this.latestDate(metric) ?? this.today();
    const from = addDays(end, -(Math.min(Math.max(days, 1), 3650) - 1));
    const raw = this.daily(metric, from, end);
    const units = this.units();
    const conv = (v: number): number => display(def, v, units).value;
    const mm = def.agg === 'avg' ? new Map(this.dayMinMax(metric, from, end).map((r) => [r.date, r])) : null;
    const points = raw.map((r) => ({ date: r.date, value: round(conv(r.value), 2)!, ...(mm?.get(r.date) ? { min: round(conv(mm.get(r.date)!.min), 1)!, max: round(conv(mm.get(r.date)!.max), 1)! } : {}) }));
    const t = trend(points.map((p) => ({ date: p.date, value: p.value })));
    const cmp = compare(this.daily(metric, addDays(end, -40), end), end, 7, 28, 0);
    const conv2 = (n: number | null): number | null => (n === null ? null : round(conv(n), 2));
    const comparison: Comparison = { ...cmp, recentMean: conv2(cmp.recentMean), baselineMean: conv2(cmp.baselineMean) };
    if (cmp.recentMean !== null && cmp.baselineMean !== null) comparison.delta = round(conv(cmp.recentMean) - conv(cmp.baselineMean), 2);
    return {
      metric, label: def.label, unit: display(def, 0, units).unit, days, points, summary: { ...t, daysWithData: points.length, mean: t.mean === null ? null : round(t.mean, 2), slopePerWeek: t.slopePerWeek === null ? null : round(t.slopePerWeek, 3) }, comparison,
      note: points.length ? (Date.parse(this.today()) - Date.parse(end) > 2 * 86400_000 ? `The newest ${def.label.toLowerCase()} data is from ${end}.` : null) : `There is no ${def.label.toLowerCase()} data in this period.`,
    };
  }

  private latestDate(metric: string): string | null {
    const def = this.def(metric);
    const r = def.agg === 'point'
      ? this.store.db.prepare('SELECT MAX(local_date) AS d FROM metric_points WHERE metric = ?').get(metric)
      : this.store.db.prepare('SELECT MAX(date) AS d FROM metric_daily WHERE metric = ?').get(metric);
    return (r as { d: string | null }).d;
  }

  available(): { metric: string; label: string; group: string; from: string; to: string; days: number }[] {
    const out: { metric: string; label: string; group: string; from: string; to: string; days: number }[] = [];
    for (const r of this.q<{ metric: string; lo: string; hi: string; n: number }>('SELECT metric, MIN(date) AS lo, MAX(date) AS hi, COUNT(*) AS n FROM metric_daily GROUP BY metric')) {
      const d = BY_KEY[r.metric]; if (d) out.push({ metric: r.metric, label: d.label, group: d.group, from: r.lo, to: r.hi, days: r.n });
    }
    for (const r of this.q<{ metric: string; lo: string; hi: string; n: number }>('SELECT metric, MIN(local_date) AS lo, MAX(local_date) AS hi, COUNT(DISTINCT local_date) AS n FROM metric_points GROUP BY metric')) {
      const d = BY_KEY[r.metric]; if (d) out.push({ metric: r.metric, label: d.label, group: d.group, from: r.lo, to: r.hi, days: r.n });
    }
    return out.sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
  }

  /** Blood pressure readings paired by time. */
  bloodPressure(days: number): { date: string; ts: string; systolic: number; diastolic: number }[] {
    const from = addDays(this.today(), -days);
    const sys = this.q<{ ts_utc: string; local_date: string; value: number }>("SELECT ts_utc, local_date, value FROM metric_points WHERE metric = 'bp_systolic' AND local_date >= ? ORDER BY ts_utc", from);
    const dia = new Map(this.q<{ ts_utc: string; value: number }>("SELECT ts_utc, value FROM metric_points WHERE metric = 'bp_diastolic' AND local_date >= ?", from).map((r) => [r.ts_utc, r.value]));
    return sys.filter((s) => dia.has(s.ts_utc)).map((s) => ({ date: s.local_date, ts: s.ts_utc, systolic: s.value, diastolic: dia.get(s.ts_utc)! }));
  }

  // ---------- sleep ----------
  sleep(days: number): { nights: { date: string; bedStart: string | null; wakeEnd: string | null; inBedMin: number; asleepMin: number; coreMin: number; deepMin: number; remMin: number; awakeMin: number; napMin: number; staged: boolean }[]; summary: Record<string, number | null>; comparison: Comparison } {
    const end = (this.store.db.prepare('SELECT MAX(date) AS d FROM sleep_nights').get() as { d: string | null }).d ?? this.today();
    const from = addDays(end, -(Math.min(Math.max(days, 1), 3650) - 1));
    const rows = this.q<{ date: string; bed_start: string | null; wake_end: string | null; in_bed_min: number; asleep_min: number; core_min: number; deep_min: number; rem_min: number; awake_min: number; nap_min: number; staged: number }>('SELECT * FROM sleep_nights WHERE date >= ? AND date <= ? ORDER BY date', from, end);
    const nights = rows.map((r) => ({ date: r.date, bedStart: r.bed_start, wakeEnd: r.wake_end, inBedMin: r.in_bed_min, asleepMin: r.asleep_min, coreMin: r.core_min, deepMin: r.deep_min, remMin: r.rem_min, awakeMin: r.awake_min, napMin: r.nap_min, staged: Boolean(r.staged) }));
    const a = nights.map((n) => n.asleepMin);
    const summary = { nights: nights.length, averageAsleepMin: a.length ? Math.round(mean(a)) : null, medianAsleepMin: a.length ? Math.round(median(a)) : null, shortestMin: a.length ? Math.min(...a) : null, longestMin: a.length ? Math.max(...a) : null };
    const all = this.q<{ date: string; asleep_min: number }>('SELECT date, asleep_min FROM sleep_nights WHERE date >= ? AND date <= ? ORDER BY date', addDays(end, -40), end).map((r) => ({ date: r.date, value: r.asleep_min }));
    return { nights, summary, comparison: compare(all, end, 7, 28, 20) };
  }

  // ---------- workouts ----------
  workouts(days: number, activity?: string): { workouts: { id: string; activity: string; date: string; start: string; durationMin: number; distance: number | null; distanceUnit: string; energyKcal: number | null; avgHr: number | null; maxHr: number | null; source: string | null }[]; weekly: { weekStart: string; count: number; minutes: number }[]; byActivity: { activity: string; count: number; minutes: number }[] } {
    const end = (this.store.db.prepare('SELECT MAX(local_date) AS d FROM workouts').get() as { d: string | null }).d ?? this.today();
    const from = addDays(end, -(Math.min(Math.max(days, 1), 3650) - 1));
    const rows = this.q<{ id: string; activity: string; local_date: string; start_utc: string; duration_min: number; distance_m: number | null; energy_kcal: number | null; avg_hr: number | null; max_hr: number | null; source: string | null }>(
      `SELECT * FROM workouts WHERE local_date >= ? AND local_date <= ? ${activity ? 'AND LOWER(activity) LIKE ?' : ''} ORDER BY start_utc DESC`, ...(activity ? [from, end, `%${activity.toLowerCase()}%`] : [from, end]));
    const units = this.units();
    const workouts = rows.map((r) => {
      const d = r.distance_m === null ? null : units === 'us' ? r.distance_m / 1609.344 : r.distance_m / 1000;
      return { id: r.id, activity: r.activity, date: r.local_date, start: r.start_utc, durationMin: Math.round(r.duration_min), distance: d === null ? null : round(d, 2), distanceUnit: units === 'us' ? 'mi' : 'km', energyKcal: r.energy_kcal === null ? null : Math.round(r.energy_kcal), avgHr: r.avg_hr === null ? null : Math.round(r.avg_hr), maxHr: r.max_hr === null ? null : Math.round(r.max_hr), source: r.source };
    });
    const weeks = new Map<string, { count: number; minutes: number }>();
    const acts = new Map<string, { count: number; minutes: number }>();
    for (const w of workouts) {
      const dt = new Date(`${w.date}T00:00:00Z`); const wk = new Date(dt.getTime() - ((dt.getUTCDay() + 6) % 7) * 86400_000).toISOString().slice(0, 10);
      const a = weeks.get(wk) ?? { count: 0, minutes: 0 }; a.count++; a.minutes += w.durationMin; weeks.set(wk, a);
      const b = acts.get(w.activity) ?? { count: 0, minutes: 0 }; b.count++; b.minutes += w.durationMin; acts.set(w.activity, b);
    }
    return { workouts, weekly: [...weeks].map(([weekStart, v]) => ({ weekStart, ...v })).sort((a, b) => a.weekStart.localeCompare(b.weekStart)), byActivity: [...acts].map(([activity, v]) => ({ activity, ...v })).sort((a, b) => b.count - a.count) };
  }

  /** What the owner's actual workout habits look like, as a starting point for a routine. Nothing is scheduled. */
  routineSuggestion(weeks = 8): { basedOnWorkouts: number; weeks: number; perWeek: number | null; usualDays: string[]; usualStartHour: number | null; typicalMinutes: number | null; mainActivity: string | null; suggestion: { name: string; cadence: string; durationMinutes: number; goalPerWeek: number; preferredWindows: { days: string[]; start: string; end: string }[] } | null; note: string } {
    const end = (this.store.db.prepare('SELECT MAX(local_date) AS d FROM workouts').get() as { d: string | null }).d ?? this.today();
    const rows = this.q<{ local_date: string; start_utc: string; duration_min: number; activity: string }>('SELECT local_date, start_utc, duration_min, activity FROM workouts WHERE local_date >= ? AND local_date <= ?', addDays(end, -weeks * 7), end);
    if (rows.length < 6) return { basedOnWorkouts: rows.length, weeks, perWeek: null, usualDays: [], usualStartHour: null, typicalMinutes: null, mainActivity: null, suggestion: null, note: 'There are too few workouts in this period to base a suggestion on.' };
    const names = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const code = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
    const byDay = new Array<number>(7).fill(0);
    const hours: number[] = [];
    const acts = new Map<string, number>();
    for (const r of rows) {
      byDay[new Date(`${r.local_date}T00:00:00Z`).getUTCDay()]!++;
      hours.push(Number(new Intl.DateTimeFormat('en-GB', { timeZone: this.tz(), hour: '2-digit', hourCycle: 'h23' }).format(new Date(r.start_utc))));
      acts.set(r.activity, (acts.get(r.activity) ?? 0) + 1);
    }
    const firstDate = rows.map((r) => r.local_date).sort()[0]!;
    const covered = Math.min(weeks, Math.max(1, Math.ceil((Date.parse(end) - Date.parse(firstDate)) / (7 * 86400_000))));
    const perWeek = Math.max(1, Math.round(rows.length / covered));
    const usual = byDay.map((n, i) => ({ n, i })).filter((x) => x.n >= Math.max(2, covered / 4)).sort((a, b) => b.n - a.n).slice(0, Math.max(perWeek, 1)).map((x) => x.i).sort((a, b) => a - b);
    const hour = Math.round(median(hours));
    const minutes = Math.round(median(rows.map((r) => r.duration_min)) / 5) * 5 || 30;
    const main = [...acts].sort((a, b) => b[1] - a[1])[0]![0];
    const days = (usual.length ? usual : [1, 3, 5]).map((i) => names[i]!);
    const pad = (h: number): string => String(Math.min(Math.max(h, 0), 23)).padStart(2, '0');
    return {
      basedOnWorkouts: rows.length, weeks, perWeek, usualDays: days, usualStartHour: hour, typicalMinutes: minutes, mainActivity: main,
      suggestion: { name: main, cadence: `FREQ=WEEKLY;BYDAY=${(usual.length ? usual : [1, 3, 5]).map((i) => code[i]).join(',')}`, durationMinutes: Math.min(Math.max(minutes, 5), 480), goalPerWeek: Math.min(Math.max(perWeek, 1), 14), preferredWindows: [{ days, start: `${pad(hour - 1)}:00`, end: `${pad(hour + 2)}:00` }] },
      note: `Based on ${rows.length} workouts in the last ${weeks} weeks. This is only a draft of your habits; it is not a recommendation.`,
    };
  }

  // ---------- records ----------
  records(opts: { kind?: RecordKind; query?: string; from?: string; to?: string; limit?: number } = {}): { id: string; kind: string; name: string; date: string | null; status: string | null; value: string | null; unit: string | null; range: string | null; flag: string | null; extra: Record<string, unknown> }[] {
    const where = ['1=1']; const args: (string | number)[] = [];
    if (opts.kind) { where.push('kind = ?'); args.push(opts.kind); }
    if (opts.from) { where.push('(date IS NULL OR date >= ?)'); args.push(opts.from); }
    if (opts.to) { where.push('(date IS NULL OR date <= ?)'); args.push(opts.to); }
    const rows = this.q<{ id: string; kind: string; date: string | null; status: string | null; value_num: number | null; flag: string | null; display: Uint8Array; payload: Uint8Array }>(`SELECT * FROM records WHERE ${where.join(' AND ')} ORDER BY COALESCE(date, '') DESC LIMIT 5000`, ...args);
    const q = opts.query?.toLowerCase().trim();
    const out = [];
    for (const r of rows) {
      const name = this.store.decrypt(r.display);
      if (q && !name.toLowerCase().includes(q)) continue;
      let sum: Record<string, any> = {};
      try { sum = (JSON.parse(this.store.decrypt(r.payload)) as { summary?: Record<string, any> }).summary ?? {}; } catch { /* damaged details are skipped */ }
      out.push({ id: r.id, kind: r.kind, name, date: r.date, status: r.status, value: (sum.value as string | undefined) ?? (r.value_num !== null ? String(r.value_num) : null), unit: (sum.unit as string | undefined) ?? null, range: (sum.range as string | undefined) ?? null, flag: r.flag, extra: Object.fromEntries(Object.entries(sum).filter(([k]) => !['value', 'unit', 'range'].includes(k))) });
      if (out.length >= (opts.limit ?? 500)) break;
    }
    return out;
  }

  record(id: string): { id: string; kind: string; name: string; date: string | null; status: string | null; flag: string | null; details: unknown } {
    const r = this.store.db.prepare('SELECT * FROM records WHERE id = ?').get(id) as unknown as { id: string; kind: string; date: string | null; status: string | null; flag: string | null; display: Uint8Array; payload: Uint8Array } | undefined;
    if (!r) throw new Error('That record was not found.');
    return { id: r.id, kind: r.kind, name: this.store.decrypt(r.display), date: r.date, status: r.status, flag: r.flag, details: JSON.parse(this.store.decrypt(r.payload)) };
  }

  /** The same lab test over time (matched by name), with the printed range and flag for each result. */
  labTrend(name: string): { tests: { name: string; unit: string | null; results: { date: string | null; value: number; flag: string | null; range: string | null }[] }[] } {
    const q = name.toLowerCase().trim();
    if (!q) throw new Error('Say which test, for example "LDL" or "hemoglobin A1c".');
    const rows = this.q<{ id: string; kind: string; date: string | null; value_num: number | null; flag: string | null; display: Uint8Array; payload: Uint8Array; name_key: string }>("SELECT * FROM records WHERE kind IN ('lab','vital','observation') AND value_num IS NOT NULL ORDER BY COALESCE(date, '')");
    const groups = new Map<string, { name: string; unit: string | null; results: { date: string | null; value: number; flag: string | null; range: string | null }[] }>();
    for (const r of rows) {
      const nm = this.store.decrypt(r.display);
      if (!nm.toLowerCase().includes(q)) continue;
      let sum: Record<string, any> = {};
      try { sum = (JSON.parse(this.store.decrypt(r.payload)) as { summary?: Record<string, any> }).summary ?? {}; } catch { /* skip */ }
      const g = groups.get(r.name_key) ?? { name: nm, unit: (sum.unit as string | undefined) ?? null, results: [] };
      g.results.push({ date: r.date, value: r.value_num!, flag: r.flag, range: (sum.range as string | undefined) ?? null });
      groups.set(r.name_key, g);
    }
    return { tests: [...groups.values()].sort((a, b) => b.results.length - a.results.length).slice(0, 12) };
  }

  // ---------- overview and visit summary ----------
  overview(): {
    today: string; dataThrough: string | null; stale: boolean;
    sleep: { lastNight: { date: string; asleepMin: number } | null; avg7Min: number | null; comparison: Comparison };
    activity: { steps: { yesterday: number | null; avg7: number | null }; workouts7: { count: number; minutes: number } };
    measures: { metric: string; label: string; unit: string; latest: number | null; latestDate: string | null; comparison: Comparison; changed: boolean }[];
    changes: string[];
  } {
    const st = this.status();
    const sl = this.sleep(40);
    const last = sl.nights[sl.nights.length - 1] ?? null;
    const a7 = sl.nights.slice(-7).map((n) => n.asleepMin);
    const end = st.latestDataDate ?? this.today();
    const steps = this.daily('steps', addDays(end, -7), end);
    const wk = this.workouts(7);
    const keys = ['resting_hr', 'hrv', 'weight', 'steps', 'vo2max', 'spo2', 'resp_rate'];
    const measures = keys.filter((k) => this.latestDate(k)).map((k) => {
      const s = this.series(k, 41);
      const latest = s.points.length ? s.points[s.points.length - 1]! : null;
      return { metric: k, label: s.label, unit: s.unit, latest: latest?.value ?? null, latestDate: latest?.date ?? null, comparison: s.comparison, changed: s.comparison.unusual };
    });
    const changes: string[] = [];
    if (sl.comparison.unusual && sl.comparison.recentMean !== null && sl.comparison.baselineMean !== null) changes.push(`Sleep over the last ${sl.comparison.recentDays} nights averaged ${Math.floor(sl.comparison.recentMean / 60)} h ${Math.round(sl.comparison.recentMean % 60)} min, ${sl.comparison.direction} than your usual ${Math.floor(sl.comparison.baselineMean / 60)} h ${Math.round(sl.comparison.baselineMean % 60)} min.`);
    for (const m of measures) if (m.changed && m.comparison.recentMean !== null && m.comparison.baselineMean !== null) changes.push(`${m.label} averaged ${fmt(m.comparison.recentMean)} ${m.unit} over ${m.comparison.recentDays} recent days, ${m.comparison.direction} than your usual ${fmt(m.comparison.baselineMean)} ${m.unit}.`);
    return {
      today: st.today, dataThrough: st.latestDataDate, stale: st.stale,
      sleep: { lastNight: last ? { date: last.date, asleepMin: last.asleepMin } : null, avg7Min: a7.length ? Math.round(mean(a7)) : null, comparison: sl.comparison },
      activity: { steps: { yesterday: steps.length ? Math.round(steps[steps.length - 1]!.value) : null, avg7: steps.length ? Math.round(mean(steps.map((s) => s.value))) : null }, workouts7: { count: wk.workouts.length, minutes: wk.workouts.reduce((n, w) => n + w.durationMin, 0) } },
      measures, changes,
    };
  }

  /** A one-page summary for a clinic visit. Everything comes from the stored data; nothing is interpreted. */
  visitSummary(days = 90): Record<string, unknown> {
    const st = this.status();
    const end = st.latestDataDate ?? this.today();
    const from = addDays(end, -days);
    const sleep = this.sleep(Math.min(days, 90));
    const measure = (k: string): Record<string, unknown> | null => { if (!this.latestDate(k)) return null; const s = this.series(k, days); return s.points.length ? { label: s.label, unit: s.unit, latest: s.points[s.points.length - 1], mean: s.summary.mean, min: s.summary.min, max: s.summary.max, days: s.summary.daysWithData } : null; };
    return {
      preparedFor: 'a clinic visit', period: { from, to: end }, dataThrough: st.latestDataDate, caution: 'Prepared from data synced from Apple Health. It may be incomplete. It is a record, not advice.',
      vitals: { restingHeartRate: measure('resting_hr'), hrv: measure('hrv'), weight: measure('weight'), bloodOxygen: measure('spo2'), bloodPressure: this.bloodPressure(days).slice(-12) },
      sleep: { nights: sleep.summary.nights, averageAsleepMin: sleep.summary.averageAsleepMin },
      activity: { workouts: this.workouts(days).byActivity.slice(0, 6), stepsAverage: measure('steps') },
      medications: this.records({ kind: 'medication', limit: 60 }).map((m) => ({ name: m.name, directions: m.extra.directions ?? null, status: m.status, date: m.date })),
      allergies: this.records({ kind: 'allergy', limit: 40 }).map((a) => ({ name: a.name, reactions: a.extra.reactions ?? null, criticality: a.extra.criticality ?? null })),
      conditions: this.records({ kind: 'condition', limit: 60 }).map((c) => ({ name: c.name, status: c.status, since: c.date })),
      recentLabs: this.records({ kind: 'lab', from: addDays(end, -Math.max(days, 365)), limit: 40 }).map((l) => ({ name: l.name, date: l.date, value: l.value, range: l.range, flag: l.flag })),
      immunizations: this.records({ kind: 'immunization', limit: 80 }).map((i) => ({ name: i.name, date: i.date })),
    };
  }

  /**
   * A record the owner types in (for example a flu shot given at a pharmacy that Apple Health does not know about).
   * Stored like any other record (names and details encrypted) and marked as entered by hand. Only the owner can do this.
   */
  addManualRecord(i: { kind: string; name: string; date: string; place?: string; notes?: string; lot?: string; directions?: string; reactions?: string; value?: number | string; unit?: string }): { id: string } {
    const kinds = ['immunization', 'medication', 'allergy', 'condition', 'procedure', 'lab'];
    if (!kinds.includes(i.kind)) throw new Error(`Choose what kind of record this is: ${kinds.join(', ')}.`);
    const name = typeof i.name === 'string' ? i.name.trim() : '';
    if (!name || name.length > 120) throw new Error('Give the record a name (up to 120 characters), for example "Flu shot".');
    if (typeof i.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(i.date) || Number.isNaN(Date.parse(i.date)) || new Date(`${i.date}T00:00:00Z`).toISOString().slice(0, 10) !== i.date) throw new Error('The date must look like 2026-10-07 (and be a real day).');
    if (i.date > this.today()) throw new Error('That date is in the future. Enter the day it actually happened.');
    if (i.date < '1900-01-01') throw new Error('That date looks wrong.');
    const text = (v: unknown, max: number, what: string): string | null => { if (v === undefined || v === null || v === '') return null; if (typeof v !== 'string' || v.length > max) throw new Error(`${what} must be text up to ${max} characters.`); return v.trim() || null; };
    const summary: Record<string, unknown> = { enteredBy: 'you', location: text(i.place, 120, 'Where it was done'), notes: text(i.notes, 500, 'Notes') };
    if (i.kind === 'immunization') summary.lot = text(i.lot, 40, 'Lot number');
    if (i.kind === 'medication') summary.directions = text(i.directions, 300, 'Directions');
    if (i.kind === 'allergy') summary.reactions = (text(i.reactions, 200, 'Reactions') ?? '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 8);
    let valueNum: number | null = null;
    if (i.kind === 'lab') {
      valueNum = Number(i.value);
      if (i.value === undefined || i.value === '' || !Number.isFinite(valueNum)) throw new Error('A lab result needs a number for the value.');
      summary.value = `${valueNum}${i.unit ? ` ${text(i.unit, 20, 'Unit')}` : ''}`;
      summary.unit = text(i.unit, 20, 'Unit');
    }
    const id = `manual-${crypto.randomUUID()}`;
    const status = i.kind === 'immunization' || i.kind === 'procedure' ? 'completed' : i.kind === 'lab' ? 'final' : 'active';
    this.store.db.prepare('INSERT INTO records (id, kind, date, status, name_key, value_num, flag, display, payload, imported_at) VALUES (?,?,?,?,?,?,NULL,?,?,?)')
      .run(id, i.kind, i.date, status, this.store.nameKey(name), valueNum, this.store.encrypt(name), this.store.encrypt(JSON.stringify({ resourceType: 'ManualEntry', id, summary })), this.clock.now().toISOString());
    this.store.setMeta('last_import_at', this.clock.now().toISOString());
    return { id };
  }

  /** Only entries typed in by hand can be removed this way; imported records are re-added by the next import anyway. */
  deleteManualRecord(id: string): void {
    if (!id.startsWith('manual-')) throw new Error('Only records you entered yourself can be deleted here.');
    const r = this.store.db.prepare('DELETE FROM records WHERE id = ?').run(id);
    if (Number(r.changes) !== 1) throw new Error('That record was not found.');
  }

  /** An encrypted snapshot of the health database in the backup folder (same key as the main backup). */
  backupTo(backupDir: string, key: Buffer): string {
    return snapshotDb(this.store.db, backupDir, key, 'health', this.clock);
  }

  /** Readable copies for "export my data" (an export is for you, so it is not encrypted). Records are decrypted. */
  exportTo(dir: string): { files: number } {
    if (!this.status().hasData) return { files: 0 };
    const out = path.join(dir, 'health');
    fs.mkdirSync(out, { recursive: true, mode: 0o700 });
    let files = 0;
    const write = (name: string, rows: unknown): void => { fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(rows, null, 2), { mode: 0o600 }); files++; };
    for (const t of ['metric_daily', 'metric_points', 'sleep_nights', 'workouts', 'imports']) write(t, this.q(`SELECT * FROM ${t}`));
    write('records', this.q<{ id: string; kind: string; date: string | null; status: string | null; flag: string | null; value_num: number | null; display: Uint8Array; payload: Uint8Array }>('SELECT * FROM records').map((r) => {
      let details: unknown = null;
      try { details = JSON.parse(this.store.decrypt(r.payload)); } catch { /* damaged */ }
      let name = ''; try { name = this.store.decrypt(r.display); } catch { /* damaged */ }
      return { id: r.id, kind: r.kind, name, date: r.date, status: r.status, flag: r.flag, value: r.value_num, details };
    }));
    return { files };
  }

  /** Delete everything health-related. The caller records that this happened (never what was deleted). */
  eraseAll(): void {
    for (const t of ['metric_daily', 'metric_points', 'sleep_nights', 'workouts', 'records', 'imports', 'meta']) this.store.db.exec(`DELETE FROM ${t}`);
    this.store.db.exec('VACUUM');
  }
}
