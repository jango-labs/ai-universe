# Installing AI Universe

## Personal AI Hub (`hub/`)

**Supported:** macOS on Apple silicon with Node.js 24 or newer (verified on macOS 26). **Unsupported:** Linux, Windows.

1. Install Node.js 24+ (`node -v`).
2. `cd hub && node --test "test/*.test.ts"` — runs the full suite with in-memory fakes; no network, Keychain or accounts are used.
3. **Try it with synthetic data:** `node scripts/demo.ts`, open <http://127.0.0.1:8799>, click *Show me a code*, and type the code printed in the terminal. The demo data lives in a temporary folder and is deleted when you stop it.
4. **Real use (your own data):**
   - `cp config/hub.config.example.json config/hub.config.json` and review it ([CONFIGURATION.md](CONFIGURATION.md)).
   - `node src/cli/index.ts init` creates the private data folder (default `~/PersonalAIHubData`) and database.
   - `node src/cli/index.ts setup` prints a checklist: Calendar/Reminders access (builds the small Swift helper in `helper/` with `helper/build.sh`; needs Xcode command-line tools), email (optional, read-only app passwords stored in the Keychain via `hub secrets set`), AI engine, backups.
   - `node src/cli/index.ts serve` starts the dashboard on <http://127.0.0.1:8765>. `hub service plist` writes a launchd file to run it in the background (it is not started for you).
   - The owner's command reference is in [hub/docs/OWNER_GUIDE.md](hub/docs/OWNER_GUIDE.md).
5. **AI engine (optional):** install [Ollama](https://ollama.com) and pull a tool-capable model (for example `ollama pull qwen3.5:9b`), and/or install and sign in to the Claude Code CLI. Without either, every non-AI feature still works.

### Backup, restore, upgrade, uninstall

- Backup: set `backupDir`, then `hub backup` (AES-256-GCM; the key is in your Keychain — keep a recovery copy). Restore: stop the Hub, `hub restore <file>`. Readable export: `hub export <folder>`.
- Upgrade: stop the Hub, `git pull`, run the tests, start it again. Database migrations run automatically after a pre-migration snapshot.
- Uninstall: `hub revoke-all`, remove the launchd plist if you installed it, delete the repository; delete the data folder only if you no longer want your records.

## Homepage (`homepage/`)

**Verified:** macOS with Node.js 24 (build also runs on Ubuntu in CI).

```bash
cd homepage
npm ci
npm run dev        # http://127.0.0.1:8860
npm run build      # type-check + production bundle in dist/
npm test           # public-data schema and leak tests, portal tests
```

The optional owner portal (`npm run portal`) needs its own configuration — see [homepage/docs/PORTAL.md](homepage/docs/PORTAL.md). Keep it on loopback or behind a private network.

## Validated installation

- **Platforms:** macOS 26 on Apple silicon (operational platform). Linux: test suites and demo mode run in CI; the background service (launchd, Keychain, EventKit) is macOS-only. Windows: not supported.
- **Last validated:** 2026-12-04, fresh clone on macOS: Hub 445/445 tests, synthetic demo starts and serves; homepage type-check, 20/20 tests, build. Linux CI runs the same suites on every pull request.
