// Throwaway portal backend for LOCAL design work on /portal: node tools/portal-preview.mjs [port=8862]
// Creates a temporary data folder with SYNTHETIC apps (placeholder example.invalid addresses) and a test-only owner, then runs the real portal
// server on loopback. It never reads the real data/ folder, real addresses, or real credentials. Stop it with Ctrl+C (the temp folder is removed).
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { Store } from "../server/store.ts";
import { hashPassword } from "../server/auth.ts";

const port = process.argv[2] ?? "8862";
const TEST_USER = "preview-owner", TEST_PASSWORD = "test-only-passphrase-12"; // throwaway, only valid for this temp instance
const dir = mkdtempSync(join(tmpdir(), "aiu-preview-"));
const P = "https://example.invalid/";
const app = (id, title, description, category, order, appAuth, extra = {}) => ({ id, title, description, category, status: "production", tags: [], publicVisible: false, accessPolicy: "owner", order, appAuth, launchUrl: P + id, healthUrl: "http://127.0.0.1:9/", ...extra });
writeFileSync(join(dir, "apps.json"), JSON.stringify([
  app("personal-ai-hub", "Personal AI Hub", "Agents for the day.", "Personal assistant", 1, "Device pairing with a one-time code."),
  app("ai-photovault", "AI PhotoVault", "Your photography library.", "Photography", 2, "Own sign-in with password and two-step verification."),
  app("second-brain", "Second Brain", "Notes that connect.", "Knowledge", 3, "Own sign-in screen with a PIN."),
  app("prompt-library", "Prompt Library", "Every good prompt, findable.", "Knowledge", 4, "No sign-in of its own: tailnet access only."),
  app("govcon-intelligence", "GovCon Intelligence", "Federal contracting, read closely.", "Government contracting", 5, "Opens inside the Hub.", { launchUrl: undefined }),
  app("geofusion", "GeoFusion AI", "Many signals, one map.", "Geospatial", 6, "No sign-in of its own: tailnet access only."),
], null, 2));
const store = new Store(dir);
store.saveUsers([{ id: "u1", username: TEST_USER, admin: true, password: await hashPassword(TEST_PASSWORD), credentials: [], favorites: [], createdAt: new Date().toISOString() }]);
console.log(`Preview portal API on http://127.0.0.1:${port}  (user: ${TEST_USER}, password: ${TEST_PASSWORD}; throwaway)\nPoint the dev server at it:  PORTAL_PROXY_TARGET=http://127.0.0.1:${port} npm run dev -- --port <free port>   then open /portal`);
const child = spawn(process.execPath, ["server/index.ts"], { stdio: "inherit", env: { ...process.env, PORTAL_PORT: port, PORTAL_DATA_DIR: dir, PORTAL_ALLOWED_HOSTS: "localhost,127.0.0.1", PORTAL_DIST_DIR: join(dir, "none"), PORTAL_SECURE_COOKIES: "" } });
const stop = () => { child.kill(); rmSync(dir, { recursive: true, force: true }); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop); child.on("exit", stop);
