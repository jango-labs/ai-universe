# Private gateway (owner-only)

- Public showcase: `/` keeps its "Explore project" cards. No private address is in `dist/` (checked: no tailnet name, port or URL in the bundle or HTML).
- Gateway: `/portal` (shell holds no private data). After a server-side sign-in it lists the owner's apps from `data/apps.json` (mode 0600, git-ignored) with "Open app" links (new tab, `noopener noreferrer`), availability checked server-side against loopback health URLs, and each app's own protection stated honestly.
- Run: `PORTAL_PORT=8861 node server/index.ts` (loopback only). Create the owner yourself: `npm run portal:cli -- init-owner` (hidden prompt). Re-seed: `npm run portal:cli -- seed data/seed.json`.
- Not exposed to the tailnet yet. To reach it from other devices a `tailscale serve` entry for 127.0.0.1:8861 is needed, plus `PORTAL_ALLOWED_HOSTS`, `PORTAL_RP_ID`, `PORTAL_RP_ORIGINS`, `PORTAL_LAUNCH_SUFFIXES` and `PORTAL_SECURE_COOKIES=1` for that host. That is a network-exposure change and needs the owner's decision.
