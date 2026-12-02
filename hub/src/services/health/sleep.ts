import type { SleepStage } from './metrics.ts';
import { stampOf, isoOf } from './dates.ts';

export interface Segment { stage: SleepStage; startMs: number; endMs: number; offsetMin: number; source: string }

export interface Night {
  date: string;
  bedStart: string | null;
  wakeEnd: string | null;
  inBedMin: number;
  asleepMin: number;
  coreMin: number;
  deepMin: number;
  remMin: number;
  awakeMin: number;
  napMin: number;
  segments: number;
  staged: boolean;
}

type Iv = [number, number];

function union(ivs: Iv[]): Iv[] {
  const s = ivs.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Iv[] = [];
  for (const iv of s) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
    else out.push([iv[0], iv[1]]);
  }
  return out;
}
const minutes = (ivs: Iv[]): number => Math.round(ivs.reduce((n, [a, b]) => n + (b - a), 0) / 60000);

function subtract(a: Iv[], b: Iv[]): Iv[] {
  const out: Iv[] = [];
  for (const [s, e] of a) {
    let cur = s;
    for (const [bs, be] of b) {
      if (be <= cur || bs >= e) continue;
      if (bs > cur) out.push([cur, bs]);
      cur = Math.max(cur, be);
    }
    if (cur < e) out.push([cur, e]);
  }
  return out;
}

/**
 * Build nights from raw segments. A night belongs to the morning it ends (so a night starting at 23:00 on the 1st is "the 2nd").
 * Several devices overlap, so each stage is the union of its intervals. Short daytime sleep is counted as a nap, not a night.
 */
export function assembleNights(segments: Segment[]): Night[] {
  const byNight = new Map<string, Segment[]>();
  const naps = new Map<string, number>();
  for (const s of segments) {
    const st = stampOf(s.startMs, s.offsetMin);
    const durMin = (s.endMs - s.startMs) / 60000;
    const asleepish = s.stage !== 'in_bed' && s.stage !== 'awake';
    if (asleepish && st.localHour >= 10 && st.localHour < 18 && durMin < 180) {
      const d = stampOf(s.startMs, s.offsetMin).localDate;
      naps.set(d, (naps.get(d) ?? 0) + durMin);
      continue;
    }
    // shift 12 hours so a night that crosses midnight lands on the morning date
    const key = stampOf(s.startMs + 12 * 3600_000, s.offsetMin).localDate;
    const list = byNight.get(key) ?? [];
    list.push(s);
    byNight.set(key, list);
  }
  const nights: Night[] = [];
  for (const [date, segs] of byNight) {
    const of = (stages: SleepStage[]): Iv[] => union(segs.filter((s) => stages.includes(s.stage)).map((s) => [s.startMs, s.endMs] as Iv));
    const core = of(['core']), deep = of(['deep']), rem = of(['rem']);
    const asleepAll = union([...of(['asleep']), ...core, ...deep, ...rem]);
    const awakeAll = of(['awake']);
    const inBed = of(['in_bed']);
    const all = union([...inBed, ...asleepAll, ...awakeAll]);
    if (!asleepAll.length && !inBed.length) continue;
    const asleep = asleepAll;
    const bedSpan = inBed.length ? inBed : all;
    nights.push({
      date,
      bedStart: bedSpan.length ? isoOf(bedSpan[0]![0]) : null,
      wakeEnd: bedSpan.length ? isoOf(bedSpan[bedSpan.length - 1]![1]) : null,
      inBedMin: minutes(inBed.length ? inBed : all),
      asleepMin: minutes(asleep),
      coreMin: minutes(core), deepMin: minutes(deep), remMin: minutes(rem),
      awakeMin: minutes(subtract(awakeAll, asleep)),
      napMin: Math.round(naps.get(date) ?? 0),
      segments: segs.length,
      staged: core.length + deep.length + rem.length > 0,
    });
  }
  // naps on days with no night at all still matter to nobody; they are dropped
  return nights.sort((a, b) => a.date.localeCompare(b.date));
}
