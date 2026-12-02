# Configuration

## Hub: `hub/config/hub.config.json`

Copy `hub/config/hub.config.example.json`. **Secrets never go in this file** — the loader rejects keys that look like secrets; use `node src/cli/index.ts secrets set <name>` (macOS Keychain).

| Key | Default | Meaning |
|---|---|---|
| `dataDir` | `~/PersonalAIHubData` | Private data folder. The Hub refuses to start if its marker file is missing, so an unmounted drive never yields a silent empty database. |
| `backupDir` | `null` | Where encrypted snapshots go. `hub backup` refuses until set. |
| `http.host` / `http.port` | `127.0.0.1` / `8765` | Loopback only; any other host is refused. |
| `http.allowedHosts` | `[]` | Extra Host headers accepted (for a private reverse proxy). |
| `http.tailscaleAllowedLogins` | `[]` | If requests arrive through Tailscale Serve, only these logins are accepted. |
| `confirmations.expiryHours` | `24` | How long a proposal waits for approval. |
| `logging.transientRetentionDays` | `7` | Retention for transient logs. |
| `backup.keepDaily` | `30` | Snapshots kept. |
| `keychain.service` | `PersonalAIHub` | Keychain service name for secrets. |
| `timezone` | system | Used for all scheduling. |
| `notify.pushover.enabled` / `notify.mac.enabled` | `true` | Notification channels (Pushover needs keys in the Keychain). |
| `brief.useModel` | `true` | Let the model phrase the morning brief (facts always come from data). |

Environment variables: `HUB_CONFIG` (alternate config path), `HUB_CLAUDE_BIN` (path to the Claude Code CLI), `HUB_OLLAMA_URL` (tests only; only loopback is accepted), `HUB_DEMO_PORT` (demo mode).

The AI engine (auto / local / cloud), local model choice and cloud access for Health and Money are set in the dashboard under **Settings** and stored as owner decisions.

## Homepage

`PORT` (dev/preview), `PORTAL_PROXY_TARGET` (dev proxy for `/portal`). Optional portal server: `PORTAL_PORT`, `PORTAL_DATA_DIR`, `PORTAL_DIST_DIR`, `PORTAL_ALLOWED_HOSTS`, `PORTAL_RP_ID`, `PORTAL_RP_ORIGINS`, `PORTAL_LAUNCH_SUFFIXES`, `PORTAL_SECURE_COOKIES`. Public project data is edited in `homepage/src/data/projects.ts`, which a test checks for URLs, hosts and ports.
