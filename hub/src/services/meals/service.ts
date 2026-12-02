import crypto from 'node:crypto';
import type { Clock } from '../../core/clock.ts';
import type { ContextService } from '../../core/context/service.ts';
import type { Db } from '../../core/db/index.ts';
import { addDays, formatLocal, localDate, localToUtc } from '../../core/time.ts';
import { stash, unstash } from '../../core/undo-stash.ts';
import type { CalendarService } from '../calendar/service.ts';
import { parsePasted, parseRecipeHtml, parseYoutubePage, scaleQuantity, youtubeId, type ParsedRecipe } from './recipe-parse.ts';
import { FetchError, fetchPage, type PageFetcher } from './web.ts';

export const SLOTS = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
export type Slot = (typeof SLOTS)[number];
export const KINDS = ['cook', 'leftovers', 'takeout', 'restaurant', 'other'] as const;
export type Kind = (typeof KINDS)[number];
export const STATUSES = ['planned', 'cooked', 'skipped'] as const;
export type MealStatus = (typeof STATUSES)[number];
export const CATEGORIES = ['produce', 'meat_fish', 'dairy_eggs', 'pantry', 'frozen', 'bakery', 'drinks', 'household', 'other'] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_WORDS: Record<Category, string> = { produce: 'Produce', meat_fish: 'Meat and fish', dairy_eggs: 'Dairy and eggs', pantry: 'Pantry', frozen: 'Frozen', bakery: 'Bakery', drinks: 'Drinks', household: 'Household', other: 'Other' };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const REF = /^[A-Za-z0-9._:-]{1,160}$/;
const MAX_DAYS = 21;

export interface MealRow {
  id: string; date: string; slot: Slot; title: string; kind: Kind; minutes: number | null; servings: number | null; eaters: string; recipe_ref: string | null; recipe_id: string | null; place: string | null;
  notes: string | null; status: MealStatus; created_by: string; created_at: string; updated_at: string;
}
export interface GroceryRow { id: string; name: string; quantity: string | null; category: Category; meal_id: string | null; checked: number; created_by: string; created_at: string; updated_at: string }
export interface IngredientInput { name: string; quantity?: string | null; category?: Category }
export interface MealInput {
  date?: string; slot?: Slot; title?: string; kind?: Kind; recipeId?: string | null; minutes?: number | null; servings?: number | null; eaters?: string[]; recipeRef?: string | null; place?: string | null; notes?: string | null;
  status?: MealStatus; ingredients?: IngredientInput[];
}
export type Level = 'away' | 'out' | 'tight' | 'normal' | 'relaxed';
export interface DayPlan {
  date: string; weekday: string; level: Level; label: string; note: string; away: boolean; dinnerTime: string; cookWindowMinutes: number | null; suggestedMaxMinutes: number | null;
  evening: { title: string; start: string; end: string; clashesWithDinner: boolean; fromMin: number; toMin: number }[];
  /** For the little bar in the dashboard: minutes after 4 PM at which dinner starts, and the length of the bar. */
  bar: { startHour: number; endHour: number; dinnerMin: number };
  meals: Record<string, unknown>[];
}

interface Deps { db: Db; clock: Clock; context: ContextService; calendar: CalendarService; defaultTz: string; web?: PageFetcher }

export const SOURCE_KINDS = ['web', 'youtube', 'pasted', 'manual'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
export interface RecipeRow { id: string; title: string; source_url: string | null; source_kind: SourceKind; servings: number | null; minutes: number | null; ingredients: string; steps: string; notes: string | null; created_by: string; created_at: string; updated_at: string }
export interface RecipeInput { title?: string; sourceUrl?: string | null; sourceKind?: SourceKind; servings?: number | null; minutes?: number | null; ingredients?: IngredientInput[]; ingredientsText?: string; steps?: string[]; notes?: string | null }

function text(v: unknown, max: number, what: string, required = false): string | null {
  if (v === undefined || v === null || v === '') { if (required) throw new Error(`${what} is required.`); return null; }
  if (typeof v !== 'string' || v.length > max) throw new Error(`${what} must be text up to ${max} characters.`);
  const t = v.trim();
  if (!t && required) throw new Error(`${what} is required.`);
  return t || null;
}
const weekdayOf = (date: string): string => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long' }).format(new Date(`${date}T12:00:00Z`));
const norm = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** Meals: a plan around your evenings, who is home, and what you like, plus the grocery list that follows from it. Suggestions only; nothing is bought or ordered. */
export class MealsService {
  readonly d: Deps;
  constructor(deps: Deps) { this.d = deps; }

  private now(): string { return this.d.clock.now().toISOString(); }
  homeTz(): string { return this.d.context.value<string>('profile', 'home_timezone') ?? this.d.defaultTz; }
  today(): string { return localDate(this.now(), this.homeTz()); }

  // ---------- what the owner likes and who is at the table ----------
  prefs(): { diet: string[]; avoid: string[]; dinnerTime: string; weeknightMinutes: number; weekendMinutes: number; household: { name: string; relationship?: string }[] } {
    const v = <T,>(k: string): T | undefined => this.d.context.value<T>('meals', k);
    return {
      diet: v<string[]>('diet') ?? [], avoid: v<string[]>('avoid') ?? [], dinnerTime: v<string>('dinner_time') ?? '18:30', weeknightMinutes: v<number>('weeknight_cook_minutes') ?? 40, weekendMinutes: v<number>('weekend_cook_minutes') ?? 75,
      household: (this.d.context.value<{ name: string; relationship?: string }[]>('household', 'members') ?? []).map((m) => ({ name: m.name, relationship: m.relationship })),
    };
  }

  /** Keep an exact copy for undo (the activity log shortens long text and lists, so it cannot hold these). */
  keep(payload: unknown): string { return stash(this.d.db, this.d.clock, payload); }
  kept<T>(id: string): T { return unstash<T>(this.d.db, id); }

  // ---------- meals ----------
  checkMeal(input: MealInput, existing?: MealRow): { date: string; slot: Slot; title: string; kind: Kind; minutes: number | null; servings: number | null; eaters: string[]; recipeRef: string | null; recipeId: string | null; place: string | null; notes: string | null; status: MealStatus; ingredients: Required<IngredientInput>[] | null } {
    // a recipe fills in what was not said: the name, the time, how many it serves, and (scaled to the servings) its ingredients
    let i = input;
    let recipeId: string | null = existing?.recipe_id ?? null;
    if (input.recipeId !== undefined) {
      if (input.recipeId === null) recipeId = null;
      else {
        if (typeof input.recipeId !== 'string' || !/^[0-9a-f-]{36}$/.test(input.recipeId)) throw new Error('recipeId must be the id of a saved recipe (see meals_recipes_list).');
        const rec = this.getRecipe(input.recipeId);
        recipeId = rec.id;
        const servings = input.servings !== undefined ? input.servings : existing?.servings ?? rec.servings;
        const factor = rec.servings && servings ? servings / rec.servings : 1;
        i = { ...input, title: input.title ?? (existing ? undefined : rec.title), minutes: input.minutes !== undefined ? input.minutes : existing ? undefined : rec.minutes, servings: input.servings !== undefined ? input.servings : existing ? undefined : rec.servings,
          ingredients: input.ingredients ?? this.recipeIngredients(rec).map((g) => ({ ...g, quantity: scaleQuantity(g.quantity, factor) })) };
      }
    }
    const date = i.date ?? existing?.date;
    if (!date || !DATE.test(date) || Number.isNaN(Date.parse(date))) throw new Error('date is required, like 2026-10-20.');
    if (!existing && date < this.today()) throw new Error(`${date} has already passed. Plan from today (${this.today()}) onward.`);
    const slot = i.slot ?? existing?.slot ?? 'dinner';
    if (!SLOTS.includes(slot)) throw new Error(`slot must be one of: ${SLOTS.join(', ')}.`);
    const title = i.title !== undefined ? text(i.title, 120, 'The meal name', true)! : existing?.title;
    if (!title) throw new Error('The meal needs a name, for example "Sheet-pan salmon".');
    const kind = i.kind ?? existing?.kind ?? 'cook';
    if (!KINDS.includes(kind)) throw new Error(`kind must be one of: ${KINDS.join(', ')}.`);
    const minutes = i.minutes !== undefined ? i.minutes : existing?.minutes ?? null;
    if (minutes !== null && !(Number.isInteger(minutes) && minutes >= 0 && minutes <= 480)) throw new Error('minutes must be a whole number from 0 to 480.');
    const servings = i.servings !== undefined ? i.servings : existing?.servings ?? null;
    if (servings !== null && !(Number.isInteger(servings) && servings >= 1 && servings <= 30)) throw new Error('servings must be a whole number from 1 to 30.');
    const eaters = i.eaters !== undefined ? i.eaters : (JSON.parse(existing?.eaters ?? '[]') as string[]);
    if (!Array.isArray(eaters) || eaters.length > 12 || eaters.some((e) => typeof e !== 'string' || !e.trim() || e.length > 40)) throw new Error('eaters must be a list of up to 12 first names.');
    const recipeRef = i.recipeRef !== undefined ? i.recipeRef : existing?.recipe_ref ?? null;
    if (recipeRef !== null && (typeof recipeRef !== 'string' || !REF.test(recipeRef))) throw new Error('recipeRef must be the id of a note in your Second Brain.');
    const status = i.status ?? existing?.status ?? 'planned';
    if (!STATUSES.includes(status)) throw new Error(`status must be one of: ${STATUSES.join(', ')}.`);
    let ingredients: Required<IngredientInput>[] | null = null;
    if (i.ingredients !== undefined) {
      if (!Array.isArray(i.ingredients) || i.ingredients.length > 40) throw new Error('ingredients must be a list of at most 40 items.');
      ingredients = i.ingredients.map((g) => {
        if (!g || typeof g !== 'object') throw new Error('Each ingredient needs a name.');
        const cat = g.category ?? 'other';
        if (!CATEGORIES.includes(cat)) throw new Error(`An ingredient's category must be one of: ${CATEGORIES.join(', ')}.`);
        return { name: text(g.name, 80, 'An ingredient name', true)!, quantity: text(g.quantity, 40, 'An ingredient quantity') ?? '', category: cat };
      });
    }
    return {
      date, slot, title, kind, minutes, servings, eaters: eaters.map((e) => e.trim()), recipeRef, recipeId, place: i.place !== undefined ? text(i.place, 120, 'The place') : existing?.place ?? null,
      notes: i.notes !== undefined ? text(i.notes, 500, 'Notes') : existing?.notes ?? null, status, ingredients,
    };
  }

  getMeal(id: string): MealRow {
    const r = this.d.db.prepare('SELECT * FROM meals WHERE id = ?').get(id) as unknown as MealRow | undefined;
    if (!r) throw new Error('No such meal.');
    return r;
  }
  private ingredientsOf(mealId: string): GroceryRow[] {
    return this.d.db.prepare('SELECT * FROM grocery_items WHERE meal_id = ? ORDER BY created_at, rowid').all(mealId) as unknown as GroceryRow[];
  }
  mealAt(date: string, slot: Slot): MealRow | null {
    return (this.d.db.prepare('SELECT * FROM meals WHERE date = ? AND slot = ?').get(date, slot) as unknown as MealRow | undefined) ?? null;
  }
  listMeals(from: string, to: string): MealRow[] {
    return this.d.db.prepare("SELECT * FROM meals WHERE date >= ? AND date <= ? ORDER BY date, CASE slot WHEN 'breakfast' THEN 0 WHEN 'lunch' THEN 1 WHEN 'dinner' THEN 2 ELSE 3 END").all(from, to) as unknown as MealRow[];
  }

  presentMeal(m: MealRow): Record<string, unknown> {
    return {
      id: m.id, date: m.date, weekday: weekdayOf(m.date), slot: m.slot, title: m.title, kind: m.kind, minutes: m.minutes, servings: m.servings, eaters: JSON.parse(m.eaters) as string[], recipeRef: m.recipe_ref, recipeId: m.recipe_id, recipeTitle: m.recipe_id ? (this.d.db.prepare('SELECT title FROM recipes WHERE id = ?').get(m.recipe_id) as { title: string } | undefined)?.title ?? null : null, place: m.place, notes: m.notes, status: m.status,
      ingredients: this.ingredientsOf(m.id).map((g) => ({ id: g.id, name: g.name, quantity: g.quantity, category: g.category })),
    };
  }

  /** Snapshot for undo: the meal and its ingredient rows exactly as they were. */
  snapshot(id: string): { meal: MealRow; items: GroceryRow[] } { return { meal: this.getMeal(id), items: this.ingredientsOf(id) }; }

  private insertItems(mealId: string, items: Required<IngredientInput>[], by: string): number {
    const now = this.now();
    for (const g of items) this.d.db.prepare('INSERT INTO grocery_items (id, name, quantity, category, meal_id, checked, created_by, created_at, updated_at) VALUES (?,?,?,?,?,0,?,?,?)').run(crypto.randomUUID(), g.name, g.quantity || null, g.category, mealId, by, now, now);
    return items.length;
  }

  /** Add meals (one approval for a whole week). With `replace`, a meal already in that slot is swapped; otherwise it is refused. */
  createMeals(inputs: MealInput[], by: string, replace = false): { created: MealRow[]; replaced: { meal: MealRow; items: GroceryRow[] }[]; itemsAdded: number } {
    const checked = inputs.map((i) => this.checkMeal(i));
    const seen = new Set<string>();
    for (const c of checked) {
      const k = `${c.date}/${c.slot}`;
      if (seen.has(k)) throw new Error(`Two meals are planned for ${c.slot} on ${c.date}.`);
      seen.add(k);
      const ex = this.mealAt(c.date, c.slot);
      if (ex && !replace) throw new Error(`"${ex.title}" is already planned for ${c.slot} on ${c.date}. Say replace to swap it, or change that meal instead.`);
    }
    const created: MealRow[] = [];
    const replaced: { meal: MealRow; items: GroceryRow[] }[] = [];
    let itemsAdded = 0;
    this.d.db.exec('BEGIN');
    try {
      for (const c of checked) {
        const ex = this.mealAt(c.date, c.slot);
        if (ex) { replaced.push(this.snapshot(ex.id)); this.d.db.prepare('DELETE FROM meals WHERE id = ?').run(ex.id); }
        const id = crypto.randomUUID();
        const now = this.now();
        this.d.db.prepare('INSERT INTO meals (id, date, slot, title, kind, minutes, servings, eaters, recipe_ref, recipe_id, place, notes, status, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(id, c.date, c.slot, c.title, c.kind, c.minutes, c.servings, JSON.stringify(c.eaters), c.recipeRef, c.recipeId, c.place, c.notes, c.status, by, now, now);
        if (c.ingredients) itemsAdded += this.insertItems(id, c.ingredients, by);
        created.push(this.getMeal(id));
      }
      this.d.db.exec('COMMIT');
    } catch (e) { this.d.db.exec('ROLLBACK'); throw e; }
    return { created, replaced, itemsAdded };
  }

  updateMeal(id: string, patch: MealInput, by: string): MealRow {
    const m = this.getMeal(id);
    const c = this.checkMeal(patch, m);
    if ((c.date !== m.date || c.slot !== m.slot) && this.mealAt(c.date, c.slot)) throw new Error(`Something is already planned for ${c.slot} on ${c.date}.`);
    this.d.db.exec('BEGIN');
    try {
      this.d.db.prepare('UPDATE meals SET date=?, slot=?, title=?, kind=?, minutes=?, servings=?, eaters=?, recipe_ref=?, recipe_id=?, place=?, notes=?, status=?, updated_at=? WHERE id=?')
        .run(c.date, c.slot, c.title, c.kind, c.minutes, c.servings, JSON.stringify(c.eaters), c.recipeRef, c.recipeId, c.place, c.notes, c.status, this.now(), id);
      if (c.ingredients) { this.d.db.prepare('DELETE FROM grocery_items WHERE meal_id = ?').run(id); this.insertItems(id, c.ingredients, by); }
      this.d.db.exec('COMMIT');
    } catch (e) { this.d.db.exec('ROLLBACK'); throw e; }
    return this.getMeal(id);
  }

  deleteMeal(id: string): void { this.d.db.prepare('DELETE FROM meals WHERE id = ?').run(id); }

  /** Undo helpers: remove what was created, put back what was replaced or changed. */
  restoreMeal(s: { meal: MealRow; items: GroceryRow[] }): void {
    this.d.db.exec('BEGIN');
    try {
      this.d.db.prepare('DELETE FROM meals WHERE id = ?').run(s.meal.id);
      const mc = Object.keys(s.meal);
      this.d.db.prepare(`INSERT INTO meals (${mc.join(',')}) VALUES (${mc.map(() => '?').join(',')})`).run(...(Object.values(s.meal) as (string | number | null)[]));
      for (const it of s.items) { const ic = Object.keys(it); this.d.db.prepare(`INSERT INTO grocery_items (${ic.join(',')}) VALUES (${ic.map(() => '?').join(',')})`).run(...(Object.values(it) as (string | number | null)[])); }
      this.d.db.exec('COMMIT');
    } catch (e) { this.d.db.exec('ROLLBACK'); throw e; }
  }

  // ---------- availability: which evenings are busy, who is away ----------
  private awayRanges(): { from: string; to: string }[] {
    return this.d.context.listFacts({ status: 'active', zone: 'state' }).filter((f) => f.key.startsWith('away:')).map((f) => f.value as { from: string; to: string });
  }

  /** The days from `from` for `days` days: how busy each evening is, who is home, and what is planned. */
  async week(from: string | undefined, days: number): Promise<{ from: string; to: string; days: DayPlan[]; household: { name: string; relationship?: string }[]; stale: boolean; notes: string[] }> {
    const tz = this.homeTz();
    const start = from && DATE.test(from) ? from : this.today();
    const n = Math.min(Math.max(Math.round(days) || 7, 1), MAX_DAYS);
    const end = addDays(start, n - 1);
    const p = this.prefs();
    const fresh = await this.d.calendar.eventsFresh(new Date(Date.parse(`${start}T00:00:00Z`) - 86400_000).toISOString(), new Date(Date.parse(`${end}T00:00:00Z`) + 2 * 86400_000).toISOString());
    const planning = new Set((this.d.db.prepare("SELECT id FROM calendars WHERE include_in_planning = 1 AND access != 'none'").all() as { id: string }[]).map((x) => x.id));
    const timed = fresh.events.filter((e) => !e.all_day && planning.has(e.calendar_id));
    const away = this.awayRanges();
    const meals = this.listMeals(start, end);
    const clockOf = (iso: string): string => new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
    const out: DayPlan[] = [];
    for (let i = 0; i < n; i++) {
      const date = addDays(start, i);
      const weekday = weekdayOf(date);
      const weekend = weekday === 'Saturday' || weekday === 'Sunday';
      const dinnerStart = Date.parse(localToUtc(`${date}T${p.dinnerTime}`, tz));
      const dinnerEnd = dinnerStart + 60 * 60_000;
      const barStart = Date.parse(localToUtc(`${date}T16:00`, tz));
      const inAway = away.some((a) => a.from <= date && date <= a.to);
      const near = timed.filter((e) => Date.parse(e.start_utc) < dinnerEnd + 60 * 60_000 && Date.parse(e.end_utc) > dinnerStart - 180 * 60_000);
      const evening = near.map((e) => ({
        title: e.title_display, start: clockOf(e.start_utc), end: clockOf(e.end_utc), clashesWithDinner: Date.parse(e.start_utc) < dinnerEnd && Date.parse(e.end_utc) > dinnerStart - 15 * 60_000,
        fromMin: Math.round((Date.parse(e.start_utc) - barStart) / 60_000), toMin: Math.round((Date.parse(e.end_utc) - barStart) / 60_000),
      }));
      const clash = evening.find((e) => e.clashesWithDinner);
      const endsBefore = near.filter((e) => Date.parse(e.end_utc) <= dinnerStart - 15 * 60_000).map((e) => Date.parse(e.end_utc));
      const windowStart = Math.max(dinnerStart - 180 * 60_000, ...endsBefore);
      const cookWindow = Math.max(0, Math.round((dinnerStart - windowStart) / 60_000));
      let level: Level, label: string, note: string, max: number | null;
      if (inAway) { level = 'away'; label = 'Away'; note = 'You are marked away this day, so there is nothing to cook at home.'; max = null; }
      else if (clash) { level = 'out'; label = 'Dinner clash'; note = `${clash.title} (${clash.start}–${clash.end}) is at dinner time: plan something eaten out, takeout or leftovers, or move dinner.`; max = null; }
      else if (cookWindow <= 35) { level = 'tight'; label = 'Tight evening'; note = `About ${cookWindow} minutes between your last commitment and dinner: choose something quick (20 minutes or less), leftovers or takeout.`; max = Math.max(10, Math.min(20, cookWindow - 5)); }
      else if (weekend && evening.length === 0) { level = 'relaxed'; label = 'Free evening'; note = 'Nothing on the calendar: a good evening for a longer recipe.'; max = p.weekendMinutes; }
      else { level = 'normal'; label = evening.length ? 'Busy day, room to cook' : 'Open evening'; note = evening.length ? `${evening[0]!.title} is earlier, but there are about ${cookWindow} minutes to cook.` : 'Nothing on the calendar around dinner.'; max = Math.min(p.weeknightMinutes, Math.max(15, cookWindow - 10)); }
      out.push({
        date, weekday, level, label, note, away: inAway, dinnerTime: p.dinnerTime, cookWindowMinutes: inAway || clash ? null : cookWindow, suggestedMaxMinutes: max, evening,
        bar: { startHour: 16, endHour: 22, dinnerMin: Math.round((dinnerStart - barStart) / 60_000) }, meals: meals.filter((m) => m.date === date).map((m) => this.presentMeal(m)),
      });
    }
    const notes: string[] = [];
    if (fresh.stale) notes.push('The calendar could not be refreshed just now, so busy evenings are based on the last copy.');
    return { from: start, to: end, days: out, household: p.household, stale: fresh.stale, notes };
  }

  // ---------- recipes ----------
  getRecipe(id: string): RecipeRow {
    const r = this.d.db.prepare('SELECT * FROM recipes WHERE id = ?').get(id) as unknown as RecipeRow | undefined;
    if (!r) throw new Error('No such recipe.');
    return r;
  }
  recipeIngredients(r: RecipeRow): Required<IngredientInput>[] { return JSON.parse(r.ingredients) as Required<IngredientInput>[]; }

  listRecipes(query?: string, limit = 60): RecipeRow[] {
    const q = (query ?? '').trim().toLowerCase();
    const rows = this.d.db.prepare('SELECT * FROM recipes ORDER BY title COLLATE NOCASE').all() as unknown as RecipeRow[];
    return (q ? rows.filter((r) => r.title.toLowerCase().includes(q) || r.ingredients.toLowerCase().includes(q)) : rows).slice(0, limit);
  }

  presentRecipe(r: RecipeRow, full = false): Record<string, unknown> {
    const ingredients = this.recipeIngredients(r);
    return {
      id: r.id, title: r.title, sourceKind: r.source_kind, sourceUrl: r.source_url, servings: r.servings, minutes: r.minutes, ingredientCount: ingredients.length, stepCount: (JSON.parse(r.steps) as string[]).length, notes: r.notes,
      ...(full ? { ingredients, steps: JSON.parse(r.steps) as string[] } : {}),
    };
  }

  checkRecipe(i: RecipeInput, existing?: RecipeRow): { title: string; sourceUrl: string | null; sourceKind: SourceKind; servings: number | null; minutes: number | null; ingredients: Required<IngredientInput>[]; steps: string[]; notes: string | null } {
    const title = i.title !== undefined ? text(i.title, 120, 'The recipe name', true)! : existing?.title;
    if (!title) throw new Error('A recipe needs a name.');
    const sourceKind = i.sourceKind ?? existing?.source_kind ?? 'manual';
    if (!SOURCE_KINDS.includes(sourceKind)) throw new Error(`sourceKind must be one of: ${SOURCE_KINDS.join(', ')}.`);
    const sourceUrl = i.sourceUrl !== undefined ? text(i.sourceUrl, 500, 'The link') : existing?.source_url ?? null;
    if (sourceUrl && !/^https?:\/\//i.test(sourceUrl)) throw new Error('The link must start with http:// or https://');
    const servings = i.servings !== undefined ? i.servings : existing?.servings ?? null;
    if (servings !== null && !(Number.isInteger(servings) && servings >= 1 && servings <= 30)) throw new Error('servings must be a whole number from 1 to 30.');
    const minutes = i.minutes !== undefined ? i.minutes : existing?.minutes ?? null;
    if (minutes !== null && !(Number.isInteger(minutes) && minutes >= 0 && minutes <= 2880)) throw new Error('minutes must be a whole number from 0 to 2880.');
    let ingredients: Required<IngredientInput>[];
    if (i.ingredientsText !== undefined) {
      if (typeof i.ingredientsText !== 'string' || i.ingredientsText.length > 6000) throw new Error('ingredientsText must be text up to 6000 characters.');
      ingredients = parsePasted(title, i.ingredientsText).ingredients.map((g) => ({ name: g.name, quantity: g.quantity, category: g.category }));
    } else if (i.ingredients !== undefined) {
      if (!Array.isArray(i.ingredients) || i.ingredients.length > 60) throw new Error('ingredients must be a list of at most 60 items.');
      ingredients = i.ingredients.map((g) => {
        if (!g || typeof g !== 'object') throw new Error('Each ingredient needs a name.');
        const cat = g.category ?? 'other';
        if (!CATEGORIES.includes(cat)) throw new Error(`An ingredient's category must be one of: ${CATEGORIES.join(', ')}.`);
        return { name: text(g.name, 80, 'An ingredient name', true)!, quantity: text(g.quantity, 40, 'An ingredient quantity') ?? '', category: cat };
      });
    } else ingredients = existing ? this.recipeIngredients(existing) : [];
    if (!ingredients.length) throw new Error('A recipe needs at least one ingredient. Paste the ingredient list, one per line.');
    const steps = i.steps !== undefined ? i.steps : existing ? (JSON.parse(existing.steps) as string[]) : [];
    if (!Array.isArray(steps) || steps.length > 60 || steps.some((s) => typeof s !== 'string' || s.length > 600)) throw new Error('steps must be a list of up to 60 short steps.');
    return { title, sourceUrl, sourceKind, servings, minutes, ingredients, steps: steps.map((s) => s.trim()).filter(Boolean), notes: i.notes !== undefined ? text(i.notes, 1000, 'Notes') : existing?.notes ?? null };
  }

  createRecipe(i: RecipeInput, by: string): RecipeRow {
    const c = this.checkRecipe(i);
    const id = crypto.randomUUID();
    const now = this.now();
    this.d.db.prepare('INSERT INTO recipes (id, title, source_url, source_kind, servings, minutes, ingredients, steps, notes, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, c.title, c.sourceUrl, c.sourceKind, c.servings, c.minutes, JSON.stringify(c.ingredients), JSON.stringify(c.steps), c.notes, by, now, now);
    return this.getRecipe(id);
  }
  updateRecipe(id: string, patch: RecipeInput): RecipeRow {
    const r = this.getRecipe(id);
    const c = this.checkRecipe(patch, r);
    this.d.db.prepare('UPDATE recipes SET title=?, source_url=?, source_kind=?, servings=?, minutes=?, ingredients=?, steps=?, notes=?, updated_at=? WHERE id=?')
      .run(c.title, c.sourceUrl, c.sourceKind, c.servings, c.minutes, JSON.stringify(c.ingredients), JSON.stringify(c.steps), c.notes, this.now(), id);
    return this.getRecipe(id);
  }
  deleteRecipe(id: string): void { this.d.db.prepare('DELETE FROM recipes WHERE id = ?').run(id); }
  restoreRecipe(r: RecipeRow): void {
    const c = Object.keys(r);
    this.d.db.prepare(`INSERT OR REPLACE INTO recipes (${c.join(',')}) VALUES (${c.map(() => '?').join(',')})`).run(...(Object.values(r) as (string | number | null)[]));
  }
  recipeBySource(url: string): RecipeRow | null { return (this.d.db.prepare('SELECT * FROM recipes WHERE source_url = ?').get(url) as unknown as RecipeRow | undefined) ?? null; }

  /** Read one web page or YouTube video and work out its recipe. Nothing is saved. Throws a plain-words error when the page cannot be read or holds no recipe. */
  async draftFromUrl(rawUrl: string): Promise<ParsedRecipe> {
    const fetcher = this.d.web ?? fetchPage;
    let u: URL;
    try { u = new URL(rawUrl.trim()); } catch { throw new FetchError('That does not look like a web address. Paste the full link, starting with https://'); }
    const yt = youtubeId(u);
    if (yt) {
      const canonical = `https://www.youtube.com/watch?v=${yt}`;
      const page = await fetcher(canonical);
      const r = parseYoutubePage(page.text, canonical);
      if (!r) throw new FetchError('That video page could not be read. Paste the ingredients from the video instead.');
      if (!r.ingredients.length && r.links?.length) {
        // many creators put the full recipe on their own site and link to it from the description: follow up to three such links (public sites only, like every fetch)
        for (const link of r.links) {
          try {
            const p2 = await fetcher(link);
            const rec = parseRecipeHtml(p2.text, link);
            if (rec?.ingredients.length) {
              const host = new URL(link).hostname.replace(/^www\./, '');
              return { ...rec, title: rec.title || r.title, sourceUrl: canonical, sourceKind: 'youtube', links: [], warnings: [`The video description has no ingredient list, so the ingredients were taken from the recipe page it links to (${host}). Check they match the video.`, ...rec.warnings.filter((w) => !/standard way/.test(w) || true)] };
            }
          } catch { /* try the next link */ }
        }
      }
      return r;
    }
    const page = await fetcher(u.toString());
    const r = parseRecipeHtml(page.text, page.url);
    if (!r) throw new FetchError('No recipe was found on that page. Some sites hide the recipe from automatic readers: open it, copy the ingredient list, and paste it in instead.');
    return r;
  }

  /** The draft for pasted text: the owner (or the assistant, from text the owner gave it). */
  draftFromText(title: string, body: string, sourceUrl: string | null = null): ParsedRecipe { return parsePasted(title, body, sourceUrl); }

  /** Save a draft as a recipe. A recipe already saved from the same link is returned instead of being saved twice. */
  saveDraft(d: ParsedRecipe, by: string): { recipe: RecipeRow; alreadySaved: boolean } {
    const existing = d.sourceUrl ? this.recipeBySource(d.sourceUrl) : null;
    if (existing) return { recipe: existing, alreadySaved: true };
    if (!d.ingredients.length) throw new FetchError(`${d.warnings[0] ?? 'No ingredient list was found there.'} Nothing was saved.`);
    return { recipe: this.createRecipe({ title: d.title, sourceUrl: d.sourceUrl, sourceKind: d.sourceKind, servings: d.servings, minutes: d.minutes, ingredients: d.ingredients.map((g) => ({ name: g.name, quantity: g.quantity, category: g.category })), steps: d.steps }, by), alreadySaved: false };
  }

  // ---------- groceries ----------
  /** The shopping list for meals in a date range (default: the next 7 days) plus anything added by hand. Same ingredient on two meals becomes one line. */
  groceries(from: string | undefined, to: string | undefined, includeChecked = false): { from: string; to: string; categories: { category: Category; label: string; items: Record<string, unknown>[] }[]; count: number; mealsCovered: string[] } {
    const start = from && DATE.test(from) ? from : this.today();
    const end = to && DATE.test(to) ? to : addDays(start, 6);
    const rows = this.d.db.prepare(
      `SELECT g.*, m.title AS meal_title, m.date AS meal_date FROM grocery_items g LEFT JOIN meals m ON m.id = g.meal_id
       WHERE (g.meal_id IS NULL OR (m.date >= ? AND m.date <= ? AND m.status = 'planned' AND m.kind IN ('cook','other'))) ${includeChecked ? '' : 'AND g.checked = 0'} ORDER BY g.category, g.name`,
    ).all(start, end) as unknown as (GroceryRow & { meal_title: string | null; meal_date: string | null })[];
    const merged = new Map<string, { ids: string[]; name: string; quantities: string[]; category: Category; forMeals: string[]; checked: boolean; manual: boolean }>();
    for (const r of rows) {
      const k = `${r.category}|${norm(r.name)}|${r.meal_id ? 'm' : 'x'}${r.meal_id ? '' : r.id}`;
      const cur = merged.get(k) ?? { ids: [], name: r.name, quantities: [], category: r.category, forMeals: [], checked: Boolean(r.checked), manual: !r.meal_id };
      cur.ids.push(r.id);
      if (r.quantity) cur.quantities.push(r.quantity);
      if (r.meal_title && !cur.forMeals.includes(r.meal_title)) cur.forMeals.push(r.meal_title);
      cur.checked = cur.checked && Boolean(r.checked);
      merged.set(k, cur);
    }
    const cats = CATEGORIES.map((category) => ({
      category, label: CATEGORY_WORDS[category],
      items: [...merged.values()].filter((x) => x.category === category).map((x) => ({ ids: x.ids, name: x.name, quantity: x.quantities.join(' + ') || null, forMeals: x.forMeals, checked: x.checked, addedByHand: x.manual })),
    })).filter((c) => c.items.length);
    const mealsCovered = (this.d.db.prepare("SELECT title FROM meals WHERE date >= ? AND date <= ? AND status = 'planned' AND kind IN ('cook','other') ORDER BY date").all(start, end) as { title: string }[]).map((x) => x.title);
    return { from: start, to: end, categories: cats, count: cats.reduce((a, c) => a + c.items.length, 0), mealsCovered };
  }

  getItems(ids: string[]): GroceryRow[] {
    return ids.map((id) => this.d.db.prepare('SELECT * FROM grocery_items WHERE id = ?').get(id) as unknown as GroceryRow | undefined).filter((x): x is GroceryRow => Boolean(x));
  }

  /** Add things by hand, tick or untick, remove. Returns what is needed to undo it. */
  updateGroceries(op: { add?: IngredientInput[]; check?: string[]; uncheck?: string[]; remove?: string[] }, by: string): { added: GroceryRow[]; before: GroceryRow[] } {
    const now = this.now();
    const touched = [...(op.check ?? []), ...(op.uncheck ?? []), ...(op.remove ?? [])];
    const before = this.getItems(touched);
    if (before.length !== new Set(touched).size) throw new Error('One of those list items is not known.');
    const added: GroceryRow[] = [];
    this.d.db.exec('BEGIN');
    try {
      for (const g of op.add ?? []) {
        const name = text(g.name, 80, 'An item name', true)!;
        const cat = g.category ?? 'other';
        if (!CATEGORIES.includes(cat)) throw new Error(`category must be one of: ${CATEGORIES.join(', ')}.`);
        const id = crypto.randomUUID();
        this.d.db.prepare('INSERT INTO grocery_items (id, name, quantity, category, meal_id, checked, created_by, created_at, updated_at) VALUES (?,?,?,?,NULL,0,?,?,?)').run(id, name, text(g.quantity, 40, 'A quantity'), cat, by, now, now);
        added.push(this.getItems([id])[0]!);
      }
      for (const id of op.check ?? []) this.d.db.prepare('UPDATE grocery_items SET checked = 1, updated_at = ? WHERE id = ?').run(now, id);
      for (const id of op.uncheck ?? []) this.d.db.prepare('UPDATE grocery_items SET checked = 0, updated_at = ? WHERE id = ?').run(now, id);
      for (const id of op.remove ?? []) this.d.db.prepare('DELETE FROM grocery_items WHERE id = ?').run(id);
      this.d.db.exec('COMMIT');
    } catch (e) { this.d.db.exec('ROLLBACK'); throw e; }
    return { added, before };
  }

  restoreGroceries(u: { addedIds: string[]; before: GroceryRow[] }): void {
    this.d.db.exec('BEGIN');
    try {
      for (const id of u.addedIds) this.d.db.prepare('DELETE FROM grocery_items WHERE id = ?').run(id);
      for (const r of u.before) {
        this.d.db.prepare('DELETE FROM grocery_items WHERE id = ?').run(r.id);
        const c = Object.keys(r);
        this.d.db.prepare(`INSERT INTO grocery_items (${c.join(',')}) VALUES (${c.map(() => '?').join(',')})`).run(...(Object.values(r) as (string | number | null)[]));
      }
      this.d.db.exec('COMMIT');
    } catch (e) { this.d.db.exec('ROLLBACK'); throw e; }
  }

  describeDay(date: string): string { return formatLocal(localToUtc(`${date}T12:00`, this.homeTz()), this.homeTz()).split(',').slice(0, 2).join(','); }
}
