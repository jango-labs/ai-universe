import type { AppRecord, AppStatus } from "./store.ts";

const STATUSES: AppStatus[] = ["production", "beta", "prototype", "planned", "unavailable"];
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Launch URLs: https on an allowlisted host suffix, or http on loopback. Never credentials, never other schemes. */
export function checkLaunchUrl(raw: string, suffixes: string[]): string {
  let u: URL; try { u = new URL(raw); } catch { throw new Error("launchUrl is not a valid URL"); }
  if (u.username || u.password) throw new Error("launchUrl must not contain credentials");
  const host = u.hostname.toLowerCase();
  if (u.protocol === "http:" && LOOPBACK.has(host)) return u.toString();
  if (u.protocol !== "https:") throw new Error("launchUrl must be https (or loopback http)");
  if (!suffixes.some((s) => host === s || host.endsWith(`.${s}`))) throw new Error("launchUrl host is not in the allowed suffix list");
  return u.toString();
}

/** Health probes are SSRF-sensitive: loopback http only, no credentials, no redirects followed by the prober. */
export function checkHealthUrl(raw: string): string {
  let u: URL; try { u = new URL(raw); } catch { throw new Error("healthUrl is not a valid URL"); }
  if (u.protocol !== "http:" || !LOOPBACK.has(u.hostname.toLowerCase())) throw new Error("healthUrl must be http on loopback");
  if (u.username || u.password) throw new Error("healthUrl must not contain credentials");
  return u.toString();
}

const str = (v: unknown, max: number, name: string) => {
  if (typeof v !== "string" || v.trim().length === 0 || v.length > max) throw new Error(`${name} must be 1–${max} characters`);
  return v.trim();
};

/** Validates an owner edit. Only whitelisted, typed fields are accepted; id is immutable. */
export function applyEdit(cur: AppRecord, body: Record<string, unknown>, suffixes: string[]): AppRecord {
  const next: AppRecord = { ...cur };
  if ("title" in body) next.title = str(body.title, 80, "title");
  if ("description" in body) next.description = str(body.description, 600, "description");
  if ("category" in body) next.category = str(body.category, 40, "category");
  if ("appAuth" in body) next.appAuth = str(body.appAuth, 200, "appAuth");
  if ("status" in body) { if (!STATUSES.includes(body.status as AppStatus)) throw new Error("invalid status"); next.status = body.status as AppStatus; }
  if ("tags" in body) {
    if (!Array.isArray(body.tags) || body.tags.length > 12) throw new Error("tags must be an array of up to 12");
    next.tags = body.tags.map((t) => str(t, 30, "tag"));
  }
  if ("publicVisible" in body) { if (typeof body.publicVisible !== "boolean") throw new Error("publicVisible must be boolean"); next.publicVisible = body.publicVisible; }
  if ("order" in body) { if (!Number.isInteger(body.order) || (body.order as number) < 0 || (body.order as number) > 999) throw new Error("order must be an integer 0–999"); next.order = body.order as number; }
  if ("launchUrl" in body) next.launchUrl = body.launchUrl ? checkLaunchUrl(String(body.launchUrl), suffixes) : undefined;
  if ("healthUrl" in body) next.healthUrl = body.healthUrl ? checkHealthUrl(String(body.healthUrl)) : undefined;
  if ("publicDemoUrl" in body) {
    if (body.publicDemoUrl) { const u = new URL(String(body.publicDemoUrl)); if (u.protocol !== "https:" || u.username || u.password) throw new Error("publicDemoUrl must be plain https"); next.publicDemoUrl = u.toString(); } else next.publicDemoUrl = undefined;
  }
  return next;
}
