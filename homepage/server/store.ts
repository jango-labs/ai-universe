import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Credential { id: string; publicKey: string; counter: number; transports?: string[]; label: string; createdAt: string }
export interface User {
  id: string; username: string; admin: boolean;
  password?: { salt: string; hash: string; n: number };
  credentials: Credential[]; favorites: string[]; createdAt: string;
}
export type AppStatus = "production" | "beta" | "prototype" | "planned" | "unavailable";
export interface AppRecord {
  id: string; title: string; description: string; category: string; status: AppStatus; tags: string[];
  publicVisible: boolean; publicDemoUrl?: string; launchUrl?: string; healthUrl?: string;
  image?: string; accessPolicy: "owner"; order: number;
  /** What the app itself enforces, shown to the owner so the portal never over-claims protection. */
  appAuth: string;
}

/** Tiny JSON store: 0700 directory, 0600 files, atomic replace. Private data never leaves the server. */
export class Store {
  private dir: string;
  constructor(dir: string) { this.dir = dir; mkdirSync(dir, { recursive: true, mode: 0o700 }); try { chmodSync(dir, 0o700); } catch { /* best effort */ } }
  private path(name: string) { return join(this.dir, name); }
  read<T>(name: string, fallback: T): T {
    const p = this.path(name); if (!existsSync(p)) return fallback;
    return JSON.parse(readFileSync(p, "utf8")) as T;
  }
  write(name: string, data: unknown) {
    const p = this.path(name), tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 }); renameSync(tmp, p);
  }
  users() { return this.read<User[]>("users.json", []); }
  saveUsers(u: User[]) { this.write("users.json", u); }
  apps() { return this.read<AppRecord[]>("apps.json", []); }
  saveApps(a: AppRecord[]) { this.write("apps.json", a); }
}
