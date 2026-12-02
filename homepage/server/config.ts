// All settings come from the environment; nothing private is committed. See docs/PORTAL.md.
import { join } from "node:path";

export interface Config {
  port: number;
  dataDir: string;
  distDir: string;
  /** Hostnames the Host header must match (blocks DNS rebinding / foreign hosts). */
  allowedHosts: string[];
  /** WebAuthn relying-party ID (a domain, e.g. the tailnet host; "localhost" in dev). */
  rpId: string;
  /** Exact origins that may complete a passkey ceremony. */
  rpOrigins: string[];
  /** Launch URLs must be https on one of these host suffixes (or loopback http). */
  launchSuffixes: string[];
  secureCookies: boolean;
}

const list = (v: string | undefined, d: string[]) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : d);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORTAL_PORT ?? 8861);
  return {
    port,
    dataDir: env.PORTAL_DATA_DIR ?? join(process.cwd(), "data"),
    distDir: env.PORTAL_DIST_DIR ?? join(process.cwd(), "dist"),
    allowedHosts: list(env.PORTAL_ALLOWED_HOSTS, ["localhost", "127.0.0.1"]),
    rpId: env.PORTAL_RP_ID ?? "localhost",
    rpOrigins: list(env.PORTAL_RP_ORIGINS, [`http://localhost:${port}`, "http://localhost:8860"]),
    launchSuffixes: list(env.PORTAL_LAUNCH_SUFFIXES, []),
    secureCookies: env.PORTAL_SECURE_COOKIES === "1",
  };
}
