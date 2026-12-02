import type { App } from '../../app.ts';
import { CATEGORIES } from '../../services/purchases/service.ts';
import { json, type ApiContext } from './api.ts';

/**
 * The Purchases page: your searches with their products and comparison, and what you bought. Everything that changes a record is made through
 * /api/act so it goes through the same approval step as everything else; this page only reads.
 */
export async function handlePurchasesApi(app: App, c: ApiContext): Promise<boolean> {
  const { url, req, res } = c;
  const p = url.pathname;
  const m = req.method ?? 'GET';
  const pu = app.purchases;
  if (m === 'GET' && p === '/api/purchases') {
    return json(res, 200, {
      today: pu.today(), overview: pu.overview(), categories: CATEGORIES,
      searches: pu.listProjects({ includeClosed: true }).map((x) => pu.presentProject(x, true)),
      purchases: pu.listPurchases({ limit: 100 }).map((x) => pu.presentPurchase(x)),
      homeItems: app.home.listItems().map((i) => ({ itemId: i.id, name: i.name })),
    });
  }
  return false;
}
