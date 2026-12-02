import type { App } from '../../app.ts';
import { BrainUnavailable } from '../../services/knowledge/client.ts';
import { auditOwner, json, type ApiContext } from './api.ts';

const REF = /^[A-Za-z0-9._:-]{1,160}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The Knowledge page: searching and opening what is in the Second Brain. The owner reading directly, so the cloud-assistant switch does not apply.
 * Read-only: the only thing that can be changed here is that switch.
 */
export async function handleKnowledgeApi(app: App, c: ApiContext): Promise<boolean> {
  const { url, req, res } = c;
  const p = url.pathname;
  const m = req.method ?? 'GET';
  const kn = app.knowledge;
  const q = url.searchParams;
  const fail = (e: unknown): boolean => {
    const msg = (e as Error).message;
    return json(res, e instanceof BrainUnavailable ? 503 : /not found|no such|not in/i.test(msg) ? 404 : 400, { error: msg });
  };
  const ref = (): string | null => { const r = q.get('ref') ?? ''; return REF.test(r) ? r : null; };

  if (m === 'POST' && p === '/api/knowledge/settings') {
    if (typeof c.body.assistantAccess !== 'boolean') return json(res, 400, { error: 'Say whether the cloud AI may read your Second Brain (true or false).' });
    app.context.setActive({ namespace: 'knowledge', key: 'assistant_access', value: c.body.assistantAccess, decidedBy: 'owner' });
    auditOwner(app, c, 'knowledge_assistant_access', `${c.body.assistantAccess ? 'allowed' : 'blocked'} the cloud AI reading the Second Brain`);
    return json(res, 200, { ok: true, assistantAccess: c.body.assistantAccess });
  }
  if (m !== 'GET') return false;
  try {
    if (p === '/api/knowledge/status') return json(res, 200, { ...(await kn.status(true)), assistantAccess: Boolean(app.context.value<boolean>('knowledge', 'assistant_access')), brainUrl: kn.brain.url });
    if (p === '/api/knowledge/overview') return json(res, 200, await kn.overview());
    if (p === '/api/knowledge/search') {
      const query = (q.get('q') ?? '').trim();
      if (query.length < 2 || query.length > 400) return json(res, 400, { error: 'Type at least two letters to search.' });
      const types = (q.get('types') ?? '').split(',').filter((t) => /^[a-z_]{2,40}$/.test(t));
      const asOf = q.get('asOf');
      if (asOf && !DATE.test(asOf)) return json(res, 400, { error: 'The date must look like 2026-03-15.' });
      return json(res, 200, await kn.search({ query, types: types.length ? types : undefined, asOf: asOf ?? undefined, k: 12, includeHistory: q.get('history') === '1' }));
    }
    if (p === '/api/knowledge/note') { const r = ref(); return r ? json(res, 200, await kn.entity(r, true)) : json(res, 400, { error: 'Choose a note.' }); }
    if (p === '/api/knowledge/related') { const r = ref(); return r ? json(res, 200, await kn.related(r, 1)) : json(res, 400, { error: 'Choose a note.' }); }
    if (p === '/api/knowledge/sources') { const r = ref(); return r ? json(res, 200, { sources: await kn.sources(r) }) : json(res, 400, { error: 'Choose a note.' }); }
    if (p === '/api/knowledge/source') {
      const id = q.get('id') ?? '';
      return REF.test(id) ? json(res, 200, await kn.readSource(id, q.get('locator') ?? undefined, 4000)) : json(res, 400, { error: 'Choose a source.' });
    }
    if (p === '/api/knowledge/projects') return json(res, 200, { projects: await kn.projects(q.get('status') ?? undefined) });
    if (p === '/api/knowledge/project') { const r = ref(); return r ? json(res, 200, await kn.project(r)) : json(res, 400, { error: 'Choose a project.' }); }
    if (p === '/api/knowledge/timeline') {
      const start = q.get('start') ?? undefined, end = q.get('end') ?? undefined;
      if ((start && !DATE.test(start)) || (end && !DATE.test(end))) return json(res, 400, { error: 'Dates must look like 2026-03-15.' });
      return json(res, 200, { items: await kn.timeline({ start, end, kind: q.get('kind') ?? undefined, limit: 60 }) });
    }
  } catch (e) { return fail(e); }
  return false;
}
