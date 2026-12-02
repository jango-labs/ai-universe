import type { App } from '../../app.ts';
import { DOC_KINDS, MAX_DOC_BYTES, type DocKind } from '../../services/documents/service.ts';
import { auditOwner, json, type ApiContext } from './api.ts';

const bad = (c: ApiContext, msg: string, code = 400): boolean => json(c.res, code, { error: msg });
const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.slice(0, max) : '');
const ID = '[0-9a-f-]{36}';

const PREF_NAMES: Record<string, string> = {
  home_airport: 'Home airport', airport_buffer_domestic_min: 'Domestic minutes early', airport_buffer_international_min: 'International minutes early', min_connection_min: 'Shortest connection',
  passport_country: 'Passport country', passport_expiry: 'Passport expiry date', loyalty_programs: 'Loyalty programmes', preferences: 'Travel preferences',
};
/** "travel.passport_expiry: must be a date like ..." becomes "Passport expiry date: must be a date like ...". */
const plainPref = (msg: string): string => msg.replace(/^travel\.([a-z_]+):/, (_m, k: string) => `${PREF_NAMES[k] ?? k}:`);

/** What the owner has set for travel (passport details only ever shown to the owner). */
function travelPrefs(app: App): Record<string, unknown> {
  const v = (k: string): unknown => app.context.value('travel', k) ?? null;
  return {
    homeAirport: v('home_airport'), bufferDomesticMin: v('airport_buffer_domestic_min'), bufferInternationalMin: v('airport_buffer_international_min'), minConnectionMin: v('min_connection_min'),
    passportCountry: v('passport_country'), passportExpiry: v('passport_expiry'), loyaltyPrograms: v('loyalty_programs') ?? [], preferences: v('preferences') ?? [],
  };
}

/** Trips, documents and travel settings for the dashboard. Everything here is the owner acting directly; changes made by the assistant go through the Gateway instead. */
export async function handleTravelApi(app: App, c: ApiContext): Promise<boolean> {
  const { url, req, res } = c;
  const p = url.pathname;
  const m = req.method ?? 'GET';
  const tv = app.travel;

  if (m === 'GET' && p === '/api/travel') {
    const trips = tv.listTrips({ includeFinished: true }).map((t) => {
      const issues = tv.issues(t.id);
      return { ...tv.presentTrip(t), parts: tv.segments(t.id).filter((s) => s.status !== 'cancelled').length, problems: issues.filter((i) => i.severity === 'problem').length, warnings: issues.filter((i) => i.severity === 'warn').length };
    });
    return json(res, 200, {
      today: tv.today(), trips, nextUp: tv.nextUp(), prefs: travelPrefs(app), homeTimezone: tv.homeTz(),
      expiring: app.documents.expiring(180, tv.today()).map((d) => ({ id: d.id, name: d.name, kind: d.kind, expiresOn: d.expires_on })),
    });
  }

  const tm = new RegExp(`^/api/travel/trips/(${ID})$`).exec(p);
  if (m === 'GET' && tm) {
    try {
      const it = tv.itinerary(tm[1]!, { withConfirmation: true });
      return json(res, 200, { ...it, checklistSuggestions: tv.checklistPlan(tm[1]!).length, awayConflicts: tv.overlappingAway(tv.getTrip(tm[1]!)) });
    } catch (e) { return bad(c, (e as Error).message, 404); }
  }

  // ticking your own checklist is just you editing your own list
  const cm = new RegExp(`^/api/travel/checklist/(${ID})/(done|remove)$`).exec(p);
  if (m === 'POST' && cm) {
    try {
      if (cm[2] === 'done') tv.setChecklistDone(cm[1]!, c.body.done === true);
      else tv.removeChecklist(cm[1]!);
      auditOwner(app, c, 'travel_checklist_edit', cm[2] === 'done' ? 'ticked a trip checklist item' : 'removed a trip checklist item', [cm[1]]);
      return json(res, 200, { ok: true });
    } catch (e) { return bad(c, (e as Error).message); }
  }

  if (m === 'POST' && p === '/api/travel/prefs') {
    const b = c.body;
    const set = (key: string, value: unknown): void => {
      const cur = app.context.activeFact('travel', key);
      if (value === null || value === '' || (Array.isArray(value) && value.length === 0)) { if (cur) app.context.forget(cur.id); return; }
      app.context.setActive({ namespace: 'travel', key, value, decidedBy: 'owner' });
    };
    const num = (v: unknown): number | null => (v === null || v === '' || v === undefined ? null : Number(v));
    const list = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === 'string' ? v.split('\n') : []).map((x) => String(x).trim()).filter(Boolean);
    try {
      if ('homeAirport' in b) set('home_airport', str(b.homeAirport, 60).trim() || null);
      if ('bufferDomesticMin' in b) set('airport_buffer_domestic_min', num(b.bufferDomesticMin));
      if ('bufferInternationalMin' in b) set('airport_buffer_international_min', num(b.bufferInternationalMin));
      if ('minConnectionMin' in b) set('min_connection_min', num(b.minConnectionMin));
      if ('passportCountry' in b) set('passport_country', str(b.passportCountry, 60).trim() || null);
      if ('passportExpiry' in b) set('passport_expiry', str(b.passportExpiry, 10).trim() || null);
      if ('loyaltyPrograms' in b) set('loyalty_programs', list(b.loyaltyPrograms));
      if ('preferences' in b) set('preferences', list(b.preferences));
    } catch (e) { return bad(c, plainPref((e as Error).message)); }
    auditOwner(app, c, 'travel_prefs', 'saved travel settings');
    return json(res, 200, { ok: true, prefs: travelPrefs(app) });
  }

  // ---------- documents (the owner only; the assistant sees names and dates, never contents) ----------
  if (m === 'GET' && p === '/api/documents') {
    const tripId = url.searchParams.get('tripId') ?? undefined;
    const recordId = url.searchParams.get('recordId') ?? undefined;
    // One vault, two pages: Travel shows its own kinds of file, Paperwork shows the rest (and anything attached to a record).
    const area = url.searchParams.get('area') ?? (recordId ? 'admin' : 'travel');
    const travelKinds: readonly string[] = ['passport', 'visa', 'ticket', 'confirmation', 'insurance', 'id', 'other'];
    const adminKinds: readonly string[] = ['passport', 'id', 'insurance', 'warranty', 'receipt', 'manual', 'contract', 'registration', 'license', 'statement', 'other'];
    const mine = (d: { kind: string; record_id: string | null; trip_id: string | null }): boolean => (area === 'all' ? true : area === 'admin' ? !d.trip_id || Boolean(d.record_id) : travelKinds.includes(d.kind) && !d.record_id);
    return json(res, 200, { documents: app.documents.list({ tripId, recordId }).filter(mine).map((d) => ({ id: d.id, name: d.name, kind: d.kind, fileName: d.file_name, size: d.size_bytes, expiresOn: d.expires_on, tripId: d.trip_id, recordId: d.record_id, notes: d.notes, addedAt: d.created_at })), kinds: area === 'admin' ? adminKinds : area === 'all' ? DOC_KINDS : travelKinds, maxBytes: MAX_DOC_BYTES });
  }
  if (m === 'POST' && p === '/api/documents') {
    if (c.body.__tooLarge) return bad(c, 'That file is larger than 15 MB.', 413);
    try {
      const data = typeof c.body.data === 'string' ? c.body.data : '';
      if (!/^[A-Za-z0-9+/=\s]*$/.test(data)) return bad(c, 'The file could not be read.');
      const d = app.documents.add({
        name: str(c.body.name, 100), kind: str(c.body.kind, 20) as DocKind, fileName: str(c.body.fileName, 160), bytes: Buffer.from(data, 'base64'),
        tripId: str(c.body.tripId, 40) || null, recordId: str(c.body.recordId, 40) || null, expiresOn: str(c.body.expiresOn, 10) || null, notes: str(c.body.notes, 500) || null,
      }, 'owner');
      auditOwner(app, c, 'document_added', `stored a document (${d.kind})`, [d.id]);
      return json(res, 200, { ok: true, id: d.id });
    } catch (e) { return bad(c, (e as Error).message); }
  }
  const dm = new RegExp(`^/api/documents/(${ID})/(download|delete)$`).exec(p);
  if (dm) {
    try {
      if (m === 'GET' && dm[2] === 'download') {
        const { info, bytes } = app.documents.read(dm[1]!);
        auditOwner(app, c, 'document_opened', `downloaded a stored document (${info.kind})`, [info.id]);
        res.writeHead(200, {
          'content-type': info.mime, 'content-length': bytes.length, 'content-disposition': `attachment; filename="${info.file_name.replace(/"/g, '')}"`,
          'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox",
        });
        res.end(bytes);
        return true;
      }
      if (m === 'POST' && dm[2] === 'delete') {
        const info = app.documents.get(dm[1]!);
        app.documents.remove(dm[1]!);
        auditOwner(app, c, 'document_deleted', `deleted a stored document (${info?.kind ?? 'unknown'})`, [dm[1]]);
        return json(res, 200, { ok: true });
      }
    } catch (e) { return bad(c, (e as Error).message, 404); }
  }
  return false;
}
