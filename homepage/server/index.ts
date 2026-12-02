import { loadConfig } from "./config.ts";
import { buildApp } from "./app.ts";

const cfg = loadConfig();
const app = buildApp(cfg);
// Loopback only. Remote access, if ever approved, is via `tailscale serve` (Phase 3), never a direct bind.
await app.listen({ host: "127.0.0.1", port: cfg.port });
console.log(`AI Universe portal on http://127.0.0.1:${cfg.port} (data: ${cfg.dataDir})`);
