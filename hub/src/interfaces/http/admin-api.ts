import type { App } from '../../app.ts';
import { CYCLES, RECORD_KINDS } from '../../services/admin/service.ts';
import { auditOwner, json, type ApiContext } from './api.ts';

const bad = (c: ApiContext, msg: string, code = 400): boolean => json(c.res, code, { error: msg });
const ID = '[0-9a-f-]{36}';

/**
 * The Paperwork page. Records are changed through /api/act (so they go through the same approval step as everything else), except the two
 * things that never go near an assistant: setting a number (a policy, licence or passport number, sealed with the vault key) and showing one.
 * Both are the owner acting directly; the number is never written to the activity log.
 */
export async function handleAdminApi(app: App, c: ApiContext): Promise<boolean> {
  const { url, req, res } = c;
  const p = url.pathname;
  const m = req.method ?? 'GET';
  const ad = app.admin;

  if (m === 'GET' && p === '/api/admin') {
    ad.rollAutoRenewals();
    ad.settleTasks();
    const includeInactive = url.searchParams.get('all') === '1';
    return json(res, 200, {
      today: ad.today(), household: ad.household(), overview: ad.overview(90),
      records: ad.list({ includeInactive }).map((r) => ad.present(r, { forOwner: true })),
      renewals: ad.renewals(120), tasksWaiting: ad.tasksNeeded().length,
      kinds: RECORD_KINDS, cycles: CYCLES,
    });
  }

  const nm = new RegExp(`^/api/admin/records/(${ID})/(number|reveal)$`).exec(p);
  if (nm) {
    try {
      const rec = ad.get(nm[1]!);
      if (m === 'POST' && nm[2] === 'number') {
        const value = typeof c.body.number === 'string' ? c.body.number.trim() : '';
        if (value.length > 80) return bad(c, 'That is too long for a number.');
        ad.save({ reference: value }, 'owner', rec.id);
        auditOwner(app, c, 'admin_number_saved', value ? `saved a sealed number for "${rec.title}"` : `removed the saved number for "${rec.title}"`, [rec.id]);
        return json(res, 200, { ok: true });
      }
      if (m === 'POST' && nm[2] === 'reveal') {
        const v = ad.reveal(rec.id);
        auditOwner(app, c, 'admin_number_shown', `showed the saved number for "${rec.title}"`, [rec.id]);
        return json(res, 200, { number: v });
      }
    } catch (e) { return bad(c, (e as Error).message, 404); }
  }
  return false;
}
