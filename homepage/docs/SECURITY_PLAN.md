# Security plan and threat model

## Phase 1 (this build): static, public-safe
- Zero network calls at runtime: no analytics, fonts, CDNs or APIs. Loopback bind only; no Tailscale Serve entry, no tunnel, no firewall change.
- Public data file contains no URLs, hosts, ports, paths or secrets; `test/projects.test.ts` fails the build if that regresses. Production bundle scanned: no tailnet name, IP, port, filesystem path or key material.
- `npm audit --omit=dev`: 0 vulnerabilities (2026-10-22).
- Existing apps, services, launch agents, Serve config, databases: untouched (read-only discovery only; no `.env`, photo library, vault or database contents were read).

## Phase 2 plan (needs your approval)
- **Auth recommendation:** Tailscale identity is already the tailnet boundary; the portal should additionally require its own login so a compromised tailnet device is not enough. Options: (a) passkey/WebAuthn via a vetted library, (b) scrypt-hashed password modelled on the Federal Intelligence Hub's proven scheme (12 h opaque hashed session, HttpOnly + SameSite=Strict + Secure, throttling). I recommend (a) with (b) as recovery; not decided.
- Portal login does **not** grant app auth: launch links open each app's own boundary. Some apps (Second Brain, Prompt Library) rely on tailnet only; the portal must not claim to protect them.
- Server-side authorization on `/portal` and `/api/private/*`; CSRF token on state-changing calls; login throttling; strict CSP; status checks use an allowlist of loopback URLs from server config (SSRF-safe) and return only up/down.
- Private metadata in a 0600 server-side file, backed up with the existing snapshot job.

## Residual risks (Phase 1)
Showcase text says which projects exist (intended). The Prompt Library/Second Brain have no per-app login (their design). Dev server is development tooling; Phase 3 serves the built `dist/` instead.
