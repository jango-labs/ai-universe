// Owner administration. Passwords are typed into a hidden prompt; they are never accepted as arguments or logged.
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadConfig } from "./config.ts";
import { Store, type AppRecord } from "./store.ts";
import { hashPassword } from "./auth.ts";

const cfg = loadConfig(), store = new Store(cfg.dataDir);

function ask(q: string, hidden = false): Promise<string> {
  return new Promise((res) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) { (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s) => { if (s.includes(q)) process.stdout.write(s); }; }
    rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write("\n"); res(a); });
  });
}

async function readPassword(): Promise<string> {
  const a = await ask("Password (min 12 chars): ", true), b = await ask("Repeat password: ", true);
  if (a !== b) throw new Error("passwords do not match"); return a;
}

/** Seed from the local, uncommitted map in data/seed.json (launch/health URLs are private). */
function seed(file: string) {
  const apps = JSON.parse(readFileSync(file, "utf8")) as AppRecord[];
  store.saveApps(apps); console.log(`Saved ${apps.length} apps to ${cfg.dataDir}/apps.json`);
}

const cmd = process.argv[2];
if (cmd === "init-owner") {
  if (store.users().length) throw new Error("An owner already exists. Use reset-password.");
  const username = (await ask("Owner username: ")).trim();
  if (!username) throw new Error("username required");
  store.saveUsers([{ id: randomUUID(), username, admin: true, password: await hashPassword(await readPassword()), credentials: [], favorites: [], createdAt: new Date().toISOString() }]);
  console.log("Owner created. Sign in at /portal, then add a passkey from Account.");
} else if (cmd === "reset-password") {
  const users = store.users(), u = users[0]; if (!u) throw new Error("No owner. Run init-owner.");
  u.password = await hashPassword(await readPassword()); store.saveUsers(users); console.log("Password updated. Restart the server to end existing sessions.");
} else if (cmd === "seed" && process.argv[3]) { seed(process.argv[3]); }
else { console.log("Usage: npm run portal:cli -- init-owner | reset-password | seed <file.json>"); }
