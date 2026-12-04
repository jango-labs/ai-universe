# Changelog

All notable changes to this repository are documented here. Versions follow [Semantic Versioning](https://semver.org).

## [1.0.0-rc.1] — Release candidate (community edition)

- Maturity reassessed: the Hub is in daily operational use; the public community edition is a release candidate.
- CI: pull-request checks run on Linux; the macOS workflow runs on demand (hosted macOS runners are not available to the organisation).
- Linux portability: the launchd plist lint runs only where `plutil` exists.
- Declared package versions aligned with the release version.
- Dependency updates are grouped (minor/patch per ecosystem, Actions together).
- Repository rulesets: pull requests and passing CI + security checks are required on `main`; release tags are protected.
- Clean-install validation from a fresh clone on macOS (see README → Maturity).

## [0.9.0] — Beta (first public edition)

- First public release of the Personal AI Hub (Orchestrator, ten agents, Gateway, shared services, dashboard, MCP bridge) and the AI Universe homepage.
- Added `hub/scripts/demo.ts`: a synthetic-data demo mode that never touches the Keychain, a real calendar or email.
- Public-edition hygiene: synthetic names and places in tests; private hostnames and paths replaced with placeholders; internal hand-off notes and third-party reference images removed.
- Homepage: upgraded `@fastify/static` to 11 to clear moderate `glob`/`minimatch` advisories.
- Added CI (Hub tests on Linux for pull requests and on macOS in a separate workflow; homepage type-check, tests and build on Ubuntu), secret scanning, CodeQL and Dependabot.
