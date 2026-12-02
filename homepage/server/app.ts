import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import fstatic from "@fastify/static";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { Config } from "./config.ts";
import { Store, type AppRecord, type User } from "./store.ts";
import { Sessions, Throttle, verifyPassword } from "./auth.ts";
import { applyEdit } from "./validate.ts";

const COOKIE = "aiu_session", CHAL = "aiu_chal", SESSION_SECS = 12 * 3600;
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";

export interface Deps { store?: Store; sessions?: Sessions; throttle?: Throttle; probe?: (url: string) => Promise<boolean> }
type Chal = { challenge: string; expires: number; userId?: string };

/** Real probe: loopback only (enforced when the URL is saved), no redirects, body discarded, 2 s timeout. */
async function defaultProbe(url: string): Promise<boolean> {
  try { const r = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(2000) }); r.body?.cancel().catch(() => {}); return r.status < 500; } catch { return false; }
}

export function buildApp(cfg: Config, deps: Deps = {}): FastifyInstance {
  const store = deps.store ?? new Store(cfg.dataDir);
  const sessions = deps.sessions ?? new Sessions();
  const throttle = deps.throttle ?? new Throttle();
  const probe = deps.probe ?? defaultProbe;
  const challenges = new Map<string, Chal>();
  const audit = (event: string, who: string, ip: string) => {
    try { appendFileSync(join(cfg.dataDir, "audit.log"), `${new Date().toISOString()} ${event} user=${who} ip=${ip}\n`, { mode: 0o600 }); } catch { /* never block on logging */ }
  };

  const app = Fastify({ logger: false, trustProxy: true, bodyLimit: 64 * 1024 });
  app.register(cookie);
  app.register(rateLimit, { global: true, max: 300, timeWindow: "1 minute" });

  const hostOf = (h: string | undefined) => (h ?? "").toLowerCase().replace(/:\d+$/, "");
  const originOk = (origin: string) => { try { return cfg.rpOrigins.includes(origin) || cfg.allowedHosts.includes(new URL(origin).hostname); } catch { return false; } };

  app.addHook("onRequest", async (req, reply) => {
    if (!cfg.allowedHosts.includes(hostOf(req.headers.host))) return reply.code(421).send({ error: "Unknown host" });
    reply.header("Content-Security-Policy", CSP).header("X-Content-Type-Options", "nosniff").header("Referrer-Policy", "no-referrer")
      .header("X-Frame-Options", "DENY").header("Cross-Origin-Opener-Policy", "same-origin").header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (cfg.secureCookies) reply.header("Strict-Transport-Security", "max-age=31536000");
    if (req.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      const origin = req.headers.origin;
      if (!origin || !originOk(origin)) return reply.code(403).send({ error: "Bad origin" });
    }
  });

  app.setErrorHandler((err: { statusCode?: number; message?: string }, _req, reply) => {
    const code = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    reply.code(code).send({ error: code < 500 ? (err.message ?? "Bad request") : "Server error" });
  });

  const setSession = (reply: FastifyReply, userId: string) => {
    const { token, csrf } = sessions.create(userId);
    reply.setCookie(COOKIE, token, { httpOnly: true, sameSite: "strict", secure: cfg.secureCookies, path: "/", maxAge: SESSION_SECS });
    return csrf;
  };

  interface Authed { user: User; csrf: string; token: string }
  /** Server-side gate for every private endpoint: valid session, and a matching CSRF header on writes. */
  const auth = (req: FastifyRequest, reply: FastifyReply, write = false): Authed | undefined => {
    const token = req.cookies[COOKIE], s = sessions.get(token), user = s && store.users().find((u) => u.id === s.userId);
    if (!s || !user || !token) { reply.code(401).send({ error: "Not signed in" }); return undefined; }
    if (write && req.headers["x-csrf-token"] !== s.csrf) { reply.code(403).send({ error: "Bad CSRF token" }); return undefined; }
    return { user, csrf: s.csrf, token };
  };

  // ---- session & password login
  app.get("/api/session", async (req) => {
    const s = sessions.get(req.cookies[COOKIE]), user = s && store.users().find((u) => u.id === s.userId);
    return s && user ? { authenticated: true, username: user.username, admin: user.admin, csrf: s.csrf } : { authenticated: false };
  });

  app.post("/api/login", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = (req.body ?? {}) as { username?: unknown; password?: unknown };
    if (typeof b.username !== "string" || typeof b.password !== "string" || b.password.length > 256) return reply.code(400).send({ error: "Invalid request" });
    const name = b.username.trim().toLowerCase(), keys = [`u:${name}`, `ip:${req.ip}`];
    if (keys.some((k) => throttle.locked(k))) { audit("login-locked", name, req.ip); return reply.code(429).send({ error: "Too many attempts. Try again later." }); }
    const user = store.users().find((u) => u.username.toLowerCase() === name);
    const ok = await verifyPassword(b.password, user?.password);
    if (!ok || !user) { keys.forEach((k) => throttle.fail(k)); audit("login-fail", name, req.ip); return reply.code(401).send({ error: "Invalid credentials" }); }
    keys.forEach((k) => throttle.clear(k)); audit("login-ok", name, req.ip);
    return { authenticated: true, username: user.username, admin: user.admin, csrf: setSession(reply, user.id) };
  });

  app.post("/api/logout", async (req, reply) => {
    const a = auth(req, reply, true); if (!a) return;
    sessions.destroy(a.token); reply.clearCookie(COOKIE, { path: "/" }); audit("logout", a.user.username, req.ip); return { ok: true };
  });

  // ---- passkeys
  const putChal = (reply: FastifyReply, c: Omit<Chal, "expires">) => {
    const id = randomBytes(16).toString("base64url"); challenges.set(id, { ...c, expires: Date.now() + 5 * 60_000 });
    for (const [k, v] of challenges) if (v.expires < Date.now()) challenges.delete(k);
    reply.setCookie(CHAL, id, { httpOnly: true, sameSite: "strict", secure: cfg.secureCookies, path: "/api/webauthn", maxAge: 300 });
  };
  const takeChal = (req: FastifyRequest, reply: FastifyReply): Chal | undefined => {
    const id = req.cookies[CHAL]; reply.clearCookie(CHAL, { path: "/api/webauthn" });
    const c = id ? challenges.get(id) : undefined; if (id) challenges.delete(id);
    return c && c.expires > Date.now() ? c : undefined;
  };

  app.post("/api/webauthn/login/options", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (_req, reply) => {
    const opts = await generateAuthenticationOptions({ rpID: cfg.rpId, userVerification: "preferred" });
    putChal(reply, { challenge: opts.challenge }); return opts;
  });

  app.post("/api/webauthn/login/verify", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const c = takeChal(req, reply); const response = (req.body as { response?: { id?: string } } | undefined)?.response;
    if (!c || !response?.id) return reply.code(400).send({ error: "Challenge expired" });
    const users = store.users(), user = users.find((u) => u.credentials.some((x) => x.id === response.id)), cred = user?.credentials.find((x) => x.id === response.id);
    if (!user || !cred) { audit("passkey-fail", "unknown", req.ip); return reply.code(401).send({ error: "Invalid credentials" }); }
    try {
      const v = await verifyAuthenticationResponse({
        response: response as never, expectedChallenge: c.challenge, expectedOrigin: cfg.rpOrigins, expectedRPID: cfg.rpId,
        credential: { id: cred.id, publicKey: Buffer.from(cred.publicKey, "base64url"), counter: cred.counter, transports: cred.transports as never },
      });
      if (!v.verified) throw new Error("unverified");
      cred.counter = v.authenticationInfo.newCounter; store.saveUsers(users);
    } catch { audit("passkey-fail", user.username, req.ip); return reply.code(401).send({ error: "Invalid credentials" }); }
    audit("passkey-ok", user.username, req.ip);
    return { authenticated: true, username: user.username, admin: user.admin, csrf: setSession(reply, user.id) };
  });

  app.post("/api/webauthn/register/options", async (req, reply) => {
    const a = auth(req, reply, true); if (!a) return;
    const opts = await generateRegistrationOptions({
      rpName: "The AI Universe", rpID: cfg.rpId, userName: a.user.username, userID: new TextEncoder().encode(a.user.id), attestationType: "none",
      excludeCredentials: a.user.credentials.map((x) => ({ id: x.id })), authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
    });
    putChal(reply, { challenge: opts.challenge, userId: a.user.id }); return opts;
  });

  app.post("/api/webauthn/register/verify", async (req, reply) => {
    const a = auth(req, reply, true); if (!a) return;
    const c = takeChal(req, reply), body = (req.body ?? {}) as { response?: unknown; label?: unknown };
    if (!c || c.userId !== a.user.id || !body.response) return reply.code(400).send({ error: "Challenge expired" });
    try {
      const v = await verifyRegistrationResponse({ response: body.response as never, expectedChallenge: c.challenge, expectedOrigin: cfg.rpOrigins, expectedRPID: cfg.rpId });
      if (!v.verified) throw new Error("unverified");
      const users = store.users(), u = users.find((x) => x.id === a.user.id)!, info = v.registrationInfo.credential;
      u.credentials.push({ id: info.id, publicKey: Buffer.from(info.publicKey).toString("base64url"), counter: info.counter, transports: info.transports,
        label: typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 40) : "Passkey", createdAt: new Date().toISOString() });
      store.saveUsers(users); audit("passkey-added", u.username, req.ip); return { ok: true };
    } catch { return reply.code(400).send({ error: "Could not verify passkey" }); }
  });

  // ---- private data (every handler gates on a server-side session)
  app.get("/api/private/account", async (req, reply) => {
    const a = auth(req, reply); if (!a) return;
    return { username: a.user.username, hasPassword: !!a.user.password, credentials: a.user.credentials.map((c) => ({ id: c.id, label: c.label, createdAt: c.createdAt })) };
  });

  app.delete("/api/private/passkeys/:id", async (req, reply) => {
    const a = auth(req, reply, true); if (!a) return;
    const id = (req.params as { id: string }).id, users = store.users(), u = users.find((x) => x.id === a.user.id)!;
    if (!u.credentials.some((c) => c.id === id)) return reply.code(404).send({ error: "Not found" });
    if (!u.password && u.credentials.length < 2) return reply.code(409).send({ error: "Cannot remove your only sign-in method" });
    u.credentials = u.credentials.filter((c) => c.id !== id); store.saveUsers(users); audit("passkey-removed", u.username, req.ip); return { ok: true };
  });

  const view = (a: AppRecord, fav: Set<string>) => ({ ...a, favorite: fav.has(a.id) });
  app.get("/api/private/apps", async (req, reply) => {
    const a = auth(req, reply); if (!a) return;
    const fav = new Set(a.user.favorites);
    return { apps: store.apps().sort((x, y) => x.order - y.order).map((x) => view(x, fav)), admin: a.user.admin };
  });

  app.put("/api/private/apps/:id", async (req, reply) => {
    const a = auth(req, reply, true); if (!a) return;
    if (!a.user.admin) return reply.code(403).send({ error: "Owner only" });
    const apps = store.apps(), i = apps.findIndex((x) => x.id === (req.params as { id: string }).id);
    if (i < 0) return reply.code(404).send({ error: "Not found" });
    try { apps[i] = applyEdit(apps[i], (req.body ?? {}) as Record<string, unknown>, cfg.launchSuffixes); } catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
    store.saveApps(apps); statusCache = undefined; audit(`app-edit:${apps[i].id}`, a.user.username, req.ip); return view(apps[i], new Set(a.user.favorites));
  });

  app.put("/api/private/favorites/:id", async (req, reply) => {
    const a = auth(req, reply, true); if (!a) return;
    const id = (req.params as { id: string }).id, on = (req.body as { favorite?: unknown } | undefined)?.favorite === true;
    if (!store.apps().some((x) => x.id === id)) return reply.code(404).send({ error: "Not found" });
    const users = store.users(), u = users.find((x) => x.id === a.user.id)!;
    u.favorites = on ? [...new Set([...u.favorites, id])] : u.favorites.filter((f) => f !== id); store.saveUsers(users); return { ok: true };
  });

  type Avail = "available" | "unreachable" | "not-configured" | "unchecked";
  let statusCache: { at: number; value: Record<string, Avail> } | undefined;
  app.get("/api/private/status", async (req, reply) => {
    const a = auth(req, reply); if (!a) return;
    if (!statusCache || Date.now() - statusCache.at > 15_000) {
      const apps = store.apps();
      const entries = await Promise.all(apps.map(async (x): Promise<[string, Avail]> =>
        [x.id, !x.launchUrl ? "not-configured" : !x.healthUrl ? "unchecked" : (await probe(x.healthUrl)) ? "available" : "unreachable"]));
      statusCache = { at: Date.now(), value: Object.fromEntries(entries) };
    }
    return { checkedAt: new Date(statusCache.at).toISOString(), status: statusCache.value };
  });

  app.all("/api/*", async (_req, reply) => reply.code(404).send({ error: "Not found" }));

  // ---- static site (public bundle). The /portal shell holds no private data; data comes only from the endpoints above.
  if (existsSync(cfg.distDir)) {
    app.register(fstatic, { root: cfg.distDir, wildcard: false, index: ["index.html"] });
    app.setNotFoundHandler((req, reply) => (req.method === "GET" && !req.url.startsWith("/api/") ? reply.type("text/html").sendFile(req.url.split("?")[0].replace(/\/$/, "") === "/portal" ? "portal.html" : "index.html") : reply.code(404).send({ error: "Not found" })));
  }
  return app;
}
