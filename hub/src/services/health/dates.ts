/** Dates from Apple Health and other apps, with the time zone each reading was taken in. */

export interface Stamp {
  ms: number;          // UTC
  offsetMin: number;   // the reader's offset from UTC when it happened
  localDate: string;   // YYYY-MM-DD in that offset
  localHour: number;
}

const APPLE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?$/;

function offsetOf(s: string | undefined): number | null {
  if (!s) return null;
  if (s === 'Z') return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(s)!;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

/** Offset of a named zone at an instant (used when a reading has no offset of its own). */
export function zoneOffsetMin(ms: number, tz: string): number {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(ms))) if (part.type !== 'literal') p[part.type] = Number(part.value);
  return Math.round((Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - Math.floor(ms / 1000) * 1000) / 60000);
}

export function stampOf(ms: number, offsetMin: number): Stamp {
  const local = new Date(ms + offsetMin * 60000);
  return { ms, offsetMin, localDate: local.toISOString().slice(0, 10), localHour: local.getUTCHours() };
}

/**
 * Accepts "2024-03-02 07:12:00 -0500" (Apple), ISO with Z or an offset, or a local time with no offset
 * (read in `fallbackTz`). Returns null when it cannot be understood.
 */
export function parseStamp(input: unknown, fallbackTz: string): Stamp | null {
  if (typeof input !== 'string') return null;
  const m = APPLE.exec(input.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0'].map(Number) as [number, number, number, number, number, number];
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  const off = offsetOf(m[7]);
  if (off !== null) return stampOf(wall - off * 60000, off);
  // no offset: the wall time is in the fallback zone
  let guess = wall - zoneOffsetMin(wall, fallbackTz) * 60000;
  guess = wall - zoneOffsetMin(guess, fallbackTz) * 60000;
  return stampOf(guess, zoneOffsetMin(guess, fallbackTz));
}

export function dateOnly(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(input);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

export const isoOf = (ms: number): string => new Date(ms).toISOString();
