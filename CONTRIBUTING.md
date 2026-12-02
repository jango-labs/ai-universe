# Contributing to AI Universe

Thank you for your interest. AI Universe is an independent Jango Labs project maintained by one person, so response times vary.

1. Open an issue before a large change, so we can agree on the approach first.
2. Run the checks before opening a pull request: `cd hub && node --test "test/*.test.ts"` and `cd homepage && npm ci && npm run typecheck && npm test && npm run build`. All must pass.
3. Tests and fixtures must use **synthetic** people, places, calendars, health and finance records. Never commit a real calendar, email, health export, Keychain item or database.
4. Every action an agent can take must go through the Gateway (permission level, approval, audit log, undo). Do not add a tool that bypasses it.
5. The Hub has **zero third-party runtime dependencies** by design; propose any new dependency in an issue first.
6. Never commit secrets, `.env` files, personal data or database files. If you expose a key by accident, revoke it first; deleting the file is not enough.

By contributing you agree that your contribution is licensed under the repository's license (see [LICENSE](LICENSE)).
