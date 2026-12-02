import type http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { App } from '../../app.ts';
import { agentTools } from '../../agents/schedule/prompt.ts';
import { AGENTS, agentDef } from '../../agents/registry.ts';
import { checkHealth } from '../../core/health.ts';
import { applyOnboarding, planOnboarding } from '../../core/onboarding.ts';
import { setupChecklist } from '../../core/ops.ts';
import { listGrants } from '../../core/permissions/grants.ts';
import { PUSHOVER_TOKEN_SECRET, PUSHOVER_USER_SECRET } from '../../core/notify/adapters.ts';
import { syncAll } from '../../services/sync.ts';
import { handleSystemApi, claudeSignedIn } from './system-api.ts';
import { handleTravelApi } from './travel-api.ts';
import { handlePhotographyApi } from './photography-api.ts';
import { handleHealthApi } from './health-api.ts';
import { handleCalendarApi } from './calendar-api.ts';
import { travelTools } from '../../agents/travel/prompt.ts';
import { ownerOf } from '../../agents/scope.ts';
import { healthTools } from '../../agents/health/prompt.ts';
import { photographyTools } from '../../agents/photography/prompt.ts';
import { knowledgeTools } from '../../agents/knowledge/prompt.ts';
import { mealsTools } from '../../agents/meals/prompt.ts';
import { homeTools } from '../../agents/home/prompt.ts';
import { purchasesTools } from '../../agents/purchases/prompt.ts';
import { financeTools } from '../../agents/finance/prompt.ts';
import { handlePurchasesApi } from './purchases-api.ts';
import { handleFinanceApi } from './finance-api.ts';
import { adminTools } from '../../agents/admin/prompt.ts';
import { handleHomeApi } from './home-api.ts';
import { handleAdminApi } from './admin-api.ts';
import { HANDSHAKES, handshakeUsage, messagesFor } from '../../core/handshake.ts';
import { handleMealsApi } from './meals-api.ts';
import { handleKnowledgeApi } from './knowledge-api.ts';
import { toolsFor } from '../../agents/scope.ts';

export interface ApiContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  device: { id: string; name: string; can_approve: number };
  body: Record<string, unknown>;
  secure: boolean;
  via: 'bearer' | 'cookie';
}

export const json = (res: http.ServerResponse, code: number, body: unknown): boolean => {
  const s = JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-length': Buffer.byteLength(s) });
  res.end(s);
  return true;
};

const ownerCtx = (c: ApiContext) => ({ agent: 'schedule', origin: 'user' as const, deviceId: c.device.id });
const bad = (c: ApiContext, msg: string, code = 400): boolean => json(c.res, code, { error: msg });
const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.slice(0, max) : '');

/** Things the owner does directly in the dashboard are recorded in the activity log like everything else. */
export function auditOwner(app: App, c: ApiContext, tool: string, what: string, target?: unknown): void {
  app.audit.write({ agent: 'owner', triggerKind: 'user', tool, permissionLevel: 'CONFIRM', confirmationRequired: false, actionPerformed: what, result: 'success', target, actorDevice: c.device.id });
}

export async function handleApi(app: App, c: ApiContext): Promise<boolean> {
  const { url, req, res } = c;
  const p = url.pathname;
  const m = req.method ?? 'GET';

  if (m === 'GET' && p === '/api/me') return json(res, 200, { device: { id: c.device.id, name: c.device.name }, serverTime: app.clock.now().toISOString(), timezone: app.plans.tz(), timeFormat: app.context.value<string>('profile', 'time_format') ?? '12h' });
  if (m === 'POST' && p === '/api/logout') {
    app.db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').run(app.clock.now().toISOString(), c.device.id);
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'hub_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
    res.end('{"ok":true}');
    return true;
  }

  // ---------- home ----------
  if (m === 'GET' && p === '/api/overview') {
    const plan = await app.plans.daily();
    const approvals = app.gateway.listConfirmations('pending').map((x) => ({ id: x.id, tool: x.tool, description: x.human_description, level: x.perm_class, undoable: Boolean(x.undoable), expiresAt: x.expires_at }));
    const brief = app.briefings.latest('daily');
    return json(res, 200, {
      today: plan, approvals, health: await checkHealth(app), brief: brief ? { text: brief.text, forDate: brief.for_date, source: brief.source } : null,
      counts: { reviewQueue: app.email.queue().length, proposals: app.context.stats().pendingProposals },
    });
  }

  // ---------- agents ----------
  if (m === 'GET' && p === '/api/agents') {
    const live = app.db.prepare("SELECT COUNT(*) AS n FROM pending_confirmations WHERE status='pending'").get() as { n: number };
    const last = app.db.prepare('SELECT MAX(ts_utc) AS t FROM audit_log').get() as { t: string | null };
    return json(res, 200, {
      agents: AGENTS.map((a) => ({
        id: a.id, number: a.number, name: a.name, status: a.status, purpose: a.purpose,
        ...(a.status === 'live' ? { tools: (a.id === 'purchases' ? purchasesTools(app.registry.list()) : a.id === 'finance' ? financeTools(app.registry.list()) : a.id === 'home' ? homeTools(app.registry.list()) : a.id === 'admin' ? adminTools(app.registry.list()) : a.id === 'health' ? healthTools(app.registry.list()) : a.id === 'photography' ? photographyTools(app.registry.list()) : a.id === 'knowledge' ? knowledgeTools(app.registry.list()) : a.id === 'meals' ? mealsTools(app.registry.list()) : a.id === 'travel' ? travelTools(app.registry.list()) : agentTools(app.registry.list())).length, standingPermissions: listGrants(app.db).filter((g) => g.agent === a.id).length, waitingForYou: a.id === 'health' || a.id === 'knowledge' ? 0 : a.id === 'home' || a.id === 'admin' || a.id === 'purchases' || a.id === 'finance' ? (app.db.prepare(`SELECT COUNT(*) AS n FROM pending_confirmations WHERE status='pending' AND tool LIKE '${a.id}\\_%' ESCAPE '\\'`).get() as { n: number }).n : a.id === 'meals' ? (app.db.prepare("SELECT COUNT(*) AS n FROM pending_confirmations WHERE status='pending' AND tool LIKE 'meals\\_%' ESCAPE '\\'").get() as { n: number }).n : a.id === 'photography' ? (app.db.prepare("SELECT COUNT(*) AS n FROM pending_confirmations WHERE status='pending' AND tool LIKE 'photography\\_%' ESCAPE '\\'").get() as { n: number }).n : a.id === 'travel' ? (app.db.prepare("SELECT COUNT(*) AS n FROM pending_confirmations WHERE status='pending' AND (tool LIKE 'travel\\_%' ESCAPE '\\' OR tool LIKE 'documents\\_%' ESCAPE '\\')").get() as { n: number }).n : live.n, lastActivity: last.t } : {}),
      })),
    });
  }
  // ---------- how the agents work together ----------
  if (m === 'GET' && p === '/api/ecosystem') {
    const usage = new Map(handshakeUsage(app.db, app.clock, 7).map((u) => [u.id, u]));
    return json(res, 200, {
      agents: AGENTS.map((x) => ({ id: x.id, number: x.number, name: x.name, status: x.status })),
      handshakes: HANDSHAKES.map((h) => ({ ...h, uses7d: usage.get(h.id)?.count ?? 0, lastAt: usage.get(h.id)?.lastAt ?? null, lastSummary: usage.get(h.id)?.lastSummary ?? null })),
      shared: [
        { name: 'Calendar', detail: 'One calendar; the Hub calendar holds everything the Hub adds.' },
        { name: 'Reminders', detail: 'One task list. Home and Personal Admin make ordinary tasks, so the Schedule agent plans them.' },
        { name: 'Document vault', detail: 'One encrypted vault, shared by Travel and Personal Admin; each sees only its own kinds of file.' },
        { name: 'Review Queue', detail: 'Things found in your email, held until you decide; Travel, Home and Personal Admin can draft from them.' },
        { name: 'Household and away periods', detail: 'Who lives with you, and when you are away. Set by Travel, used by Schedule, Meals, Photography and Home.' },
        { name: 'Second Brain', detail: 'Your notes, read only. Each agent sees only the kinds of note that are its business.' },
        { name: 'Notifications and activity log', detail: 'One set of quiet-hour and daily-limit rules, and one record of what every agent did.' },
      ],
    });
  }
  const am = /^\/api\/agents\/([a-z]+)$/.exec(p);
  if (m === 'GET' && am) {
    const def = agentDef(am[1]!);
    if (!def) return bad(c, 'No such agent.', 404);
    if (def.status !== 'live') return json(res, 200, { agent: def });
    const tools = (def.id === 'purchases' ? purchasesTools(app.registry.list()) : def.id === 'finance' ? financeTools(app.registry.list()) : def.id === 'home' ? homeTools(app.registry.list()) : def.id === 'admin' ? adminTools(app.registry.list()) : def.id === 'health' ? healthTools(app.registry.list()) : def.id === 'photography' ? photographyTools(app.registry.list()) : def.id === 'knowledge' ? knowledgeTools(app.registry.list()) : def.id === 'meals' ? mealsTools(app.registry.list()) : def.id === 'travel' ? travelTools(app.registry.list()) : agentTools(app.registry.list())).map((t) => ({ name: t.name, description: t.description, level: t.permClass, variesByItem: Boolean(t.classify), canBecomeAutomatic: Boolean(t.standingEligible && t.permClass === 'CONFIRM') }));
    const grants = listGrants(app.db).filter((g) => g.agent === def.id).map((g) => ({ id: g.id, description: g.description, tool: g.tool, scope: JSON.parse(g.scope_conditions), maxPerDay: g.max_per_day, expiresAt: g.expires_at, timesUsed: g.times_used, reviewDueAt: g.review_due_at }));
    return json(res, 200, {
      inbox: messagesFor(app.db, app.clock, def.id),
      agent: def, tools, standingPermissions: grants, recent: app.auditReport.query({ limit: 25 }), summaryToday: app.auditReport.summary().counts,
      preferences: app.context.effective(def.id).map((e) => ({ key: `${e.namespace}.${e.key}`, value: e.value, origin: e.origin })),
    });
  }

  // ---------- doing things: every tool goes through the Gateway ----------
  if (m === 'POST' && p === '/api/act') {
    const tool = str(c.body.tool, 80);
    const def = app.registry.get(tool);
    if (!def || ![...agentTools(app.registry.list()), ...travelTools(app.registry.list()), ...healthTools(app.registry.list()), ...photographyTools(app.registry.list()), ...knowledgeTools(app.registry.list()), ...mealsTools(app.registry.list()), ...homeTools(app.registry.list()), ...adminTools(app.registry.list()), ...purchasesTools(app.registry.list()), ...financeTools(app.registry.list())].some((t) => t.name === tool)) return bad(c, `There is no action called "${tool}".`);
    const r = await app.gateway.invoke(tool, c.body.args ?? {}, { ...ownerCtx(c), agent: ownerOf(tool), triggerRef: 'dashboard' });
    return json(res, 200, r);
  }
  if (m === 'GET' && p === '/api/confirmations') {
    return json(res, 200, app.gateway.listConfirmations('pending').map((x) => ({ id: x.id, tool: x.tool, description: x.human_description, level: x.perm_class, undoable: Boolean(x.undoable), expiresAt: x.expires_at, affected: JSON.parse(x.affected_parties) })));
  }
  const dm = /^\/api\/confirmations\/([0-9a-f-]{36})\/decide$/.exec(p);
  if (m === 'POST' && dm) {
    if (!c.device.can_approve) return bad(c, 'This device is not allowed to approve.', 403);
    const decision = c.body.decision;
    if (decision !== 'approve' && decision !== 'reject') return bad(c, 'decision must be approve or reject');
    return json(res, 200, await app.gateway.decide(dm[1]!, decision, { channel: 'device', name: c.device.name, deviceId: c.device.id }));
  }

  // ---------- calendars & lists (owner-only; the assistant can never change what it sees) ----------
  if (m === 'GET' && p === '/api/calendars') {
    let problem: string | null = null;
    let auth: { events: string; reminders: string } = { events: 'unknown', reminders: 'unknown' };
    try { auth = await app.calendar.backend.authStatus(); await app.calendar.discover(); await app.tasks.discoverLists(); } catch (e) { problem = (e as Error).message; }
    return json(res, 200, {
      problem, access: auth,
      calendars: app.calendar.allCalendars().map((x) => ({ id: x.id, name: x.name, account: x.account, access: x.access, isHub: Boolean(x.is_hub_calendar), planning: Boolean(x.include_in_planning), busyOnly: Boolean(x.busy_only), sensitivity: x.sensitivity_default, displayTitle: x.display_title })),
      lists: app.tasks.allLists(),
    });
  }
  if (m === 'POST' && p === '/api/calendars/authorize') {
    try { return json(res, 200, { access: await app.calendar.backend.requestAccess() }); } catch (e) { return bad(c, (e as Error).message); }
  }
  if (m === 'POST' && p === '/api/calendars/setup') {
    try { await app.calendar.setupHub(); await app.tasks.discoverLists(); auditOwner(app, c, 'calendars_setup', 'created the Hub calendar and Reminders lists'); return json(res, 200, { ok: true }); } catch (e) { return bad(c, (e as Error).message); }
  }
  if (m === 'POST' && p === '/api/calendars/include') {
    try {
      const access = str(c.body.access, 10);
      if (!['none', 'read', 'write'].includes(access)) return bad(c, 'access must be none, read or write');
      const row = app.calendar.setInclusion(str(c.body.id, 80), { access: access as 'none' | 'read' | 'write', planning: c.body.planning !== false, busyOnly: c.body.busyOnly === true, sensitivity: str(c.body.sensitivity, 30) || undefined, displayTitle: str(c.body.displayTitle, 40) || undefined });
      auditOwner(app, c, 'calendar_visibility', `set what the assistant may see of one calendar (${access})`, [row.id]);
      return json(res, 200, { ok: true });
    } catch (e) { return bad(c, (e as Error).message); }
  }
  if (m === 'POST' && p === '/api/reminder-lists/include') {
    try { await app.tasks.includeList(str(c.body.id, 80), c.body.included === true); auditOwner(app, c, 'reminders_visibility', 'changed which Reminders lists the Hub uses'); return json(res, 200, { ok: true }); } catch (e) { return bad(c, (e as Error).message); }
  }
  if (m === 'POST' && p === '/api/sync') return json(res, 200, await syncAll(app));

  // ---------- preferences & memory ----------
  if (m === 'GET' && p === '/api/preferences') return json(res, 200, { effective: app.context.effective('owner').map((e) => ({ key: `${e.namespace}.${e.key}`, namespace: e.namespace, name: e.key, value: e.value, origin: e.origin })) });
  if (m === 'POST' && p === '/api/preferences') {
    try {
      const f = app.context.setActive({ namespace: str(c.body.namespace, 30), key: str(c.body.key, 60), value: c.body.value, decidedBy: 'owner' });
      auditOwner(app, c, 'memory_set', 'saved a preference', [f.id]);
      return json(res, 200, { ok: true });
    } catch (e) { return bad(c, (e as Error).message); }
  }
  if (m === 'GET' && p === '/api/memory') {
    return json(res, 200, {
      facts: app.context.listFacts({ status: 'active' }).map((f) => ({ id: f.id, key: `${f.namespace}.${f.key}`, value: f.value, source: f.source, tag: f.sensitivity, confidence: f.confidence })),
      proposals: app.context.listFacts({ status: 'proposed' }).map((f) => ({ id: f.id, key: `${f.namespace}.${f.key}`, value: f.value, source: f.source, confidence: f.confidence, reason: f.reason })),
      items: app.memory.list().map((i) => ({ id: i.id, type: i.type, status: i.status, summary: i.summary })),
      patterns: app.patterns.list(),
    });
  }
  if (m === 'POST' && p === '/api/onboarding') {
    try {
      const plan = planOnboarding(app.context, c.body.answers);
      const n = applyOnboarding(app.context, plan);
      auditOwner(app, c, 'onboarding_load', 'saved your answers', { items: n });
      return json(res, 200, { applied: n });
    } catch (e) { return bad(c, (e as Error).message); }
  }

  // ---------- notifications ----------
  if (m === 'GET' && p === '/api/notifications') {
    return json(res, 200, {
      channels: app.notify.channelsConfigured(), quietHours: app.notify.quietHours(), quietNow: app.notify.inQuietHours(), budgets: app.notify.budgets(), mutes: app.notify.mutes(),
      pushoverSet: Boolean(app.secrets.get(PUSHOVER_TOKEN_SECRET) && app.secrets.get(PUSHOVER_USER_SECRET)),
      recent: app.notify.list(40).map((n) => ({ id: n.id, type: n.event_type, asked: n.requested_level, delivered: n.delivered_level, state: n.state, why: n.demoted_reason, title: n.title, at: n.created_at })),
    });
  }
  if (m === 'POST' && p === '/api/notify/pushover') {
    const t = str(c.body.token, 80).trim();
    const u = str(c.body.user, 80).trim();
    if (!/^[A-Za-z0-9]{20,40}$/.test(t) || !/^[A-Za-z0-9]{20,40}$/.test(u)) return bad(c, 'Those do not look like Pushover keys (20-40 letters and digits each). Copy them again from pushover.net.');
    app.secrets.set(PUSHOVER_TOKEN_SECRET, t);
    app.secrets.set(PUSHOVER_USER_SECRET, u);
    auditOwner(app, c, 'pushover_keys', 'stored the Pushover keys in the Keychain');
    return json(res, 200, { ok: true });
  }
  if (m === 'POST' && p === '/api/notify/test') {
    const level = c.body.critical === true ? 'critical' : 'important';
    const r = await app.notify.request({ agent: 'hub', level, eventType: level === 'critical' ? 'hard_deadline_today' : 'conflict', title: 'Test notification', body: 'This is a test from your Personal AI Hub.', dedupeKey: `test:${Date.now()}`, stateHash: String(Date.now()) });
    return json(res, 200, r);
  }

  // ---------- setup, health, activity ----------
  if (m === 'GET' && p === '/api/setup') {
    const installed = fs.existsSync(path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.personalaihub.hub.plist'));
    return json(res, 200, { items: await setupChecklist(app, { serviceInstalled: installed, modelSignedIn: claudeSignedIn() }) });
  }
  if (m === 'GET' && p === '/api/health') return json(res, 200, { problems: await checkHealth(app) });
  if (m === 'GET' && p === '/api/audit/summary') {
    const date = url.searchParams.get('date') ?? undefined;
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return bad(c, 'date must be YYYY-MM-DD');
    return json(res, 200, app.auditReport.summary(date, date ? [] : (await checkHealth(app)).map((x) => ({ what: `${x.what} ${x.fix}` }))));
  }
  if (m === 'GET' && p === '/api/audit/explain') return json(res, 200, app.auditReport.explain(str(url.searchParams.get('ref') ?? '', 80)));
  if (m === 'GET' && p === '/api/audit/recent') return json(res, 200, { rows: app.auditReport.query({ limit: Math.min(Number(url.searchParams.get('limit') ?? 50), 100) }) });
  if (m === 'GET' && p === '/api/brief/latest') {
    const b = app.briefings.latest(url.searchParams.get('type') === 'weekly' ? 'weekly' : undefined);
    if (b) app.briefings.markOpened(b.id);
    return json(res, 200, { brief: b ? { type: b.type, forDate: b.for_date, text: b.text, source: b.source, stale: Boolean(b.stale) } : null });
  }
  if (m === 'POST' && p === '/api/brief/generate') {
    const type = c.body.type === 'weekly' ? 'weekly' : c.body.type === 'evening' ? 'evening' : 'daily';
    const b = await app.briefings.generate(type, { deliver: false, force: true });
    return json(res, 200, { brief: { type: b.type, forDate: b.for_date, text: b.text, source: b.source } });
  }

  if (p.startsWith('/api/purchases')) { if (await handlePurchasesApi(app, c)) return true; }
  if (p.startsWith('/api/finance')) { if (await handleFinanceApi(app, c)) return true; }
  if (p.startsWith('/api/home')) { if (await handleHomeApi(app, c)) return true; }
  if (p.startsWith('/api/admin')) { if (await handleAdminApi(app, c)) return true; }
  if (p.startsWith('/api/meals')) { if (await handleMealsApi(app, c)) return true; }
  if (p.startsWith('/api/knowledge')) { if (await handleKnowledgeApi(app, c)) return true; }
  if (p.startsWith('/api/photography')) { if (await handlePhotographyApi(app, c)) return true; }
  if (p.startsWith('/api/travel') || p.startsWith('/api/documents')) { if (await handleTravelApi(app, c)) return true; }
  if (p.startsWith('/api/health')) { if (await handleHealthApi(app, c)) return true; }
  if (p.startsWith('/api/calendar/')) { if (await handleCalendarApi(app, c)) return true; }
  return handleSystemApi(app, c, { auditOwner });
}
