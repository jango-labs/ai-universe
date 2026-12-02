import { randomBytes, scrypt, timingSafeEqual, createHash } from "node:crypto";
import { promisify } from "node:util";
import type { User } from "./store.ts";

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, opts: { N: number; maxmem: number }) => Promise<Buffer>;
const N = 16384;
export const MIN_PASSWORD = 12;

export async function hashPassword(pw: string): Promise<NonNullable<User["password"]>> {
  if (pw.length < MIN_PASSWORD) throw new Error(`password must be at least ${MIN_PASSWORD} characters`);
  const salt = randomBytes(16);
  return { salt: salt.toString("base64"), hash: (await scryptAsync(pw, salt, 32, { N, maxmem: 64 * 1024 * 1024 })).toString("base64"), n: N };
}

// Verified against a dummy hash when the user is unknown so timing does not reveal valid usernames.
const DUMMY = { salt: randomBytes(16).toString("base64"), hash: randomBytes(32).toString("base64"), n: N };
export async function verifyPassword(pw: string, rec: User["password"] | undefined): Promise<boolean> {
  const r = rec ?? DUMMY;
  const got = await scryptAsync(pw, Buffer.from(r.salt, "base64"), 32, { N: r.n, maxmem: 64 * 1024 * 1024 });
  const want = Buffer.from(r.hash, "base64");
  return timingSafeEqual(got, want) && !!rec;
}

export interface Session { userId: string; csrf: string; created: number; lastSeen: number }
const ABSOLUTE_MS = 12 * 3600_000, IDLE_MS = 2 * 3600_000;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Opaque 256-bit tokens; only the SHA-256 of a token is held server-side. In memory: a restart signs everyone out. */
export class Sessions {
  private map = new Map<string, Session>();
  private now: () => number;
  constructor(now: () => number = Date.now) { this.now = now; }
  create(userId: string) {
    const token = randomBytes(32).toString("base64url"), csrf = randomBytes(24).toString("base64url"), t = this.now();
    this.map.set(sha(token), { userId, csrf, created: t, lastSeen: t }); return { token, csrf };
  }
  get(token: string | undefined): Session | undefined {
    if (!token) return undefined; const k = sha(token), s = this.map.get(k); if (!s) return undefined;
    const t = this.now();
    if (t - s.created > ABSOLUTE_MS || t - s.lastSeen > IDLE_MS) { this.map.delete(k); return undefined; }
    s.lastSeen = t; return s;
  }
  destroy(token: string | undefined) { if (token) this.map.delete(sha(token)); }
  destroyUser(userId: string) { for (const [k, s] of this.map) if (s.userId === userId) this.map.delete(k); }
}

/** Failed-login throttle per key (username and IP): 5 failures in 15 min locks that key for 15 min. */
export class Throttle {
  private fails = new Map<string, { n: number; first: number; lockedUntil: number }>();
  private now: () => number; private max: number; private windowMs: number;
  constructor(now: () => number = Date.now, max = 5, windowMs = 15 * 60_000) { this.now = now; this.max = max; this.windowMs = windowMs; }
  locked(key: string): boolean { const f = this.fails.get(key); return !!f && f.lockedUntil > this.now(); }
  fail(key: string) {
    const t = this.now(); let f = this.fails.get(key);
    if (!f || t - f.first > this.windowMs) f = { n: 0, first: t, lockedUntil: 0 };
    f.n++; if (f.n >= this.max) f.lockedUntil = t + this.windowMs; this.fails.set(key, f);
  }
  clear(key: string) { this.fails.delete(key); }
}
