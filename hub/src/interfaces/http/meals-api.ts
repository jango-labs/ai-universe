import type { App } from '../../app.ts';
import { FetchError } from '../../services/meals/web.ts';
import { auditOwner, json, type ApiContext } from './api.ts';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const bad = (c: ApiContext, msg: string, code = 400): boolean => json(c.res, code, { error: msg });
const PLAIN: Record<string, string> = { diet: 'Diet', avoid: 'Foods to avoid', dinner_time: 'Dinner time', weeknight_cook_minutes: 'Weeknight cooking minutes', weekend_cook_minutes: 'Weekend cooking minutes', members: 'Household' };
const plain = (msg: string): string => msg.replace(/^(?:meals|household)\.([a-z_]+):/, (_m, k: string) => `${PLAIN[k] ?? k}:`);

/**
 * The Meals page: the week with each evening's situation, the shopping list, and settings. Meals themselves are added, changed and ticked
 * off through /api/act so they go through the same approval step as everything else; only the owner's own settings are saved directly.
 */
export async function handleMealsApi(app: App, c: ApiContext): Promise<boolean> {
  const { url, req, res } = c;
  const p = url.pathname;
  const m = req.method ?? 'GET';
  const ml = app.meals;
  const q = url.searchParams;

  if (m === 'GET' && p === '/api/meals/week') {
    const from = q.get('from');
    if (from && (!DATE.test(from) || Number.isNaN(Date.parse(from)))) return bad(c, 'The day must look like 2026-10-19.');
    try { return json(res, 200, { ...(await ml.week(from ?? undefined, Number(q.get('days') ?? 7))), today: ml.today(), prefs: ml.prefs() }); } catch (e) { return bad(c, (e as Error).message); }
  }
  if (m === 'GET' && p === '/api/meals/groceries') {
    const from = q.get('from'), to = q.get('to');
    if ([from, to].some((d) => d && (!DATE.test(d) || Number.isNaN(Date.parse(d))))) return bad(c, 'Dates must look like 2026-10-19.');
    return json(res, 200, ml.groceries(from ?? undefined, to ?? undefined, q.get('checked') === '1'));
  }
  // ---------- recipes: the owner's own actions, so no extra approval step ----------
  const RID = /^\/api\/meals\/recipes\/([0-9a-f-]{36})(\/delete)?$/;
  const fail = (e: unknown): boolean => bad(c, (e as Error).message, e instanceof FetchError ? 422 : /^No such/.test((e as Error).message) ? 404 : 400);
  if (m === 'GET' && p === '/api/meals/recipes') return json(res, 200, { recipes: ml.listRecipes(q.get('q') ?? undefined, 200).map((r) => ml.presentRecipe(r)) });
  const rm = RID.exec(p);
  if (m === 'GET' && rm && !rm[2]) { try { return json(res, 200, ml.presentRecipe(ml.getRecipe(rm[1]!), true)); } catch (e) { return fail(e); } }
  if (m === 'POST' && p === '/api/meals/recipes/preview') {
    const link = typeof c.body.url === 'string' ? c.body.url.trim() : '';
    if (!link || link.length > 500) return bad(c, 'Paste the full link to a recipe page or a YouTube video.');
    try {
      const d = await ml.draftFromUrl(link);
      const dup = d.sourceUrl ? ml.recipeBySource(d.sourceUrl) : null;
      return json(res, 200, { ...d, alreadySavedId: dup?.id ?? null });
    } catch (e) { return fail(e); }
  }
  if (m === 'POST' && p === '/api/meals/recipes/parse') {
    const body = typeof c.body.text === 'string' ? c.body.text.slice(0, 6000) : '';
    try { return json(res, 200, ml.draftFromText(typeof c.body.title === 'string' ? c.body.title : '', body, typeof c.body.sourceUrl === 'string' && /^https?:\/\//.test(c.body.sourceUrl) ? c.body.sourceUrl.slice(0, 500) : null)); } catch (e) { return fail(e); }
  }
  if (m === 'POST' && p === '/api/meals/recipes') {
    try {
      const b = c.body as Record<string, unknown>;
      const r = ml.createRecipe({ title: b.title as string, sourceUrl: (b.sourceUrl as string) || null, sourceKind: ((b.sourceKind as string) || 'manual') as never, servings: b.servings === '' || b.servings === null || b.servings === undefined ? null : Number(b.servings), minutes: b.minutes === '' || b.minutes === null || b.minutes === undefined ? null : Number(b.minutes), ingredients: b.ingredients as never, steps: (b.steps as string[]) ?? [], notes: (b.notes as string) || null }, 'owner');
      auditOwner(app, c, 'meals_recipe_saved', 'saved a recipe');
      return json(res, 200, { ok: true, id: r.id });
    } catch (e) { return fail(e); }
  }
  if (m === 'POST' && rm && !rm[2]) {
    try {
      const b = c.body as Record<string, unknown>;
      const num = (v: unknown): number | null | undefined => (v === undefined ? undefined : v === '' || v === null ? null : Number(v));
      ml.updateRecipe(rm[1]!, { ...(b.title !== undefined ? { title: b.title as string } : {}), ...(b.servings !== undefined ? { servings: num(b.servings) } : {}), ...(b.minutes !== undefined ? { minutes: num(b.minutes) } : {}), ...(b.ingredients !== undefined ? { ingredients: b.ingredients as never } : {}), ...(b.steps !== undefined ? { steps: b.steps as string[] } : {}), ...(b.notes !== undefined ? { notes: (b.notes as string) || null } : {}) });
      auditOwner(app, c, 'meals_recipe_changed', 'changed a saved recipe');
      return json(res, 200, { ok: true });
    } catch (e) { return fail(e); }
  }
  if (m === 'POST' && rm && rm[2]) {
    try { ml.getRecipe(rm[1]!); ml.deleteRecipe(rm[1]!); auditOwner(app, c, 'meals_recipe_removed', 'removed a saved recipe'); return json(res, 200, { ok: true }); } catch (e) { return fail(e); }
  }

  // Ticking things off while shopping is the owner pressing a box in their own dashboard, so it needs no extra approval step. It is logged.
  if (m === 'POST' && p === '/api/meals/groceries/tick') {
    const ids = Array.isArray(c.body.ids) ? (c.body.ids as unknown[]).filter((x): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/.test(x)).slice(0, 60) : [];
    if (!ids.length || typeof c.body.checked !== 'boolean') return bad(c, 'Choose items and say whether to tick or untick them.');
    try { ml.updateGroceries(c.body.checked ? { check: ids } : { uncheck: ids }, 'owner'); } catch (e) { return bad(c, (e as Error).message, 404); }
    auditOwner(app, c, 'meals_grocery_tick', c.body.checked ? 'ticked shopping list items' : 'unticked shopping list items');
    return json(res, 200, { ok: true });
  }
  if (m === 'GET' && p === '/api/meals/settings') return json(res, 200, ml.prefs());
  if (m === 'POST' && p === '/api/meals/settings') {
    const b = c.body;
    const list = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\n,]/) : []).map((x) => String(x).trim()).filter(Boolean);
    const set = (ns: string, key: string, value: unknown): void => {
      const cur = app.context.activeFact(ns, key);
      if (value === null || value === '' || (Array.isArray(value) && value.length === 0)) { if (cur) app.context.forget(cur.id); return; }
      app.context.setActive({ namespace: ns, key, value, decidedBy: 'owner' });
    };
    const num = (v: unknown): number | null => (v === null || v === '' || v === undefined ? null : Number(v));
    try {
      if ('diet' in b) set('meals', 'diet', list(b.diet));
      if ('avoid' in b) set('meals', 'avoid', list(b.avoid));
      if ('dinnerTime' in b) set('meals', 'dinner_time', typeof b.dinnerTime === 'string' ? b.dinnerTime.trim() || null : null);
      if ('weeknightMinutes' in b) set('meals', 'weeknight_cook_minutes', num(b.weeknightMinutes));
      if ('weekendMinutes' in b) set('meals', 'weekend_cook_minutes', num(b.weekendMinutes));
      if ('household' in b) {
        const members = (Array.isArray(b.household) ? b.household : []).map((x: { name?: unknown; relationship?: unknown }) => ({ name: String(x.name ?? '').trim(), ...(String(x.relationship ?? '').trim() ? { relationship: String(x.relationship).trim() } : {}) })).filter((x) => x.name);
        set('household', 'members', members);
      }
    } catch (e) { return bad(c, plain((e as Error).message)); }
    auditOwner(app, c, 'meals_settings', 'saved meal settings');
    return json(res, 200, { ok: true, ...ml.prefs() });
  }
  return false;
}
