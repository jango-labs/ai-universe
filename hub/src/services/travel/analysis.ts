import { addDays, formatLocal, localDate, tzOffsetMinutes } from '../../core/time.ts';

export type SegKind = 'flight' | 'lodging' | 'ground' | 'activity' | 'other';

export interface Segment {
  id: string;
  kind: SegKind;
  title: string;
  start_local: string;
  start_tz: string;
  end_local: string | null;
  end_tz: string | null;
  start_utc: string;
  end_utc: string | null;
  from_place: string | null;
  to_place: string | null;
  carrier: string | null;
  number: string | null;
  confirmation: string | null;
  status: 'planned' | 'booked' | 'cancelled';
  notes: string | null;
}

export interface TripFacts {
  id: string;
  name: string;
  status: string;
  start_date: string | null;
  end_date: string | null;
  destination: string | null;
  international: boolean;
}

export interface TravelPrefs {
  homeAirport: string | null;
  minConnectionMin: number;
  homeTz: string;
  passportExpiry: string | null;
}

export interface DocFacts { id: string; name: string; kind: string; expires_on: string | null }

export type Severity = 'problem' | 'warn' | 'info';
export interface Issue {
  code: string;
  severity: Severity;
  message: string;
  segmentIds?: string[];
}

const same = (a: string | null, b: string | null): boolean => Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());
const live = (s: Segment): boolean => s.status !== 'cancelled';
const SEV: Record<Severity, number> = { problem: 0, warn: 1, info: 2 };
const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Local date a segment starts / ends on, in its own timezone. */
export const startDate = (s: Segment): string => s.start_local.slice(0, 10);
export const endDate = (s: Segment): string => (s.end_local ?? s.start_local).slice(0, 10);

function ranges(dates: string[]): string {
  const out: string[] = [];
  let i = 0;
  while (i < dates.length) {
    let j = i;
    while (j + 1 < dates.length && addDays(dates[j]!, 1) === dates[j + 1]) j++;
    out.push(i === j ? dates[i]! : `${dates[i]} to ${dates[j]}`);
    i = j + 1;
  }
  return out.join(', ');
}

/** Everything that looks wrong or worth knowing about a trip. Pure: same input, same answer. */
export function analyzeTrip(trip: TripFacts, all: Segment[], prefs: TravelPrefs, docs: DocFacts[], todayDate: string): Issue[] {
  const issues: Issue[] = [];
  const segs = all.filter(live).sort((a, b) => a.start_utc.localeCompare(b.start_utc));
  const add = (code: string, severity: Severity, message: string, segmentIds?: string[]): void => void issues.push({ code, severity, message, ...(segmentIds ? { segmentIds } : {}) });

  if (!segs.length) add('empty', 'info', 'No flights, stays or plans have been added to this trip yet.');

  // Parts that run into each other (a stay is allowed to span other things).
  const timed = segs.filter((s) => s.kind !== 'lodging' && s.end_utc);
  for (let i = 0; i < timed.length; i++) {
    for (let j = i + 1; j < timed.length; j++) {
      const a = timed[i]!, b = timed[j]!;
      if (b.start_utc >= a.end_utc!) break;
      const hard = a.kind !== 'activity' || b.kind !== 'activity';
      add('overlap', hard ? 'problem' : 'warn', `"${a.title}" and "${b.title}" overlap in time.`, [a.id, b.id]);
    }
  }

  // Flights in order: do they connect, and is there enough time?
  const flights = segs.filter((s) => s.kind === 'flight' && s.end_utc);
  for (let i = 0; i + 1 < flights.length; i++) {
    const a = flights[i]!, b = flights[i + 1]!;
    const gapMin = (Date.parse(b.start_utc) - Date.parse(a.end_utc!)) / 60_000;
    if (gapMin < 0) continue; // already reported as an overlap
    if (gapMin <= 24 * 60) {
      if (a.to_place && b.from_place && !same(a.to_place, b.from_place)) add('disconnected', 'warn', `"${a.title}" lands at ${a.to_place}, but "${b.title}" leaves from ${b.from_place}.`, [a.id, b.id]);
      else if (gapMin < prefs.minConnectionMin) add('tight_connection', 'problem', `Only ${plural(Math.round(gapMin), 'minute')} between landing for "${a.title}" and departing for "${b.title}". Your minimum is ${prefs.minConnectionMin}.`, [a.id, b.id]);
      else if (gapMin > 12 * 60) add('long_layover', 'info', `A layover of about ${Math.round(gapMin / 60)} hours between "${a.title}" and "${b.title}".`, [a.id, b.id]);
    }
  }

  // Parts that fall outside the trip's own dates.
  if (trip.start_date && trip.end_date) {
    for (const s of segs) {
      if (startDate(s) < addDays(trip.start_date, -1) || startDate(s) > addDays(trip.end_date, 1)) add('outside_dates', 'warn', `"${s.title}" is on ${startDate(s)}, outside the trip dates (${trip.start_date} to ${trip.end_date}).`, [s.id]);
    }
    // Nights with nowhere to sleep.
    const stays = segs.filter((s) => s.kind === 'lodging');
    const nights: string[] = [];
    for (let d = trip.start_date; d < trip.end_date; d = addDays(d, 1)) nights.push(d);
    if (nights.length && !stays.length) {
      add('no_lodging', trip.status === 'booked' || trip.status === 'active' ? 'warn' : 'info', `No place to stay has been added for the ${plural(nights.length, 'night')} of this trip.`);
    } else if (stays.length) {
      // A night spent in transit (an overnight flight or train) needs no bed.
      const transit = segs.filter((s) => (s.kind === 'flight' || s.kind === 'ground') && s.end_local);
      const uncovered = nights.filter((n) => !stays.some((s) => startDate(s) <= n && n < endDate(s)) && !transit.some((s) => startDate(s) <= n && endDate(s) > n));
      if (uncovered.length) add('lodging_gap', 'warn', `No place to stay is listed for ${plural(uncovered.length, 'night')}: ${ranges(uncovered)}.`);
      for (const s of stays) if (!s.end_local) add('lodging_no_checkout', 'warn', `"${s.title}" has no check-out date.`, [s.id]);
    }
  }

  // Only one way listed.
  const ground = segs.filter((s) => s.kind === 'ground');
  if (flights.length === 1 && !ground.length && trip.start_date && trip.end_date && trip.start_date < trip.end_date) {
    add('no_return', 'warn', `Only one flight is listed ("${flights[0]!.title}"). There is no flight or transport home yet.`, [flights[0]!.id]);
  }

  // Getting home.
  if (prefs.homeAirport && flights.length) {
    const last = flights[flights.length - 1]!;
    if (last.to_place && !same(last.to_place, prefs.homeAirport) && !last.to_place.toLowerCase().includes(prefs.homeAirport.toLowerCase())) add('not_home', 'info', `The last flight ends at ${last.to_place}, not your home airport (${prefs.homeAirport}).`, [last.id]);
  }

  // Time-zone shock: the first flight that moves you 3 or more hours.
  for (const f of flights) {
    if (f.end_tz && f.end_utc) {
      const shift = (tzOffsetMinutes(f.end_utc, f.end_tz) - tzOffsetMinutes(f.start_utc, f.start_tz)) / 60;
      if (Math.abs(shift) >= 3) { add('time_shift', 'info', `"${f.title}" moves you ${Math.abs(shift)} hours ${shift > 0 ? 'ahead' : 'behind'}; expect jet lag and keep the first day light.`, [f.id]); break; }
    }
  }

  // Documents that must be valid for the whole trip.
  const end = trip.end_date;
  if (trip.international && end) {
    if (!prefs.passportExpiry) add('passport_unknown', 'info', 'This is an international trip and no passport expiry date is saved. Add it in Travel settings so the Hub can check it.');
    else if (prefs.passportExpiry < end) add('passport_expired', 'problem', `Your passport expires on ${prefs.passportExpiry}, before this trip ends (${end}).`);
    else if (prefs.passportExpiry < addDays(end, 183)) add('passport_short', 'warn', `Your passport expires on ${prefs.passportExpiry}, less than 6 months after the trip ends. Many countries require 6 months of validity; check the destination's official rules.`);
  }
  if (end) {
    for (const d of docs) {
      if (d.kind === 'passport') continue;
      if (d.expires_on && d.expires_on < end) add('document_expires', 'problem', `"${d.name}" expires on ${d.expires_on}, before the trip ends (${end}).`);
    }
  }

  // Bookings not yet confirmed close to departure.
  if (trip.start_date && trip.status !== 'idea' && trip.start_date >= todayDate && trip.start_date <= addDays(todayDate, 14)) {
    for (const s of segs) {
      if ((s.kind === 'flight' || s.kind === 'lodging') && s.status === 'planned') add('not_booked', 'warn', `"${s.title}" is still marked as planned, not booked, and the trip starts ${trip.start_date}.`, [s.id]);
    }
  }
  for (const s of segs) if (s.end_utc && s.end_utc <= s.start_utc) add('bad_times', 'problem', `"${s.title}" ends before it starts. Check the times and time zones.`, [s.id]);

  return issues.sort((a, b) => SEV[a.severity] - SEV[b.severity]);
}

export interface DayPlan {
  date: string;
  label: string;
  items: { id: string; kind: SegKind; title: string; time: string | null; detail: string | null; status: string }[];
  sleepingAt: string | null;
}

const hhmm = (local: string): string => local.slice(11, 16);
const clock12 = (t: string): string => { const [h, m] = t.split(':').map(Number) as [number, number]; return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

/** The trip laid out day by day, each time shown in the place it happens. */
export function buildDays(trip: TripFacts, all: Segment[]): DayPlan[] {
  const segs = all.filter(live).sort((a, b) => a.start_utc.localeCompare(b.start_utc));
  const dates = new Set<string>();
  if (trip.start_date && trip.end_date) for (let d = trip.start_date; d <= trip.end_date; d = addDays(d, 1)) dates.add(d);
  for (const s of segs) { dates.add(startDate(s)); if (s.kind === 'lodging') dates.add(endDate(s)); }
  const stays = segs.filter((s) => s.kind === 'lodging');
  return [...dates].sort().map((date) => {
    const items: DayPlan['items'] = [];
    for (const s of segs) {
      if (s.kind === 'lodging') {
        if (startDate(s) === date) items.push({ id: s.id, kind: s.kind, title: `Check in: ${s.title}`, time: hhmm(s.start_local), detail: s.to_place ?? s.from_place, status: s.status });
        else if (s.end_local && endDate(s) === date) items.push({ id: s.id, kind: s.kind, title: `Check out: ${s.title}`, time: hhmm(s.end_local), detail: null, status: s.status });
        continue;
      }
      if (startDate(s) !== date) continue;
      const route = s.from_place || s.to_place ? [s.from_place, s.to_place].filter(Boolean).join(' → ') : null;
      const who = [s.carrier, s.number].filter(Boolean).join(' ');
      const arrive = s.end_local && s.end_tz ? `arrives ${endDate(s) === date ? '' : `${endDate(s)} `}${clock12(hhmm(s.end_local))}` : null;
      items.push({ id: s.id, kind: s.kind, title: s.title, time: hhmm(s.start_local), detail: [who, route, arrive].filter(Boolean).join(' · ') || null, status: s.status });
    }
    const sleeping = stays.find((s) => startDate(s) <= date && date < endDate(s));
    return { date, label: formatLocal(`${date}T12:00:00Z`, 'UTC').split(',')[0]!.concat(`, ${date}`), items, sleepingAt: sleeping ? sleeping.title : null };
  });
}

/** localDate re-exported for callers that group by the owner's own day. */
export { localDate };
