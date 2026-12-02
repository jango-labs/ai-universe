/** Plain statistics. No medical judgement lives here: only "how does this period compare with the person's own usual?" */

export const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
/** Median absolute deviation, scaled to be comparable to a standard deviation. */
export const mad = (xs: number[]): number => 1.4826 * median(xs.map((x) => Math.abs(x - median(xs))));

export interface DayValue { date: string; value: number }

export interface Comparison {
  recentDays: number;
  baselineDays: number;
  recentMean: number | null;
  baselineMean: number | null;
  delta: number | null;
  deltaPct: number | null;
  /** True only when there is enough data AND the change is larger than this person's own day-to-day variation. */
  unusual: boolean;
  enough: boolean;
  direction: 'higher' | 'lower' | 'steady' | null;
}

const addDays = (d: string, n: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

/**
 * Last `recent` days against the `baseline` days before them. "Unusual" needs at least 4 recent and 14 baseline days
 * and a change bigger than 2 typical day-to-day variations (and a small absolute floor), so ordinary noise is not flagged.
 */
export function compare(values: DayValue[], endDate: string, recent = 7, baseline = 28, floor = 0): Comparison {
  const rStart = addDays(endDate, -(recent - 1));
  const bStart = addDays(rStart, -baseline);
  const r = values.filter((v) => v.date >= rStart && v.date <= endDate).map((v) => v.value);
  const b = values.filter((v) => v.date >= bStart && v.date < rStart).map((v) => v.value);
  const enough = r.length >= 4 && b.length >= 14;
  const out: Comparison = { recentDays: r.length, baselineDays: b.length, recentMean: r.length ? mean(r) : null, baselineMean: b.length ? mean(b) : null, delta: null, deltaPct: null, unusual: false, enough, direction: null };
  if (out.recentMean === null || out.baselineMean === null) return out;
  out.delta = out.recentMean - out.baselineMean;
  out.deltaPct = out.baselineMean !== 0 ? (out.delta / Math.abs(out.baselineMean)) * 100 : null;
  const spread = Math.max(mad(b), 1e-9);
  const big = Math.abs(out.delta) > 2 * spread && Math.abs(out.delta) >= floor;
  out.unusual = enough && big;
  out.direction = Math.abs(out.delta) < Math.max(floor / 2, spread * 0.5) ? 'steady' : out.delta > 0 ? 'higher' : 'lower';
  return out;
}

export function trend(values: DayValue[]): { n: number; first: number | null; latest: number | null; min: number | null; max: number | null; mean: number | null; slopePerWeek: number | null } {
  if (!values.length) return { n: 0, first: null, latest: null, min: null, max: null, mean: null, slopePerWeek: null };
  const xs = values.map((v) => Date.parse(`${v.date}T00:00:00Z`) / 86400_000);
  const ys = values.map((v) => v.value);
  let slope: number | null = null;
  if (values.length >= 3) {
    const mx = mean(xs), my = mean(ys);
    const den = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
    if (den > 0) slope = (xs.reduce((a, x, i) => a + (x - mx) * (ys[i]! - my), 0) / den) * 7;
  }
  return { n: values.length, first: ys[0]!, latest: ys[ys.length - 1]!, min: Math.min(...ys), max: Math.max(...ys), mean: mean(ys), slopePerWeek: slope };
}
