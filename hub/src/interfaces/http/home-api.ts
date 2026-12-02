import type { App } from '../../app.ts';
import { recordHandshake } from '../../core/handshake.ts';
import { addDays } from '../../core/time.ts';
import { auditOwner, json, type ApiContext } from './api.ts';

const bad = (c: ApiContext, msg: string, code = 400): boolean => json(c.res, code, { error: msg });
const ID = /^[0-9a-f-]{36}$/;

/**
 * The House page: everything Home knows, for the owner to read. Anything that changes a record is made through /api/act so it goes through
 * the same approval step as everything else; the one direct action here is "add supplies to the shopping list", which is the owner pressing
 * a button (like ticking an item on the Meals page) and is written to the activity log.
 */
export async function handleHomeApi(app: App, c: ApiContext): Promise<boolean> {
  const { url, req, res } = c;
  const p = url.pathname;
  const m = req.method ?? 'GET';
  const hm = app.home;

  if (m === 'GET' && p === '/api/home') {
    const days = Math.min(Math.max(Number(url.searchParams.get('days') ?? 30) || 30, 1), 120);
    await hm.settleTasks().catch(() => undefined);
    return json(res, 200, {
      today: hm.today(), household: hm.household(), overview: hm.overview(days),
      items: hm.listItems(true).map((i) => hm.presentItem(i)),
      maintenance: hm.listMaint({ includeInactive: true }).map((x) => hm.presentMaintenance(x)),
      chores: hm.listChores({ includeInactive: true }).map((x) => hm.presentChore(x)),
      deliveries: hm.listDeliveries({ includeFinished: true }).map((x) => hm.presentDelivery(x)),
      contractors: hm.listContractors().map((x) => hm.presentContractor(x)),
      history: hm.history(null, 40),
      tasksWaiting: hm.tasksNeeded().length,
    });
  }
  const im = /^\/api\/home\/items\/([0-9a-f-]{36})$/.exec(p);
  if (m === 'GET' && im) { try { return json(res, 200, hm.presentItem(hm.getItem(im[1]!), true)); } catch (e) { return bad(c, (e as Error).message, 404); } }

  // What falls due at home while you are away (the same facts the Travel page shows).
  if (m === 'GET' && p === '/api/home/away') {
    const from = url.searchParams.get('from') ?? '', to = url.searchParams.get('to') ?? '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) return bad(c, 'Give a first and last day like 2026-11-01.');
    return json(res, 200, hm.awayImpact(from, to));
  }

  // Supplies a job needs, onto the Meals shopping list under Household (a button you press).
  if (m === 'POST' && p === '/api/home/supplies/to-shopping-list') {
    const ids = Array.isArray(c.body.jobIds) ? (c.body.jobIds as unknown[]).filter((x): x is string => typeof x === 'string' && ID.test(x)) : [];
    const wanted = hm.supplies(60).filter((s) => !ids.length || ids.includes(s.jobId));
    if (!wanted.length) return bad(c, 'There are no supplies to add.');
    const have = new Set(app.meals.groceries(undefined, undefined, true).categories.flatMap((cat) => cat.items.map((i) => String(i.name).toLowerCase())));
    const fresh = wanted.filter((s) => !have.has(s.supply.toLowerCase()));
    if (!fresh.length) return json(res, 200, { ok: true, added: 0, note: 'Those are already on your shopping list.' });
    try {
      app.meals.updateGroceries({ add: fresh.map((s) => ({ name: s.supply, quantity: null, category: 'household' as const })) }, 'owner');
    } catch (e) { return bad(c, (e as Error).message); }
    recordHandshake(app.db, app.clock, 'home.supplies', `Added ${fresh.length} supply item${fresh.length === 1 ? '' : 's'} to the shopping list.`);
    auditOwner(app, c, 'home_supplies_to_list', `added ${fresh.length} supply item${fresh.length === 1 ? '' : 's'} from House to the shopping list`);
    return json(res, 200, { ok: true, added: fresh.length, items: fresh.map((s) => s.supply) });
  }
  void addDays;
  return false;
}
