/** Time helpers. Everything is stored as UTC ISO strings plus the IANA timezone the person meant. */

function offsetMs(utcMs: number, tz: string): number {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(utcMs))) if (part.type !== 'literal') p[part.type] = Number(part.value);
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - Math.floor(utcMs / 1000) * 1000;
}

export function assertTimezone(tz: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    throw new Error(`Unknown timezone "${tz}". Use an IANA name like America/New_York.`);
  }
}

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;
const ABS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Wall-clock time in a timezone -> UTC. DST-safe: a skipped hour moves forward, a repeated hour takes the first. */
export function localToUtc(local: string, tz: string): string {
  assertTimezone(tz);
  const m = LOCAL_RE.exec(local);
  if (!m) throw new Error(`Bad date/time "${local}". Use YYYY-MM-DDTHH:MM.`);
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4] ?? '00', m[5] ?? '00', m[6] ?? '00'].map(Number) as [number, number, number, number, number, number];
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  // Try the UTC offset in force a day before and a day after; keep the candidates that really map back to this wall time.
  const before = wall - offsetMs(wall - 86400_000, tz);
  const after = wall - offsetMs(wall + 86400_000, tz);
  const valid = [before, after].filter((c) => c + offsetMs(c, tz) === wall);
  // Repeated hour (clocks go back): two valid answers, take the first. Skipped hour (clocks go forward): none, so
  // use the old offset, which lands the time just after the gap.
  const pick = valid.length ? Math.min(...valid) : before;
  return new Date(pick).toISOString();
}

/** Accept either an absolute instant (Z or +hh:mm) or a local wall time + timezone. */
export function parseWhen(input: string, tz: string): string {
  if (ABS_RE.test(input)) {
    const t = Date.parse(input);
    if (Number.isNaN(t)) throw new Error(`Bad date/time "${input}".`);
    return new Date(t).toISOString();
  }
  return localToUtc(input, tz);
}

export function formatLocal(utcIso: string, tz: string, opts: { allDay?: boolean } = {}): string {
  const d = new Date(utcIso);
  const date = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' }).format(d);
  if (opts.allDay) return `${date} (all day)`;
  const time = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(d);
  return `${date}, ${time}`;
}

export function formatRange(startUtc: string, endUtc: string, tz: string): string {
  const s = formatLocal(startUtc, tz);
  const sameDay = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(startUtc)) === new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(endUtc));
  const e = sameDay
    ? new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(endUtc))
    : formatLocal(endUtc, tz);
  return `${s} – ${e} (${tz})`;
}

/** UTC offset (in minutes, east positive) a timezone has at a given instant. */
export function tzOffsetMinutes(utcIso: string, tz: string): number {
  assertTimezone(tz);
  return Math.round(offsetMs(Date.parse(utcIso), tz) / 60_000);
}

/** The local calendar date (YYYY-MM-DD) of an instant in a timezone. */
export function localDate(utcIso: string, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(utcIso));
}

/** Add whole days to a YYYY-MM-DD date. */
export function addDays(date: string, days: number): string {
  const t = Date.parse(`${date}T00:00:00Z`) + days * 86400_000;
  return new Date(t).toISOString().slice(0, 10);
}
