import { localToUtc } from '../../core/time.ts';
import { titleMatchesKeywords } from '../calendar/service.ts';
import type { MessageRef } from './types.ts';

export type SignalKind = 'appointment' | 'deadline' | 'action_item' | 'bill_renewal' | 'confirmation' | 'other';

export interface Signal {
  kind: SignalKind;
  subtype?: 'travel' | 'reservation';
  title: string;
  /** YYYY-MM-DD in the owner's timezone. */
  date: string | null;
  /** HH:MM (24h) */
  time: string | null;
  endTime: string | null;
  place: string | null;
  confidence: number;
  /** A short quote from the message that supports this signal. Required, so a signal can always be checked. */
  evidence: string;
  by: 'rules' | 'model';
}

const MONTHS: Record<string, number> = { jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12 };
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const pad = (n: number): string => String(n).padStart(2, '0');

function validDate(y: number, m: number, d: number): boolean {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** The year to use when a message says "Oct 14" with no year: the soonest such date on or after the message date. */
function inferYear(m: number, d: number, ref: Date): number {
  const y = ref.getUTCFullYear();
  const cand = Date.UTC(y, m - 1, d);
  return cand >= ref.getTime() - 3 * 86400_000 ? y : y + 1;
}

export function findDate(sentence: string, ref: Date): string | null {
  let m = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(sentence);
  if (m && validDate(+m[1]!, +m[2]!, +m[3]!)) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?\b/i.exec(sentence);
  if (m) {
    const mo = MONTHS[m[1]!.toLowerCase()]!;
    const d = +m[2]!;
    const y = m[3] ? +m[3] : inferYear(mo, d, ref);
    if (validDate(y, mo, d)) return `${y}-${pad(mo)}-${pad(d)}`;
  }
  m = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?(?:,?\s+(20\d{2}))?\b/i.exec(sentence);
  if (m) {
    const mo = MONTHS[m[2]!.toLowerCase()]!;
    const d = +m[1]!;
    const y = m[3] ? +m[3] : inferYear(mo, d, ref);
    if (validDate(y, mo, d)) return `${y}-${pad(mo)}-${pad(d)}`;
  }
  m = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/.exec(sentence);
  if (m) {
    const mo = +m[1]!;
    const d = +m[2]!;
    const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : inferYear(mo, d, ref);
    if (validDate(y, mo, d)) return `${y}-${pad(mo)}-${pad(d)}`;
  }
  m = new RegExp(`\\b(?:this |next |on )?(${WEEKDAYS.join('|')})\\b`, 'i').exec(sentence);
  if (m) {
    const want = WEEKDAYS.indexOf(m[1]!.toLowerCase());
    const base = new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate()));
    let add = (want - base.getUTCDay() + 7) % 7;
    if (add === 0) add = 7;
    const t = new Date(base.getTime() + add * 86400_000);
    return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
  }
  return null;
}

export function findTimes(sentence: string): { time: string | null; endTime: string | null } {
  const to24 = (h: number, mi: number, ap?: string): string | null => {
    if (ap) { const a = ap.toLowerCase().replace(/\./g, ''); if (a === 'pm' && h < 12) h += 12; if (a === 'am' && h === 12) h = 0; }
    return h < 24 && mi < 60 ? `${pad(h)}:${pad(mi)}` : null;
  };
  const range = /\b(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?\s*(?:-|–|to|until)\s*(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)\b/i.exec(sentence);
  if (range) {
    const ap2 = range[6]!;
    const ap1 = range[3] ?? ap2;
    return { time: to24(+range[1]!, +(range[2] ?? 0), ap1), endTime: to24(+range[4]!, +(range[5] ?? 0), ap2) };
  }
  let m = /\b(\d{1,2}):(\d{2})\s*([ap]\.?m\.?)\b/i.exec(sentence) ?? /\b(\d{1,2})()\s*([ap]\.?m\.?)\b/i.exec(sentence);
  if (m) return { time: to24(+m[1]!, +(m[2] || 0), m[3]), endTime: null };
  m = /\b([01]?\d|2[0-3]):([0-5]\d)\b(?!\s*[ap]\.?m)/i.exec(sentence);
  if (m) return { time: to24(+m[1]!, +m[2]!), endTime: null };
  if (/\bat noon\b/i.test(sentence)) return { time: '12:00', endTime: null };
  return { time: null, endTime: null };
}

const KW = {
  appointment: /\b(appointment|consultation|check-?up|cleaning|visit|session|booked|scheduled for|see you on)\b/i,
  appointmentCue: /\b(confirm(?:ed|ation)?|reminder|scheduled|booked|your (?:appointment|visit)|see you)\b/i,
  reservation: /\b(reservation|table for|booking (?:is )?confirmed|your table)\b/i,
  travel: /\b(flight|itinerary|boarding|e-?ticket|departure|arrival|hotel|check-?in|check-?out|rental car|train)\b/i,
  bill: /\b(amount due|payment due|invoice|statement|renewal|renews? on|auto-?renew|bill is ready|balance due|premium)\b/i,
  deadline: /\b(deadline|due (?:by|on|date)|respond by|reply by|rsvp by|expires?|no later than|must be (?:received|submitted|returned)|last day|final notice|submit by)\b/i,
  action: /\b(action required|please (?:review|sign|complete|submit|confirm|respond|reply|call|schedule|update|pay|renew)|you need to|you must|don'?t forget to|to-?do)\b/i,
};

const clean = (s: string): string => s.replace(/^\s*(?:re|fwd?|fw)\s*:\s*/i, '').replace(/\s+/g, ' ').trim();

const ABBREV = /\b(Dr|Mr|Mrs|Ms|Prof|St|Jr|Sr|vs|No|Inc|Ltd|Co|a\.m|p\.m|Mt|Ave|Blvd)\./g;
function sentences(text: string): string[] {
  // "Dr. Chen" is not the end of a sentence.
  const guarded = text.replace(ABBREV, (m) => m.slice(0, -1) + '\u0002');
  return guarded.split(/(?<=[.!?])\s+|\n+/).map((s) => s.replace(/\u0002/g, '.').trim()).filter((s) => s.length >= 6 && s.length <= 400);
}

function placeIn(s: string): string | null {
  const m = /\b(?:at|in|location:|where:)\s+([A-Z][\w'’.&-]*(?:\s+[A-Z0-9][\w'’.&-]*){0,5})/.exec(s);
  return m && !/^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December)/.test(m[1]!) ? m[1]!.slice(0, 80) : null;
}

export interface ExtractInput {
  subject: string;
  fromName: string;
  from: string;
  text: string;
  /** When the message was sent. Relative dates ("Tuesday", "Oct 14") are read from here. */
  sentAt: Date;
  trusted: boolean;
  healthKeywords: string[];
  healthTitle: string;
}

/**
 * Simple, predictable rules. They find appointments, deadlines, action items, and label bills/travel/reservations.
 * Health-related messages are shown only as the generic health title (the details never become a title).
 */
export function extractRules(inp: ExtractInput): Signal[] {
  const out: Signal[] = [];
  const subj = clean(inp.subject);
  const isHealth = titleMatchesKeywords(`${subj} ${inp.fromName} ${inp.from.split('@')[0] ?? ''}`, inp.healthKeywords) || titleMatchesKeywords(inp.text.slice(0, 600), inp.healthKeywords);
  const seen = new Set<string>();
  const push = (s: Omit<Signal, 'by' | 'confidence'> & { confidence?: number }): void => {
    const key = `${s.kind}|${s.subtype ?? ''}|${s.date ?? ''}|${s.time ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    let conf = s.confidence ?? 0.5;
    if (s.date) conf += 0.15;
    if (s.time) conf += 0.1;
    if (inp.trusted) conf += 0.1;
    out.push({ ...s, title: s.title.slice(0, 120), evidence: s.evidence.slice(0, 200), confidence: Math.min(0.95, Math.round(conf * 100) / 100), by: 'rules' });
  };
  const lines = sentences(`${subj}. ${inp.text}`);
  for (const line of lines) {
    const date = findDate(line, inp.sentAt);
    const { time, endTime } = findTimes(line);
    const sentenceOrSubject = `${line} ${subj}`;
    let kind: SignalKind | null = null;
    let subtype: Signal['subtype'];
    if (KW.reservation.test(sentenceOrSubject)) { kind = 'confirmation'; subtype = 'reservation'; }
    else if (KW.travel.test(line) && (date || KW.appointmentCue.test(line))) { kind = 'confirmation'; subtype = 'travel'; }
    else if (KW.appointment.test(line) && (date || time) && (KW.appointmentCue.test(sentenceOrSubject) || date)) kind = 'appointment';
    else if (KW.bill.test(line) && (date || /\$\s?\d/.test(line))) kind = 'bill_renewal';
    else if (KW.deadline.test(line) && date) kind = 'deadline';
    else if (KW.action.test(line)) kind = date && /\b(by|before|until|no later than)\b/i.test(line) ? 'deadline' : 'action_item';
    if (!kind) continue;
    if ((kind === 'appointment' || kind === 'confirmation') && !date) continue;
    const title = isHealth ? inp.healthTitle : subj || line.slice(0, 80);
    push({ kind, subtype, title, date, time, endTime, place: isHealth ? null : placeIn(line), evidence: line, confidence: KW.deadline.test(line) || KW.appointmentCue.test(line) ? 0.55 : 0.45 });
  }
  // One thing mentioned twice in the same message (subject says "Oct 14", body says "Oct 14 at 2:00 PM") is ONE signal: keep the most complete.
  const groups = new Map<string, Signal[]>();
  for (const s of out) groups.set(`${s.kind}|${s.subtype ?? ''}|${s.date ?? ''}`, [...(groups.get(`${s.kind}|${s.subtype ?? ''}|${s.date ?? ''}`) ?? []), s]);
  const best: Signal[] = [];
  for (const [key, list] of groups) {
    if (!key.split('|')[2]) { best.push(...list); continue; }
    const timed = list.filter((x) => x.time);
    best.push(...(timed.length ? timed : [list[0]!]));
  }
  return out.filter((s) => best.includes(s));
}

/** One stable key for "the same thing seen twice" (for example the same appointment in Gmail and Yahoo). */
export function fingerprint(s: Pick<Signal, 'kind' | 'subtype' | 'date' | 'time' | 'title'>): string {
  const group = s.kind === 'appointment' || (s.kind === 'confirmation' && s.subtype === 'reservation') ? 'event' : s.kind;
  return `${group}|${s.date ?? ''}|${s.time ?? ''}`;
}

const tokens = (t: string): Set<string> => new Set(t.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !['the', 'your', 'for', 'and', 'with', 'confirmed', 'confirmation', 'reminder', 'appointment'].includes(w)));
export function sameThing(a: { kind: string; title: string }, b: { kind: string; title: string }): boolean {
  if (a.kind === 'appointment' || a.kind === 'confirmation') return true; // same day and time is enough
  const ta = tokens(a.title);
  const tb = tokens(b.title);
  if (ta.size === 0 || tb.size === 0) return false;
  let n = 0;
  for (const w of ta) if (tb.has(w)) n++;
  return n / Math.min(ta.size, tb.size) >= 0.4;
}

export function toUtcStart(date: string, time: string, tz: string): string {
  return localToUtc(`${date}T${time}`, tz);
}

export type { MessageRef };
