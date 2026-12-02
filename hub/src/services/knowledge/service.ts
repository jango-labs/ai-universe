import type { Clock } from '../../core/clock.ts';
import { BrainClient, BrainUnavailable } from './client.ts';

const trim = (s: unknown, n: number): string => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const arr = <T = any>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** Which kinds of Second Brain note each agent may see (note: "album" in the Brain is your record collection, not photo albums). The Knowledge agent and the owner see everything the read key can reach. */
export const BRAIN_DOMAINS: Record<string, readonly string[] | null> = {
  knowledge: null,
  meals: ['recipe', 'restaurant', 'preference', 'product', 'place', 'event'],
  purchases: ['product', 'equipment', 'home_asset', 'vehicle', 'purchase', 'preference'],
  home: ['home_asset', 'product', 'place', 'equipment', 'warranty'],
  admin: ['product', 'home_asset', 'vehicle', 'warranty', 'purchase', 'subscription'],
  photography: ['photography_location', 'photography_technique', 'equipment', 'place', 'trip', 'event'],
};

export interface BrainStatus {
  connected: boolean;
  running: boolean;
  keyFound: boolean;
  state: string | null;
  message: string;
  notes: number | null;
  facts: number | null;
  lastIndexed: string | null;
  openReviews: number | null;
}

/** The Hub's reading side of the Second Brain: search, open, follow links, read where it came from. Read-only by construction. */
export class KnowledgeService {
  readonly brain: BrainClient;
  private clock: Clock;
  private statusCache: { at: number; value: BrainStatus } | null = null;

  constructor(brain: BrainClient, clock: Clock) {
    this.brain = brain;
    this.clock = clock;
  }

  domainOf(agent: string | undefined): readonly string[] | null {
    return agent && agent in BRAIN_DOMAINS ? BRAIN_DOMAINS[agent]! : null;
  }

  async status(force = false): Promise<BrainStatus> {
    const nowMs = this.clock.now().getTime();
    if (!force && this.statusCache && nowMs - this.statusCache.at < 30_000) return this.statusCache.value;
    const reach = await this.brain.reachable();
    const keyFound = this.brain.hasToken();
    let value: BrainStatus = { connected: false, running: reach.running, keyFound, state: reach.state, message: '', notes: null, facts: null, lastIndexed: null, openReviews: null };
    if (!reach.running) value.message = 'The Second Brain is not running on this Mac.';
    else if (!keyFound) value.message = 'The Brain is running, but the Hub cannot find its read-only key in the Keychain.';
    else {
      try {
        const idx = await this.brain.indexStatus();
        let reviews: number | null = null;
        try { reviews = (await this.brain.dashboard())?.needs_review?.open ?? null; } catch { /* the overview is a bonus */ }
        value = { ...value, connected: true, message: reach.state === 'ok' ? 'Connected.' : `Connected (the Brain reports "${reach.state ?? 'unknown'}").`, notes: idx.by_kind?.note ?? idx.nodes ?? null, facts: idx.by_kind?.fact ?? null, lastIndexed: idx.last_sync ?? null, openReviews: reviews };
      } catch (e) { value.message = (e as Error).message; }
    }
    this.statusCache = { at: nowMs, value };
    return value;
  }

  /** One line for the assistant's instructions: facts about the connection only, never any note text. */
  async statusLine(): Promise<string> {
    try {
      const s = await this.status();
      return s.connected ? `Connected to the Second Brain: about ${s.notes ?? '?'} notes and ${s.facts ?? '?'} recorded facts, last indexed ${s.lastIndexed ?? 'unknown'}.` : `NOT connected: ${s.message}`;
    } catch { return 'Connection status unknown.'; }
  }

  async search(q: { query: string; k?: number; types?: string[]; asOf?: string; includeHistory?: boolean }, agent?: string): Promise<{ results: Record<string, unknown>[]; count: number; degraded: string | null }> {
    const domain = this.domainOf(agent);
    let types = q.types?.length ? q.types : undefined;
    if (domain) {
      types = types ? types.filter((t) => domain.includes(t)) : [...domain];
      if (!types.length) throw new Error(`This assistant can only look at notes of these kinds: ${domain.join(', ')}.`);
    }
    const r = await this.brain.search({ query: q.query, k: Math.min(Math.max(q.k ?? 8, 1), 15), object_types: types, as_of: q.asOf, include_history: q.includeHistory });
    const results = arr(r.evidence).map((e: any) => ({
      ref: e.object_id, title: trim(e.title, 120), type: e.object_type, text: trim(e.text, 420), state: e.state, confidence: e.confidence,
      from: e.effective_from ?? null, to: e.effective_to ?? null, sources: arr(e.sources).slice(0, 3).map((s: any) => (typeof s === 'string' ? s : s.source_id ?? s.id)),
    }));
    return { results, count: results.length, degraded: r.diagnostics?.degraded ?? null };
  }

  async entity(ref: string, includeHistory: boolean, agent?: string): Promise<Record<string, unknown>> {
    const e = await this.brain.entity(ref, includeHistory);
    const domain = this.domainOf(agent);
    if (domain && !domain.includes(e.type)) throw new Error('That note is not one this assistant can open.');
    const known = new Set(['id', 'type', 'title', 'aliases', 'status', 'created', 'updated', 'schema_version', 'tags', 'summary', 'facts', 'relationships', 'backlinks', 'body']);
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(e)) if (!known.has(k) && v !== null && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) extra[k] = typeof v === 'string' ? trim(v, 200) : v;
    return {
      ref: e.id, type: e.type, title: trim(e.title, 160), aliases: arr(e.aliases).slice(0, 8), status: e.status, updated: e.updated, tags: arr(e.tags).slice(0, 12), summary: e.summary ? trim(e.summary, 400) : null,
      details: extra,
      facts: arr(e.facts).slice(0, 25).map((f: any) => ({
        statement: trim(f.statement, 300), state: f.state, confidence: f.confidence, from: f.effective_from ?? null, to: f.effective_to ?? null, supersededBy: f.superseded_by ?? null,
        evidence: arr(f.evidence).slice(0, 2).map((x: any) => ({ source: x.source_id, title: trim(x.source_title, 80), type: x.source_type, capturedAt: x.captured_at, excerpt: trim(x.excerpt, 160) })),
      })),
      relationships: arr(e.relationships).slice(0, 25).map((r: any) => (typeof r === 'string' ? r : { type: r.type ?? r.predicate, to: r.target ?? r.to ?? r.object_id, title: trim(r.title, 80) })),
      linkedFrom: arr(e.backlinks).slice(0, 25).map((r: any) => (typeof r === 'string' ? r : { ref: r.id ?? r.object_id, title: trim(r.title, 80), type: r.type })),
      body: e.body ? trim(e.body, 1800) : null,
    };
  }

  async related(ref: string, depth: number, agent?: string): Promise<Record<string, unknown>> {
    if (this.domainOf(agent)) await this.entity(ref, false, agent); // the starting note must itself be one this agent may see
    const r = await this.brain.related(ref, Math.min(Math.max(depth, 1), 2));
    const domain = this.domainOf(agent);
    const nodes = arr(r.nodes).filter((n: any) => !domain || domain.includes(n.type));
    const ids = new Set(nodes.map((n: any) => n.id));
    return { root: r.root, notes: nodes.slice(0, 40).map((n: any) => ({ ref: n.id, title: trim(n.title, 100), type: n.type })), links: arr(r.edges).filter((x: any) => ids.has(x.source ?? x.from) && ids.has(x.target ?? x.to)).slice(0, 60) };
  }

  async sources(ref: string): Promise<Record<string, unknown>[]> {
    return arr(await this.brain.sources(ref)).slice(0, 15).map((s: any) => ({ sourceId: s.source_id, title: trim(s.title, 120), type: s.source_type, capturedAt: s.captured_at, yourNote: s.user_context ? trim(s.user_context, 200) : null, factsSupported: arr(s.facts).length }));
  }

  async readSource(id: string, locator: string | undefined, maxChars: number): Promise<Record<string, unknown>> {
    const want = Math.min(Math.max(maxChars, 200), 8000);
    // the Brain returns nothing for a very small limit, so ask for a useful amount and cut to what was wanted
    const r = await this.brain.readSource(id, locator, Math.max(want, 1500));
    const segments = arr(r.segments).slice(0, 8).map((s: any) => ({ locator: s.locator, text: String(s.text ?? '').slice(0, want) }));
    return {
      sourceId: r.source_id, title: trim(r.title, 120), type: r.source_type, capturedAt: r.captured_at, yourNote: r.user_context ? trim(r.user_context, 200) : null, segments,
      moreAvailable: Boolean(r.truncated) || segments.some((x: { text: string }, i: number) => String(arr(r.segments)[i]?.text ?? '').length > want),
      ...(arr(r.warnings).length ? { warnings: arr(r.warnings).slice(0, 3).map((w: unknown) => trim(typeof w === 'string' ? w : JSON.stringify(w), 160)) } : {}),
      ...(segments.length ? {} : { note: 'The Brain has no readable text for this source (for example an image or a file it did not extract).' }),
    };
  }

  async projects(status?: string): Promise<Record<string, unknown>[]> {
    return arr(await this.brain.projects(status)).slice(0, 40).map((p: any) => ({ ref: p.id, title: trim(p.title, 120), status: p.status, goal: p.goal ? trim(p.goal, 200) : null, nextActions: arr(p.next_actions).slice(0, 5).map((a: any) => trim(typeof a === 'string' ? a : a.text ?? a.title, 160)), updated: p.updated }));
  }

  async project(ref: string): Promise<Record<string, unknown>> {
    const p = await this.brain.project(ref);
    const refs = (v: unknown) => arr(v).slice(0, 15).map((x: any) => (typeof x === 'string' ? { title: trim(x, 100) } : { ref: x.id ?? x.object_id, title: trim(x.title, 100), type: x.type }));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(p)) {
      if (v === null || v === undefined) continue;
      out[k] = Array.isArray(v) ? refs(v) : typeof v === 'string' ? trim(v, 400) : typeof v === 'number' || typeof v === 'boolean' ? v : undefined;
    }
    return out;
  }

  async timeline(q: { start?: string; end?: string; kind?: string; limit?: number }): Promise<Record<string, unknown>[]> {
    return arr(await this.brain.timeline({ ...q, limit: Math.min(Math.max(q.limit ?? 30, 1), 80) })).map((t: any) => ({ ref: t.object_id, title: trim(t.title, 120), type: t.type, kind: t.kind, date: t.date, end: t.end ?? null, occurrence: t.occurrence, status: t.status }));
  }

  /** A short picture of what is going on in the Brain: coming up, active projects, what was added lately, what needs your review. */
  async overview(): Promise<Record<string, unknown>> {
    const d = await this.brain.dashboard();
    return {
      comingUp: arr(d.upcoming).slice(0, 8).map((t: any) => ({ ref: t.object_id, title: trim(t.title, 100), type: t.type, date: t.date, end: t.end ?? null, status: t.status })),
      activeProjects: arr(d.projects).slice(0, 8).map((p: any) => ({ ref: p.id, title: trim(p.title, 100), status: p.status })),
      recentlyAdded: arr(d.recent_knowledge).slice(0, 8).map((k: any) => ({ ref: k.id, title: trim(k.title, 100), type: k.type, updated: k.updated })),
      recentCaptures: arr(d.recent_captures).slice(0, 5).map((c: any) => ({ sourceId: c.source_id, title: trim(c.title, 100), type: c.source_type, capturedAt: c.captured_at })),
      needsReview: d.needs_review?.open ?? 0,
      tripsToConfirm: arr(d.confirm_trips).slice(0, 5).map((t: any) => trim(t.title, 100)),
      renewalsDue: arr(d.renewals).slice(0, 5).map((w: any) => ({ title: trim(w.title, 100), date: w.date ?? w.expires ?? null })),
    };
  }
}

export { BrainUnavailable };
