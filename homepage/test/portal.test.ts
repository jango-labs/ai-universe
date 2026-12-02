import { beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "../server/app.ts";
import { loadConfig } from "../server/config.ts";
import { Store, type AppRecord } from "../server/store.ts";
import { Sessions, Throttle, hashPassword } from "../server/auth.ts";
import { checkHealthUrl, checkLaunchUrl } from "../server/validate.ts";

const ORIGIN = "http://localhost:8861", TEST_PW = "test-only-passphrase-12";
const SUFFIX = ["example-tailnet.ts.net"];
const rec = (over: Partial<AppRecord> = {}): AppRecord => ({ id: "a1", title: "App One", description: "d", category: "Test", status: "production", tags: [], publicVisible: false, accessPolicy: "owner", order: 1, appAuth: "test", ...over });

async function setup(admin = true) {
  const dir = mkdtempSync(join(tmpdir(), "aiu-"));
  const store = new Store(dir);
  store.saveUsers([{ id: "u1", username: "owner", admin, password: await hashPassword(TEST_PW), credentials: [], favorites: [], createdAt: "" }]);
  store.saveApps([rec({ launchUrl: "https://app.example-tailnet.ts.net/", healthUrl: "http://127.0.0.1:9/" }), rec({ id: "a2", title: "Two", order: 2 })]);
  const cfg = { ...loadConfig({ PORTAL_DATA_DIR: dir, PORTAL_DIST_DIR: join(dir, "none"), PORTAL_LAUNCH_SUFFIXES: SUFFIX.join(",") }) };
  const app = buildApp(cfg, { store, throttle: new Throttle(), probe: async (u) => u.includes(":9/") });
  return { app, store };
}
const post = (app: ReturnType<typeof buildApp>, url: string, payload: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url, payload: payload as object, headers: { origin: ORIGIN, host: "localhost:8861", ...headers } });
async function login(app: ReturnType<typeof buildApp>) {
  const r = await post(app, "/api/login", { username: "owner", password: TEST_PW });
  expect(r.statusCode).toBe(200);
  return { cookie: `aiu_session=${r.cookies.find((c) => c.name === "aiu_session")!.value}`, csrf: r.json().csrf as string };
}

describe("private endpoints require a server-side session", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => { ctx = await setup(); });
  it("rejects every private route when signed out", async () => {
    for (const [method, url] of [["GET", "/api/private/apps"], ["GET", "/api/private/status"], ["GET", "/api/private/account"], ["PUT", "/api/private/apps/a1"], ["PUT", "/api/private/favorites/a1"]] as const) {
      const r = await ctx.app.inject({ method, url, headers: { host: "localhost:8861", origin: ORIGIN }, payload: method === "PUT" ? {} : undefined });
      expect(r.statusCode, url).toBe(401);
      expect(r.body).not.toMatch(/example-tailnet|launchUrl|127\.0\.0\.1/);
    }
  });
  it("session endpoint leaks nothing when signed out", async () => {
    const r = await ctx.app.inject({ method: "GET", url: "/api/session", headers: { host: "localhost:8861" } });
    expect(r.json()).toEqual({ authenticated: false });
  });
  it("returns apps (with private launch URLs) only after login", async () => {
    const { cookie } = await login(ctx.app);
    const r = await ctx.app.inject({ method: "GET", url: "/api/private/apps", headers: { cookie, host: "localhost:8861" } });
    expect(r.statusCode).toBe(200); expect(r.json().apps[0].launchUrl).toContain("example-tailnet");
  });
});

describe("login hardening", () => {
  it("uses one generic error and locks after repeated failures", async () => {
    const { app } = await setup();
    const bad = await post(app, "/api/login", { username: "nobody", password: "x".repeat(14) });
    const bad2 = await post(app, "/api/login", { username: "owner", password: "x".repeat(14) });
    expect(bad.json()).toEqual(bad2.json()); expect(bad.statusCode).toBe(401);
    for (let i = 0; i < 4; i++) await post(app, "/api/login", { username: "owner", password: "y".repeat(14) });
    const locked = await post(app, "/api/login", { username: "owner", password: TEST_PW });
    expect(locked.statusCode).toBe(429);
  });
  it("sets an HttpOnly, SameSite=Strict cookie", async () => {
    const { app } = await setup();
    const r = await post(app, "/api/login", { username: "owner", password: TEST_PW });
    const c = r.cookies.find((x) => x.name === "aiu_session")!;
    expect(c.httpOnly).toBe(true); expect(String(c.sameSite).toLowerCase()).toBe("strict");
  });
  it("rejects missing or foreign Origin and unknown Host", async () => {
    const { app } = await setup();
    expect((await app.inject({ method: "POST", url: "/api/login", payload: { username: "a", password: "b" }, headers: { host: "localhost:8861" } })).statusCode).toBe(403);
    expect((await post(app, "/api/login", { username: "a", password: "b" }, { origin: "https://evil.example" })).statusCode).toBe(403);
    expect((await post(app, "/api/login", { username: "a", password: "b" }, { host: "evil.example" })).statusCode).toBe(421);
  });
  it("sends security headers", async () => {
    const { app } = await setup();
    const r = await app.inject({ method: "GET", url: "/api/session", headers: { host: "localhost:8861" } });
    expect(r.headers["content-security-policy"]).toContain("script-src 'self'"); expect(r.headers["x-frame-options"]).toBe("DENY");
  });
});

describe("writes: CSRF, authorization, validation", () => {
  it("requires the CSRF header", async () => {
    const { app } = await setup(); const { cookie, csrf } = await login(app);
    const base = { method: "PUT" as const, url: "/api/private/apps/a1", payload: { title: "New" }, headers: { cookie, origin: ORIGIN, host: "localhost:8861" } };
    expect((await app.inject(base)).statusCode).toBe(403);
    expect((await app.inject({ ...base, headers: { ...base.headers, "x-csrf-token": csrf } })).json().title).toBe("New");
  });
  it("lets only the owner edit metadata", async () => {
    const { app } = await setup(false); const { cookie, csrf } = await login(app);
    const r = await app.inject({ method: "PUT", url: "/api/private/apps/a1", payload: { title: "X" }, headers: { cookie, origin: ORIGIN, host: "localhost:8861", "x-csrf-token": csrf } });
    expect(r.statusCode).toBe(403);
  });
  it("rejects unsafe launch URLs on edit", async () => {
    const { app } = await setup(); const { cookie, csrf } = await login(app);
    for (const bad of ["javascript:alert(1)", "https://user:pw@app.example-tailnet.ts.net/", "https://evil.example/", "http://app.example-tailnet.ts.net/"]) {
      const r = await app.inject({ method: "PUT", url: "/api/private/apps/a1", payload: { launchUrl: bad }, headers: { cookie, origin: ORIGIN, host: "localhost:8861", "x-csrf-token": csrf } });
      expect(r.statusCode, bad).toBe(400);
    }
  });
  it("logout invalidates the session", async () => {
    const { app } = await setup(); const { cookie, csrf } = await login(app);
    await app.inject({ method: "POST", url: "/api/logout", headers: { cookie, origin: ORIGIN, host: "localhost:8861", "x-csrf-token": csrf } });
    expect((await app.inject({ method: "GET", url: "/api/private/apps", headers: { cookie, host: "localhost:8861" } })).statusCode).toBe(401);
  });
});

describe("status checks", () => {
  it("reports available / unchecked / not-configured without exposing URLs", async () => {
    const { app } = await setup(); const { cookie } = await login(app);
    const r = await app.inject({ method: "GET", url: "/api/private/status", headers: { cookie, host: "localhost:8861" } });
    expect(r.json().status).toEqual({ a1: "available", a2: "not-configured" }); expect(r.body).not.toMatch(/127\.0\.0\.1|http/);
  });
});

describe("validators and sessions", () => {
  it("health URLs are loopback http only (SSRF guard)", () => {
    expect(() => checkHealthUrl("http://127.0.0.1:8851/")).not.toThrow();
    for (const u of ["http://169.254.169.254/", "https://127.0.0.1/", "http://example.com/", "http://user:p@127.0.0.1/", "file:///etc/passwd"]) expect(() => checkHealthUrl(u), u).toThrow();
  });
  it("launch URLs need https + allowed suffix (or loopback http)", () => {
    expect(() => checkLaunchUrl("https://x.example-tailnet.ts.net:8443/", SUFFIX)).not.toThrow();
    expect(() => checkLaunchUrl("http://127.0.0.1:3000/", SUFFIX)).not.toThrow();
    expect(() => checkLaunchUrl("https://example-tailnet.ts.net.evil.com/", SUFFIX)).toThrow();
  });
  it("sessions expire when idle", () => {
    let t = 0; const s = new Sessions(() => t); const { token } = s.create("u");
    expect(s.get(token)).toBeDefined(); t += 3 * 3600_000; expect(s.get(token)).toBeUndefined();
  });
});
