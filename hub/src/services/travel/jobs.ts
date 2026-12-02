import type { App } from '../../app.ts';
import { formatLocal } from '../../core/time.ts';

const HOUR = 3600_000;

/**
 * Trip watching. Runs hourly and only ever sends notifications (which respect your quiet hours and daily limits);
 * it never changes a trip, your calendar, or your tasks. Each message is sent once per situation.
 */
export async function travelSweep(app: App): Promise<{ sent: number }> {
  const tv = app.travel;
  const now = app.clock.now();
  const nowIso = now.toISOString();
  let sent = 0;
  const tell = async (n: Parameters<App['notify']['request']>[0]): Promise<void> => { const r = await app.notify.request(n); if (r.id) sent++; };

  tv.advanceStatuses();
  const today = tv.today();

  for (const t of tv.listTrips()) {
    if (!t.start_date || !t.end_date || t.status === 'idea') continue;
    const daysTo = Math.round((Date.parse(t.start_date) - Date.parse(today)) / 86400_000);
    const segs = tv.segments(t.id).filter((s) => s.status !== 'cancelled');
    const buffer = (t.international ? app.context.value<number>('travel', 'airport_buffer_international_min') : app.context.value<number>('travel', 'airport_buffer_domestic_min')) ?? (t.international ? 180 : 120);

    for (const f of segs.filter((s) => s.kind === 'flight')) {
      const untilMs = Date.parse(f.start_utc) - now.getTime();
      if (untilMs > 0 && untilMs <= 26 * HOUR && untilMs >= 20 * HOUR) {
        await tell({ agent: 'travel', level: 'important', eventType: 'trip_checkin', title: `Check-in opens soon: ${f.title}`, body: `Online check-in for ${f.title} (${formatLocal(f.start_utc, f.start_tz)}) usually opens about 24 hours before. Check with the airline.`, dedupeKey: `trip:checkin:${f.id}`, stateHash: f.start_utc, relatedRef: `trip:${t.id}` });
      }
      if (untilMs > 0 && untilMs <= 7 * HOUR) {
        const by = new Date(Date.parse(f.start_utc) - buffer * 60_000).toISOString();
        await tell({ agent: 'travel', level: 'important', eventType: 'trip_departure', title: `Today: ${f.title}`, body: `Departs ${formatLocal(f.start_utc, f.start_tz)}. Plan to be at the airport by ${formatLocal(by, f.start_tz)}.`, dedupeKey: `trip:depart:${f.id}`, stateHash: f.start_utc, relatedRef: `trip:${t.id}` });
      }
    }

    if (daysTo >= 0 && daysTo <= 3 && ['booked', 'planning'].includes(t.status)) {
      for (const i of tv.issues(t.id).filter((x) => x.severity !== 'info')) {
        await tell({ agent: 'travel', level: 'important', eventType: 'trip_problem', title: `Check your trip: ${t.name}`, body: i.message, dedupeKey: `trip:problem:${t.id}:${i.code}:${(i.segmentIds ?? []).join(',')}`, stateHash: i.message, relatedRef: `trip:${t.id}` });
      }
    }

    if ([14, 7, 2].includes(daysTo) && t.status !== 'idea') {
      const left = (app.db.prepare('SELECT COUNT(*) AS n FROM trip_checklist WHERE trip_id = ? AND done = 0').get(t.id) as { n: number }).n;
      const total = (app.db.prepare('SELECT COUNT(*) AS n FROM trip_checklist WHERE trip_id = ?').get(t.id) as { n: number }).n;
      await tell({
        agent: 'travel', level: 'routine', eventType: 'trip_prep', title: `${t.name} starts in ${daysTo} days`,
        body: total ? `${left} preparation item${left === 1 ? '' : 's'} left.` : 'You have no preparation checklist yet. Open the trip and add the standard one.',
        dedupeKey: `trip:prep:${t.id}:${daysTo}`, stateHash: String(left), relatedRef: `trip:${t.id}`,
      });
    }
  }

  // Documents running out (passport, visa, insurance): a gentle heads-up at 90 days, then again inside 30.
  // (Files that belong to a Personal Admin record are watched by that agent, so there is one reminder, not two.)
  for (const d of app.documents.expiring(90, today).filter((x) => !x.record_id && ['passport', 'visa', 'ticket', 'confirmation', 'insurance', 'id', 'other'].includes(x.kind))) {
    const bucket = d.expires_on! < today ? 'expired' : d.expires_on! <= new Date(Date.parse(today) + 30 * 86400_000).toISOString().slice(0, 10) ? '30' : '90';
    await tell({ agent: 'travel', level: 'routine', eventType: 'document_expiring', title: bucket === 'expired' ? `Expired: ${d.name}` : `Expiring soon: ${d.name}`, body: `${d.name} ${bucket === 'expired' ? 'expired on' : 'expires on'} ${d.expires_on}.`, dedupeKey: `doc:expiring:${d.id}:${bucket}`, stateHash: bucket });
  }
  void nowIso;
  return { sent };
}

export function registerTravelJobs(app: App): void {
  app.scheduler.register({ name: 'travel_sweep', schedule: { kind: 'interval', everyMs: HOUR }, run: async () => void (await travelSweep(app)) });
}
