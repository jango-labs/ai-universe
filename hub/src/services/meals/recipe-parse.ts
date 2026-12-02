/**
 * Turning a web page, a YouTube video description or pasted text into a recipe: title, servings, time, ingredients (split into amount and name,
 * guessed aisle) and steps. Pure functions with no network, so they are easy to test. Everything that comes from a page is untrusted text:
 * it is only ever kept as plain strings.
 */
import type { Category } from './service.ts';

export interface ParsedIngredient { name: string; quantity: string; category: Category; raw: string }
export interface ParsedRecipe {
  title: string; servings: number | null; minutes: number | null; ingredients: ParsedIngredient[]; steps: string[]; sourceUrl: string | null; sourceKind: 'web' | 'youtube' | 'pasted';
  /** Things the owner should know: nothing found, a guess, a missing amount. */
  warnings: string[];
  /** Video only: recipe pages the description links to, the likeliest first. Used when the description itself lists no ingredients. */
  links?: string[];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', frac12: '½', frac14: '¼', frac34: '¾', frac13: '⅓', frac23: '⅔', deg: '°', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…', times: '×' };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (m, e: string) => {
    if (e[0] === '#') { const n = e[1]!.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}
export const stripTags = (s: string): string => decodeEntities(s.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const clean = (s: unknown, max: number): string => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** "PT1H15M" -> 75. */
export function isoMinutes(v: unknown): number | null {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/i.exec(String(v ?? ''));
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  const mins = Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return mins > 0 && mins <= 2880 ? mins : null;
}

export function yieldNumber(v: unknown): number | null {
  const first = Array.isArray(v) ? v.find((x) => /\d/.test(String(x))) : v;
  const m = /\d+/.exec(String(first ?? ''));
  const n = m ? Number(m[0]) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 30 ? n : null;
}

// ---------- ingredients ----------
const VULGAR: Record<string, number> = { '¼': 0.25, '½': 0.5, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875 };
const NUM = String.raw`(?:\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?\s*[¼½¾⅓⅔⅛⅜⅝⅞]|[¼½¾⅓⅔⅛⅜⅝⅞]|\d+(?:\.\d+)?)`;
const UNITS = String.raw`(?:cups?|c\.|tablespoons?|tbsps?|tbs\.?|tbsp\.?|teaspoons?|tsps?|tsp\.?|ounces?|oz\.?|fl\.? oz\.?|pounds?|lbs?\.?|grams?|g|kilograms?|kg|milliliters?|ml|liters?|litres?|l|cloves?|cans?|tins?|packages?|packets?|pkgs?\.?|pinch(?:es)?|dash(?:es)?|slices?|sticks?|bunch(?:es)?|heads?|sprigs?|stalks?|jars?|bottles?|bags?|boxes?|quarts?|pints?|gallons?|handfuls?|cubes?|knobs?)`;
const QTY = new RegExp(String.raw`^\s*(${NUM}(?:\s*(?:-|–|—|to)\s*${NUM})?)(?:\s*\(([^)]*)\))?\s*(${UNITS}\b)?\s*(?:of\s+)?`, 'i');

function toNumber(s: string): number | null {
  const t = s.trim();
  let m = /^(\d+)\s+(\d+)\/(\d+)$/.exec(t); if (m) return Number(m[1]) + Number(m[2]) / Number(m[3]);
  m = /^(\d+)\/(\d+)$/.exec(t); if (m) return Number(m[2]) ? Number(m[1]) / Number(m[2]) : null;
  m = /^(\d+(?:\.\d+)?)\s*([¼½¾⅓⅔⅛⅜⅝⅞])$/.exec(t); if (m) return Number(m[1]) + VULGAR[m[2]!]!;
  if (VULGAR[t] !== undefined) return VULGAR[t]!;
  return /^\d+(?:\.\d+)?$/.test(t) ? Number(t) : null;
}
function fmt(n: number): string {
  const whole = Math.floor(n + 1e-9);
  const frac = n - whole;
  const known: [number, string][] = [[0, ''], [0.125, '1/8'], [0.25, '1/4'], [1 / 3, '1/3'], [0.375, '3/8'], [0.5, '1/2'], [0.625, '5/8'], [2 / 3, '2/3'], [0.75, '3/4'], [0.875, '7/8'], [1, '']];
  for (const [v, w] of known) if (Math.abs(frac - v) < 0.02) { const wh = v === 1 ? whole + 1 : whole; return w ? `${wh ? `${wh} ` : ''}${w}` : String(wh); }
  return String(Math.round(n * 100) / 100);
}

/** Multiply the first amount in a quantity ("1 1/2 cups", "2-3 cloves") by `factor`. Package sizes in brackets are left alone. Unreadable amounts are returned unchanged. */
export function scaleQuantity(q: string, factor: number): string {
  if (!q || !Number.isFinite(factor) || Math.abs(factor - 1) < 1e-9 || factor <= 0) return q;
  const m = new RegExp(String.raw`^(\s*)(${NUM})(?:(\s*(?:-|–|—|to)\s*)(${NUM}))?`, 'i').exec(q);
  if (!m) return q;
  const a = toNumber(m[2]!), b = m[4] ? toNumber(m[4]) : null;
  if (a === null || (m[4] && b === null)) return q;
  const scaled = (b === null ? a : b) * factor;
  return `${m[1]}${fmt(a * factor)}${m[4] ? `${m[3]}${fmt(b! * factor)}` : ''}${agree(q.slice(m[0].length), scaled > 1.0001)}`;
}

const SINGULAR: Record<string, string> = { cups: 'cup', cloves: 'clove', cans: 'can', slices: 'slice', sticks: 'stick', heads: 'head', pounds: 'pound', ounces: 'ounce', tablespoons: 'tablespoon', teaspoons: 'teaspoon', lbs: 'lb', bunches: 'bunch', pinches: 'pinch', sprigs: 'sprig', stalks: 'stalk', packages: 'package', jars: 'jar', bags: 'bag', tins: 'tin', cubes: 'cube' };
const PLURAL: Record<string, string> = Object.fromEntries(Object.entries(SINGULAR).map(([p, s]) => [s, p]));
/** After scaling "1 cups" becomes "1 cup" and "2 cup" becomes "2 cups". Only the unit right after the amount is touched. */
function agree(rest: string, plural: boolean): string {
  const m = /^(\s*(?:\([^)]*\)\s*)?)([A-Za-z]+)/.exec(rest);
  if (!m) return rest;
  const w = m[2]!.toLowerCase();
  const fixed = plural ? PLURAL[w] : SINGULAR[w];
  return fixed ? `${m[1]}${m[2]![0] === m[2]![0]!.toUpperCase() ? fixed[0]!.toUpperCase() + fixed.slice(1) : fixed}${rest.slice(m[0].length)}` : rest;
}

const AISLES: [Category, RegExp][] = [
  ['frozen', /\b(frozen|ice cream)\b/i],
  ['meat_fish', /\b(chicken|beef|pork|lamb|turkey|bacon|sausage|ham|steak|mince|ground (?:beef|pork|turkey|chicken)|salmon|tuna|shrimp|prawns?|cod|tilapia|fish|crab|lobster|scallops?|anchov\w+|prosciutto|chorizo|brisket|ribs?|veal)\b/i],
  ['dairy_eggs', /\b(milk|cream|butter|cheese|cheddar|mozzarella|parmesan|parmigiano|feta|ricotta|yogh?urt|eggs?|sour cream|buttermilk|ghee|mascarpone|half[- ]and[- ]half)\b/i],
  ['produce', /\b(onions?|garlic|ginger|tomato(?:es)?|potato(?:es)?|carrots?|celery|peppers?|bell pepper|jalape\w+|lettuce|spinach|kale|arugula|broccoli|cauliflower|zucchini|cucumbers?|mushrooms?|lemons?|limes?|oranges?|apples?|bananas?|avocados?|berries|strawberr\w+|blueberr\w+|cilantro|parsley|basil|mint|thyme|rosemary|dill|chives?|scallions?|green onions?|shallots?|leeks?|cabbage|squash|pumpkin|corn|peas|green beans|asparagus|eggplant|beets?|radish\w*|herbs?|sage|oregano fresh|mango|pineapple|grapes?|pears?|peaches?)\b/i],
  ['bakery', /\b(bread|buns?|rolls?|tortillas?|pita|naan|baguette|bagels?|croissants?|wraps?|brioche|sourdough|flatbread)\b/i],
  ['drinks', /\b(wine|beer|juice|soda|sparkling water|coffee|tea|vodka|rum|whiskey|bourbon|brandy|liqueur|sake|stock cubes?)\b/i],
  ['household', /\b(foil|parchment|paper towels?|plastic wrap|toothpicks?|skewers?|baking paper|cling film)\b/i],
  ['pantry', /\b(flour|sugar|salt|pepper|oil|olive oil|vinegar|rice|pasta|noodles?|spaghetti|beans?|lentils?|chickpeas?|stock|broth|soy sauce|sauce|paste|spices?|cumin|paprika|cinnamon|oregano|baking (?:soda|powder)|yeast|vanilla|honey|syrup|mustard|ketchup|mayo\w*|oats?|nuts?|almonds?|walnuts?|peanuts?|seeds?|coconut|canned|tomato sauce|cornstarch|breadcrumbs?|cocoa|chocolate|tahini|miso|curry|chili|chilli|cayenne|nutmeg|turmeric|bay leaves?|couscous|quinoa|tofu|water|extract|masala|garam|seasoning|saffron|sumac|allspice|cardamom|coriander|marinara|salsa|pesto|za'?atar|harissa|sriracha|tamarind|jaggery|ghee|lentil\w*|dal|dhal)\b/i],
];
export function guessAisle(name: string, quantity = ''): Category {
  if (/\b(salt|black pepper|white pepper|ground pepper|peppercorns?|pepper flakes|red pepper flakes|cayenne|paprika|chil[il]e? powder|crushed red pepper|tomato (?:paste|sauce|puree|purée|passata)|(?:crushed|diced|stewed|canned|whole peeled) tomatoes|broth|stock|bouillon)\b/i.test(name)) return 'pantry';
  if (/\b(coconut|almond|oat|soy|rice|cashew) (milk|cream)\b/i.test(name)) return 'pantry';
  if (/\b(cans?|tins?|jars?)\b/i.test(quantity) && !/\b(frozen)\b/i.test(name) && !/\b(chicken|beef|pork|tuna|salmon|milk|cream)\b/i.test(name)) return 'pantry';
  for (const [cat, re] of AISLES) if (re.test(name)) return cat;
  return 'other';
}

export function parseIngredient(rawLine: string): ParsedIngredient | null {
  const raw = clean(decodeEntities(rawLine).replace(/^[\s\-–—•*▢☐□✓✔✅▪◦·]+/, ''), 200);
  if (raw.length < 2 || !/[a-z]/i.test(raw)) return null;
  // "1 15 ounce can diced tomatoes" is one can that holds 15 ounces
  const pack = new RegExp(String.raw`^\s*(${NUM})\s+(\d+(?:\.\d+)?\s*(?:ounces?|oz\.?|fl\.? oz\.?|ml|grams?|g|pounds?|lbs?\.?|liters?|l))\s+((?:cans?|jars?|packages?|packets?|bottles?|bags?|boxes?|tins?)\b)\s*(?:of\s+)?`, 'i').exec(raw);
  const m = pack ? null : QTY.exec(raw);
  let quantity = '', rest = raw;
  if (pack) { quantity = clean(`${pack[1]} (${pack[2]!.trim()}) ${pack[3]}`, 40); rest = raw.slice(pack[0].length); }
  else if (m && (m[1] || m[3])) {
    quantity = clean(`${m[1]}${m[2] ? ` (${m[2]})` : ''}${m[3] ? ` ${m[3]}` : ''}`, 40);
    rest = raw.slice(m[0].length);
  }
  // keep the ingredient, drop the preparation: "garlic, finely minced" -> "garlic"; "(optional)" and similar notes go too
  let stripped = rest;
  for (let i = 0; i < 4 && /\([^()]*\)/.test(stripped); i++) stripped = stripped.replace(/\s*\([^()]*\)/g, ' '); // notes in brackets, even nested ones
  stripped = stripped.replace(/\s*\(.*$/, ' ').replace(/[()]/g, ' '); // an unclosed bracket ends the name
  let name = stripped.split(/,|;| - /)[0]!.replace(/^(?:of|a|an)\s+/i, '').replace(/\s+/g, ' ').trim();
  name = name.replace(/(?<=\w)\s+(?:(?:finely|roughly|thinly|freshly|coarsely|lightly)\s+)?(?:chopped|diced|minced|sliced|grated|melted|softened|beaten|peeled|shredded|cubed)\b.*$/i, '').trim(); // preparation, but never the start of the name ("diced tomatoes")
  if (!name) name = clean(rest, 80);
  const tail = /\s+(to taste|for garnish|for serving|for topping|as needed|optional|divided|plus more)$/i.exec(name);
  if (tail) { name = name.slice(0, tail.index).trim(); if (!quantity && /taste|needed/i.test(tail[1]!)) quantity = 'to taste'; }
  name = name.replace(/^(?:large|medium|small|big)\s+/i, '').trim();
  if (!name) return null;
  return { name: clean(name, 80), quantity, category: guessAisle(name, quantity), raw };
}

const HEADING_LINE = /^\s*(?:optional|toppings?|garnish(?:es)?|to serve|for serving|serving suggestions?|notes?|equipment|special equipment|tools?|instructions?|directions?|method|for the [\w\s]+:?)\b/i;
/** Lines that are headings or notes rather than ingredients ("Toppings. Choose your favorites!") are left out and reported through `skipped`. */
export function parseIngredientLines(lines: string[], skipped: string[] = []): ParsedIngredient[] {
  const out: ParsedIngredient[] = [];
  for (const l of lines) {
    const t = clean(l, 200);
    if (HEADING_LINE.test(t) && !LOOKS_LIKE_AMOUNT.test(t)) { if (t) skipped.push(t); continue; }
    if (/[:.!]$/.test(t) && !LOOKS_LIKE_AMOUNT.test(t) && t.split(' ').length <= 6) { skipped.push(t); continue; }
    const p = parseIngredient(l);
    if (p) out.push(p); else if (t) skipped.push(t);
    if (out.length >= 60) break;
  }
  return out;
}

// ---------- a web page ----------
const asArray = <T>(v: T | T[] | undefined | null): T[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

function recipeNodes(json: unknown): Record<string, any>[] {
  const out: Record<string, any>[] = [];
  const visit = (n: any, depth = 0): void => {
    if (!n || typeof n !== 'object' || depth > 6) return;
    if (Array.isArray(n)) { n.forEach((x) => visit(x, depth + 1)); return; }
    const t = asArray(n['@type']).map((x: unknown) => String(x).toLowerCase());
    if (t.includes('recipe')) out.push(n);
    if (n['@graph']) visit(n['@graph'], depth + 1);
    if (n.mainEntity) visit(n.mainEntity, depth + 1);
    if (n.itemListElement) visit(n.itemListElement, depth + 1);
  };
  visit(json);
  return out;
}

function stepsOf(v: unknown): string[] {
  const out: string[] = [];
  const visit = (n: any, depth = 0): void => {
    if (depth > 4 || out.length >= 40) return;
    if (typeof n === 'string') { const t = stripTags(n); if (t) out.push(...t.split(/\n+/).map((x) => x.trim()).filter(Boolean)); return; }
    if (Array.isArray(n)) { n.forEach((x) => visit(x, depth + 1)); return; }
    if (n && typeof n === 'object') { if (n.itemListElement) visit(n.itemListElement, depth + 1); else if (n.text) visit(n.text, depth + 1); else if (n.name) visit(n.name, depth + 1); }
  };
  visit(v);
  return out.map((s) => clean(s, 400)).slice(0, 40);
}

/** schema.org/Recipe JSON-LD is on nearly every recipe site; fall back to microdata and common "ingredient" list markup. */
export function parseRecipeHtml(html: string, sourceUrl: string | null): ParsedRecipe | null {
  const warnings: string[] = [];
  let node: Record<string, any> | null = null;
  for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { const found = recipeNodes(JSON.parse(m[1]!.trim().replace(/^<!--|-->$/g, ''))); if (found.length) { node = found[0]!; break; } } catch { /* a broken block is skipped */ }
  }
  let title = '', lines: string[] = [], steps: string[] = [], servings: number | null = null, minutes: number | null = null;
  if (node) {
    title = clean(stripTags(String(node.name ?? '')), 120);
    lines = asArray<unknown>(node.recipeIngredient ?? node.ingredients).map((x) => stripTags(String(x)));
    steps = stepsOf(node.recipeInstructions);
    servings = yieldNumber(node.recipeYield);
    minutes = isoMinutes(node.totalTime) ?? ((isoMinutes(node.prepTime) ?? 0) + (isoMinutes(node.cookTime) ?? 0) || null);
  }
  if (!lines.length) {
    const micro = [...html.matchAll(/<[^>]+itemprop=["'](?:recipeIngredient|ingredients)["'][^>]*>([\s\S]*?)<\/[a-z0-9]+>/gi)].map((m) => stripTags(m[1]!));
    const marked = micro.length ? micro : [...html.matchAll(/<li[^>]*class=["'][^"']*ingredient[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi)].map((m) => stripTags(m[1]!));
    if (marked.length) { lines = marked; if (!node) warnings.push('This page does not label its recipe in a standard way, so the ingredients were picked out of its list; check them.'); }
  }
  if (!title) title = clean(stripTags(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i.exec(html)?.[1] ?? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? ''), 120);
  if (!lines.length) return null;
  if (!steps.length) steps = [...html.matchAll(/<li[^>]*class=["'][^"']*(?:instruction|direction|method|step)[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi)].map((m) => clean(stripTags(m[1]!), 400)).filter(Boolean).slice(0, 40);
  const skipped: string[] = [];
  const ingredients = parseIngredientLines(lines, skipped);
  if (!ingredients.length) return null;
  if (skipped.length) warnings.push(`${skipped.length} line${skipped.length === 1 ? '' : 's'} in the ingredient list looked like a heading or note and ${skipped.length === 1 ? 'was' : 'were'} left out: ${skipped.slice(0, 3).map((x) => `“${x.slice(0, 60)}”`).join(', ')}. Add anything you need.`);
  if (!servings) warnings.push('No number of servings was found; amounts are as written.');
  return { title: title || 'Untitled recipe', servings, minutes, ingredients, steps, sourceUrl, sourceKind: 'web', warnings };
}

// ---------- YouTube ----------
export function youtubeId(u: URL): string | null {
  const host = u.hostname.replace(/^www\.|^m\./, '');
  if (host === 'youtu.be') return /^[\w-]{11}$/.test(u.pathname.slice(1)) ? u.pathname.slice(1) : null;
  if (host === 'youtube.com' || host === 'music.youtube.com') {
    const v = u.searchParams.get('v');
    if (v && /^[\w-]{11}$/.test(v)) return v;
    const m = /^\/(?:shorts|embed|live)\/([\w-]{11})/.exec(u.pathname);
    return m ? m[1]! : null;
  }
  return null;
}

const ING_HEAD = /^(?:#+\s*)?(?:the\s+)?(?:ingredients?|what you(?:'|’)?ll need|you(?:'|’)?ll need|you will need|shopping list|for the [\w\s]+)\s*:?\s*$/i;
const STEP_HEAD = /^(?:#+\s*)?(?:instructions?|directions?|method|steps?|how to (?:make|cook)|preparation|procedure)\s*:?\s*$/i;
const LOOKS_LIKE_AMOUNT = new RegExp(String.raw`^[\s\-–•*▢☐□✓✔✅▪◦·]*(?:${NUM})\s*(?:${UNITS}\b)?`, 'i');

/** Pull an ingredient list (and steps, if present) out of a video description. Creators write them in many ways; this handles the common ones and says when it finds nothing. */
export function parseDescription(description: string): { ingredients: ParsedIngredient[]; steps: string[]; guessed: boolean } {
  const lines = description.replace(/\r/g, '').split('\n').map((l) => l.trim());
  let ing: string[] = [], steps: string[] = [], guessed = false;
  const stop = (l: string): boolean => STEP_HEAD.test(l) || /^(?:follow|subscribe|music|links?|connect|socials?|check out|business|disclaimer|timestamps?|chapters?|support|equipment|my (?:gear|kitchen)|affiliate)\b/i.test(l) || /^https?:\/\//i.test(l) || /^\d{1,2}:\d{2}\s/.test(l);
  const start = lines.findIndex((l) => ING_HEAD.test(l));
  if (start >= 0) {
    let blanks = 0;
    for (let i = start + 1; i < lines.length; i++) {
      const l = lines[i]!;
      if (!l) { if (++blanks >= 2 || (ing.length >= 3 && !lines[i + 1]?.match(LOOKS_LIKE_AMOUNT) && !/^[\-–•*▢☐□]/.test(lines[i + 1] ?? ''))) break; continue; }
      blanks = 0;
      if (stop(l)) break;
      if (ING_HEAD.test(l)) continue; // "For the sauce:" sub-heads
      if (l.length > 140) break;
      ing.push(l);
    }
  } else {
    // no heading: the longest run of lines that start with an amount
    let best: string[] = [], cur: string[] = [];
    for (const l of [...lines, '']) { if (l && LOOKS_LIKE_AMOUNT.test(l) && !/^\d{1,2}:\d{2}/.test(l) && l.length <= 140) cur.push(l); else if (!l && cur.length && cur.length < 2) cur = cur; else { if (cur.length > best.length) best = cur; cur = []; } }
    if (best.length >= 3) { ing = best; guessed = true; }
  }
  const si = lines.findIndex((l) => STEP_HEAD.test(l));
  if (si >= 0) for (let i = si + 1; i < lines.length && steps.length < 40; i++) { const l = lines[i]!; if (!l) continue; if (stop(l) && !STEP_HEAD.test(l)) break; steps.push(clean(l.replace(/^\s*(?:\d+[.)]|[\-–•*])\s*/, ''), 400)); }
  return { ingredients: parseIngredientLines(ing), steps, guessed };
}

const SKIP_HOSTS = /(^|\.)(youtube\.com|youtu\.be|instagram\.com|facebook\.com|fb\.com|tiktok\.com|twitter\.com|x\.com|patreon\.com|amazon\.[a-z.]+|amzn\.[a-z]+|paypal\.com|discord\.gg|discord\.com|spotify\.com|apple\.com|pinterest\.com|linkedin\.com|twitch\.tv|snapchat\.com|shopify\.com|teespring\.com|etsy\.com)$/i;
/** Web links in a description that could be the full recipe: ones introduced by "recipe", "printable", "full" and the like come first; social and shop links are skipped. */
export function descriptionLinks(description: string): string[] {
  const out: { url: string; score: number }[] = [];
  for (const line of description.replace(/\r/g, '').split('\n')) {
    for (const m of line.matchAll(/https?:\/\/[^\s<>"')\]]+/gi)) {
      const url = m[0].replace(/[.,;:!?]+$/, '');
      let u: URL;
      try { u = new URL(url); } catch { continue; }
      if (SKIP_HOSTS.test(u.hostname) || out.some((x) => x.url === url)) continue;
      out.push({ url, score: /\b(recipe|printable|full|written|ingredients?|instructions?|directions?|blog|read)\b/i.test(line) ? 2 : /\.(jpe?g|png|gif|pdf|zip)$/i.test(u.pathname) ? -1 : 0 });
    }
  }
  return out.filter((x) => x.score >= 0).sort((a, b) => b.score - a.score).map((x) => x.url).slice(0, 3);
}

export function parseYoutubePage(html: string, sourceUrl: string): ParsedRecipe | null {
  let title = '', description = '';
  const pr = /ytInitialPlayerResponse\s*=\s*(\{[\s\S]*?\})\s*;\s*(?:var\s|<\/script>)/.exec(html);
  if (pr) { try { const j = JSON.parse(pr[1]!); title = clean(j?.videoDetails?.title, 120); description = String(j?.videoDetails?.shortDescription ?? ''); } catch { /* fall through to the page's own tags */ } }
  if (!description) {
    const m = /"shortDescription":"((?:[^"\\]|\\.)*)"/.exec(html);
    if (m) { try { description = JSON.parse(`"${m[1]}"`); } catch { /* ignore */ } }
  }
  if (!title) title = clean(stripTags(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i.exec(html)?.[1] ?? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/ - YouTube$/, ''), 120);
  if (!description) description = decodeEntities(/<meta[^>]+(?:property|name)=["'](?:og:description|description)["'][^>]+content=["']([^"']*)/i.exec(html)?.[1] ?? '');
  const d = parseDescription(description);
  const warnings: string[] = [];
  if (!d.ingredients.length) warnings.push('The video description has no ingredient list, so nothing could be filled in. Paste the ingredients from the video or its pinned comment instead.');
  else if (d.guessed) warnings.push('The description has no "Ingredients" heading, so the lines that start with an amount were used; check them.');
  if (!title && !d.ingredients.length) return null;
  warnings.push('Only the video description was read (not the spoken words), and no steps are available unless the creator wrote them there.');
  return { title: title || 'Video recipe', servings: null, minutes: null, ingredients: d.ingredients, steps: d.steps, sourceUrl, sourceKind: 'youtube', warnings, links: d.ingredients.length ? [] : descriptionLinks(description) };
}

// ---------- pasted text ----------
/** The owner (or the assistant, from what the owner pasted) gives an ingredient list, one per line. Lines that look like headings or steps are ignored. */
export function parsePasted(title: string, text: string, sourceUrl: string | null = null): ParsedRecipe {
  const d = parseDescription(text);
  const plain = text.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter((l) => l && !ING_HEAD.test(l) && !STEP_HEAD.test(l));
  const ingredients = d.ingredients.length ? d.ingredients : parseIngredientLines(plain);
  const warnings: string[] = [];
  if (!ingredients.length) warnings.push('No ingredients could be read from that text.');
  return { title: clean(title, 120) || 'Untitled recipe', servings: null, minutes: null, ingredients, steps: d.steps, sourceUrl, sourceKind: 'pasted', warnings };
}
