import { addDays } from '../../core/time.ts';
import { startDate, type Segment, type TripFacts } from './analysis.ts';

export interface ChecklistItem {
  autoKey: string;
  title: string;
  category: string;
  dueDate: string | null;
}

/**
 * A sensible preparation list for this trip. It never claims anything about visas or entry rules: it only tells you to check
 * the official source. Dates are before departure, but never in the past.
 */
export function checklistFor(trip: TripFacts, segments: Segment[], todayDate: string): ChecklistItem[] {
  const out: ChecklistItem[] = [];
  const start = trip.start_date;
  const due = (daysBefore: number): string | null => {
    if (!start) return null;
    const d = addDays(start, -daysBefore);
    return d < todayDate ? (todayDate < start ? todayDate : null) : d;
  };
  const add = (autoKey: string, title: string, category: string, daysBefore: number | null): void => void out.push({ autoKey, title, category, dueDate: daysBefore === null ? null : due(daysBefore) });
  const live = segments.filter((s) => s.status !== 'cancelled');
  const flights = live.filter((s) => s.kind === 'flight');

  add('bookings', 'Check every booking is confirmed and the confirmations are saved in one place', 'bookings', 14);
  if (trip.international) {
    add('passport', 'Check your passport is valid for the whole trip (many countries want 6 months beyond your return)', 'documents', 60);
    add('entry', `Check the official entry rules for ${trip.destination ?? 'your destination'} (visa, forms, health requirements) on the government website`, 'documents', 45);
    add('insurance', 'Decide on travel and medical insurance', 'documents', 30);
    add('phone', 'Sort out phone service abroad (roaming plan or eSIM)', 'communication', 7);
    add('payments', 'Plan how you will pay abroad (cards, some local cash) and tell your card issuer if they ask you to', 'money', 7);
  }
  const clip = (d: string, onOrBefore: string): string | null => (d < todayDate ? (todayDate <= onOrBefore ? todayDate : null) : d);
  for (const f of flights) out.push({ autoKey: `checkin:${f.id}`, title: `Check in online for ${f.title} (usually opens 24 hours before)`, category: 'flights', dueDate: clip(addDays(startDate(f), -1), startDate(f)) });
  if (flights.length) add('baggage', 'Check baggage allowances and any liquid or battery rules', 'flights', 7);
  for (const s of live.filter((x) => x.kind === 'lodging')) add(`address:${s.id}`, `Save the address and check-in instructions for ${s.title}`, 'lodging', 3);
  add('home', 'Arrange the house: mail, packages, plants, pets, lights', 'home', 7);
  add('offline', 'Save key documents and maps so they work without a signal', 'documents', 3);
  add('pack', 'Pack, and charge devices', 'packing', 2);
  return out;
}
