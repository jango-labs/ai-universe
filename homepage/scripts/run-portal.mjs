// Started by launchd (com.jango.aiuniverse.portal). Reads private settings from data/portal.env (mode 0600, not committed), then runs the
// owner-only portal on loopback with its log in data/portal.log. Written in Node because macOS lets Node, but not launchd or bash, use the Desktop folder.
import { readFileSync, openSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env, PORTAL_DATA_DIR: path.join(root, "data"), PORTAL_DIST_DIR: path.join(root, "dist") };
for (const line of readFileSync(path.join(root, "data", "portal.env"), "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim();
}
const log = openSync(path.join(root, "data", "portal.log"), "a", 0o600);
const child = spawn(process.execPath, ["server/index.ts"], { cwd: root, env, stdio: ["ignore", log, log] });
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => process.exit(code ?? 1));
