import { spawnSync } from 'node:child_process';

/**
 * The Second Brain (JangoAI "brain" service). It already holds the Obsidian vault, the captured sources and a search index, and runs on this
 * Mac. The Hub only ever READS it, with the Brain's own read-only token (the same one its Claude Desktop connection uses), fetched from the
 * Keychain at call time and never stored, logged or shown. That token cannot change knowledge or reach the encrypted Protected store.
 */
export const BRAIN_URL = (process.env.HUB_BRAIN_URL ?? 'http://127.0.0.1:8710').replace(/\/$/, '');
export const BRAIN_KEYCHAIN_SERVICE = 'com.jango.brain';
export const BRAIN_READ_TOKEN = 'api_token_read';

export class BrainUnavailable extends Error {}

/** Where the read token comes from. Tests pass their own. */
export type TokenSource = () => string | null;

export const keychainToken: TokenSource = () => {
  const r = spawnSync('/usr/bin/security', ['find-generic-password', '-s', BRAIN_KEYCHAIN_SERVICE, '-a', BRAIN_READ_TOKEN, '-w'], { encoding: 'utf8', timeout: 5000 });
  if (r.status === 0) return r.stdout.replace(/\n$/, '') || null;
  return null;
};

export interface BrainClientOptions {
  url?: string;
  token?: TokenSource;
  /** How long a fetched token is reused. Short, so a rotated token is picked up quickly. */
  tokenTtlMs?: number;
  timeoutMs?: number;
  now?: () => number;
}

export class BrainClient {
  readonly url: string;
  private tokenSource: TokenSource;
  private ttl: number;
  private timeout: number;
  private now: () => number;
  private cached: { value: string | null; at: number } | null = null;

  constructor(o: BrainClientOptions = {}) {
    this.url = (o.url ?? BRAIN_URL).replace(/\/$/, '');
    this.tokenSource = o.token ?? keychainToken;
    this.ttl = o.tokenTtlMs ?? 30_000;
    this.timeout = o.timeoutMs ?? 20_000;
    this.now = o.now ?? Date.now;
  }

  private token(force = false): string | null {
    if (!force && this.cached && this.now() - this.cached.at < this.ttl && this.cached.value) return this.cached.value;
    const value = this.tokenSource();
    this.cached = { value, at: this.now() };
    return value;
  }

  /** Is the service answering? (/health is open and shows no content.) */
  async reachable(): Promise<{ running: boolean; state: string | null }> {
    try {
      const r = await fetch(`${this.url}/health`, { signal: AbortSignal.timeout(4000) });
      const j = (await r.json().catch(() => ({}))) as { status?: string };
      return { running: r.ok || r.status === 503, state: j.status ?? null };
    } catch { return { running: false, state: null }; }
  }

  hasToken(): boolean {
    try { return Boolean(this.token()); } catch { return false; }
  }

  async request<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = this.token(attempt > 0);
      if (!token) throw new BrainUnavailable('The Hub cannot find the Second Brain\'s read-only key in the Keychain, so it cannot read your notes. Start the Brain once (Jango AI) and try again.');
      let res: Response;
      try {
        res = await fetch(this.url + path, {
          method: opts.method ?? 'GET', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: opts.body === undefined ? undefined : JSON.stringify(opts.body), signal: AbortSignal.timeout(this.timeout),
        });
      } catch { throw new BrainUnavailable('The Second Brain is not answering on this Mac (is the Brain service running?). Nothing was changed.'); }
      if (res.status === 401 && attempt === 0) continue; // the key may have been rotated: read it again once
      const data = (await res.json().catch(() => ({}))) as { detail?: unknown };
      if (res.status === 401 || res.status === 403) throw new BrainUnavailable('The Second Brain refused the Hub\'s read-only key. If you rotated its keys, the Hub will pick up the new one on its own; otherwise check the Brain.');
      if (res.status === 404) throw new Error(typeof data.detail === 'string' ? data.detail : 'Not found in your Second Brain.');
      if (!res.ok) throw new Error(`The Second Brain returned ${res.status}.`);
      return data as T;
    }
    throw new BrainUnavailable('The Second Brain could not be read.');
  }

  search(body: { query: string; k?: number; object_types?: string[]; as_of?: string; include_history?: boolean }): Promise<any> {
    return this.request('/v1/search', { method: 'POST', body: { scopes: ['brain'], ...body } });
  }
  entity(ref: string, history = true): Promise<any> { return this.request(`/v1/entities/${encodeURIComponent(ref)}?include_history=${history}`); }
  related(ref: string, depth = 1): Promise<any> { return this.request(`/v1/entities/${encodeURIComponent(ref)}/relationships?depth=${depth}`); }
  sources(ref: string): Promise<any> { return this.request(`/v1/entities/${encodeURIComponent(ref)}/sources`); }
  readSource(id: string, locator?: string, maxChars = 3000): Promise<any> { return this.request(`/v1/read/${encodeURIComponent(id)}?max_chars=${maxChars}${locator ? `&locator=${encodeURIComponent(locator)}` : ''}`); }
  projects(status?: string): Promise<any> { return this.request(`/v1/projects${status ? `?status=${encodeURIComponent(status)}` : ''}`); }
  project(ref: string): Promise<any> { return this.request(`/v1/projects/${encodeURIComponent(ref)}`); }
  timeline(q: { start?: string; end?: string; kind?: string; limit?: number }): Promise<any> {
    const p = new URLSearchParams();
    if (q.start) p.set('start', q.start);
    if (q.end) p.set('end', q.end);
    if (q.kind) p.set('kind', q.kind);
    p.set('limit', String(q.limit ?? 40));
    return this.request(`/v1/timeline?${p}`);
  }
  dashboard(): Promise<any> { return this.request('/v1/dashboard'); }
  indexStatus(): Promise<any> { return this.request('/v1/index/status'); }
  health(): Promise<any> { return this.request('/v1/brain-health'); }
}
