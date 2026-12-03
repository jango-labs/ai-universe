# Changelog

All notable changes to this repository are documented here. Versions follow [Semantic Versioning](https://semver.org).

## [0.9.0] — Beta (first public edition)

- First public release of the Personal AI Hub (Orchestrator, ten agents, Gateway, shared services, dashboard, MCP bridge) and the AI Universe homepage.
- Added `hub/scripts/demo.ts`: a synthetic-data demo mode that never touches the Keychain, a real calendar or email.
- Public-edition hygiene: synthetic names and places in tests; private hostnames and paths replaced with placeholders; internal hand-off notes and third-party reference images removed.
- Homepage: upgraded `@fastify/static` to 11 to clear moderate `glob`/`minimatch` advisories.
- Added CI (Hub tests on Linux for pull requests and on macOS in a separate workflow; homepage type-check, tests and build on Ubuntu), secret scanning, CodeQL and Dependabot.
