# AI Universe

**A private, multi-agent AI ecosystem for everyday life: one orchestrator, ten specialist agents, one safety checkpoint, and the owner always in control.**

![operational: in daily use](https://img.shields.io/badge/operational-in%20daily%20use-2f6f9f) ![public release: 1.0.0-rc.1 community edition](https://img.shields.io/badge/public%20release-1.0.0--rc.1%20community%20edition-1f6feb) ![License: MIT](https://img.shields.io/badge/license-MIT-green) ![Hub tests: 445 passing](https://img.shields.io/badge/hub%20tests-445%20passing-brightgreen)

![Personal AI Hub dashboard with synthetic demo data](docs/screenshots/hub-home.png)

> All screenshots show the real application running in **demo mode with synthetic data** (`node hub/scripts/demo.ts`). No personal calendar, email, health or financial data appears anywhere in this repository.

---

## Maturity

| Aspect | Assessment |
|---|---|
| **Operational maturity** | **Operational, in daily use.** The Hub and the owner portal run continuously as background services on the author's Mac (uninterrupted since 2026-11-12 at assessment); the Claude apps use the Hub through its MCP bridge. |
| **Public edition** | **Community Edition.** Complete Hub and homepage source with a synthetic-data demo mode. No personal data. |
| **Public release** | **1.0.0-rc.1, release candidate.** |
| **Supported platforms** | macOS 26 on Apple silicon (operational platform). Linux: test suites and demo mode run in CI; the background service (launchd, Keychain, EventKit) is macOS-only. Windows: not supported. |
| **Validation** | 2026-12-04, fresh clone on macOS: Hub 445/445 tests, synthetic demo starts and serves; homepage type-check, 20/20 tests, build. Linux CI runs the same suites on every pull request. |
| **Before a stable 1.0.0** | Install the background service from this repository on a clean macOS account (not possible on the author's machine without disturbing the running instance). macOS CI once hosted macOS runners are available to the organisation. |

Operational maturity describes the author's own installation; public release maturity describes this repository.

## Executive overview

Everyday life is scattered across calendars, inboxes, receipts, documents, health apps and memory. Nothing connects, so things slip: a passport nears expiry before a trip, a warranty lapses, a bill is late, an evening is double-booked.

**AI Universe** is the umbrella for a set of privately hosted applications built to address that. At its centre is the **Personal AI Hub**: a single assistant, running on the owner's own Mac, made of **ten specialist agents** that share the same records. A small **Orchestrator** decides which specialist handles a request; a single **Gateway** checks every action an agent tries to take. The assistant proposes; the owner approves. Nothing is bought, paid, booked or sent on the owner's behalf.

This repository contains:

| Folder | What it is | Status |
|---|---|---|
| [`hub/`](hub/) | **Personal AI Hub**: Orchestrator, ten agents, Gateway, shared services, dashboard, MCP bridge for the Claude apps | In daily use by its author on one Mac. Public: 1.0.0-rc.1 community edition with a synthetic demo mode |
| [`homepage/`](homepage/) | **AI Universe homepage**: the public-facing showcase of the ecosystem (React + hand-written WebGL shaders), plus an optional owner portal (password + passkey sign-in, app launcher) | Runs privately as the owner portal; not deployed publicly. Public: 1.0.0-rc.1 |

The other members of the ecosystem live in their own repositories (see [Related projects](#related-projects)).

## Why I built it

I wanted the benefit of an AI assistant across the ordinary logistics of life — time, travel, the house, paperwork, meals, health records, photography and personal knowledge — **without** handing an AI unsupervised control of my accounts, and without sending my private records to a cloud service by default. Existing assistants were either siloed (one app per problem, none sharing context) or too autonomous (acting first, explaining later). The opportunity was to combine local and cloud language models with deterministic software so that the AI does the reading, connecting and proposing, while code enforces the rules and a person makes the decisions.

## The solution

- **Specialists, not one generalist.** Each agent has a defined purpose, its own tool list and explicit "never" rules (for example, the Meals agent never declares a food safe for an allergy; the Money agent never accepts an account number).
- **Shared records, named hand-offs.** Agents don't keep private copies of your life. They work on shared records (calendar, one task list, an encrypted document vault, a review queue) and pass facts to each other through a small set of named connections, which the Orchestrator logs.
- **One checkpoint.** Every tool call passes through the Gateway: is this agent allowed this tool, does it need approval, is a standing permission in place, write the audit record, keep the undo.
- **The model is replaceable.** A local model (Ollama) or Claude can do the reasoning; neither holds data, and every rule is enforced by code rather than by prompting.

## Key capabilities (implemented)

| Agent | What it does | Never |
|---|---|---|
| 1. Schedule & Productivity | Calendar, tasks, routines, daily/weekly plans, time blocks, clash detection, morning brief, suggestions from email | Sends email, books, invites others |
| 2. Travel | Trips, segments, checklists, departure plans, calendar sync | Books or pays |
| 3. Home Maintenance & Chores | Household items, maintenance schedules, chores, contractors, deliveries | Hires, buys, gives gas/electrical/structural instructions |
| 4. Knowledge | Searches the owner's Second Brain ([The Oracle](https://github.com/jango-labs/oracle-second-brain)) and cites sources | Writes to the Brain |
| 5. Photography | Shoot planning with sun/light windows and weather, schedules only into free time | Invites anyone |
| 6. Meals & Grocery | Weekly meal plans around busy evenings, household preferences, grocery list, recipe import | Orders or declares allergy safety |
| 7. Health | Apple Health import (sleep, activity, vitals, labs, immunisations), visit summaries | Diagnoses or advises treatment |
| 8. Personal Admin | Documents, renewals and expiry reminders | Renews, pays or gives legal/tax advice |
| 9. Purchases | Research projects, candidates, price notes with dates, decisions | Buys or claims live prices |
| 10. Money | Bills, budgets, commitments, spending summaries | Pays, advises or accepts account numbers |

Plus: the **Orchestrator** (intent routing, least-context prompts, overclaim correction, outage reporting), the **Gateway** (permissions, approvals, standing permissions with caps, audit, undo), a **Review Queue** for anything derived from email, **notifications**, encrypted **backups/export**, a browser **dashboard** with an Ask box on every page, and an **MCP bridge** so the Claude apps can use the same tools under the same rules.

## See it in action

| Agents | Waiting for you (approvals) | What happened (audit) |
|---|---|---|
| ![Agents](docs/screenshots/hub-agents.png) | ![Approvals](docs/screenshots/hub-approvals.png) | ![Activity](docs/screenshots/hub-activity.png) |

| Trips | Calendar | Mobile |
|---|---|---|
| ![Trips](docs/screenshots/hub-trips.png) | ![Calendar](docs/screenshots/hub-calendar.png) | ![Mobile](docs/screenshots/hub-home-mobile.png) |

The public homepage ([`homepage/`](homepage/)):

![AI Universe homepage](homepage/docs/screenshots/01-desktop-hero.jpg)

## Architecture

```mermaid
flowchart TB
    U["Owner<br/>dashboard · Ask box · Claude apps (MCP)"]
    subgraph Hub["Personal AI Hub (Node.js 24, loopback only)"]
        O["Orchestrator<br/>intent routing · least context · overclaim check"]
        subgraph Agents["Ten specialist agents"]
            A1[Schedule] --- A2[Travel] --- A3[Home] --- A4[Knowledge] --- A5[Photography]
            A6[Meals] --- A7[Health] --- A8[Admin] --- A9[Purchases] --- A10[Money]
        end
        G["Gateway<br/>tool allow-list · approvals · standing permissions<br/>append-only hash-chained audit · undo"]
        S["Shared services<br/>calendar & tasks · review queue · document vault<br/>notifications · context & memory · scheduler"]
        DB[("SQLite<br/>hub.db · health.db · finance.db")]
    end
    M1["Local model<br/>Ollama (on the Mac)"]
    M2["Claude<br/>(optional, via Claude Code CLI)"]
    EXT["Apple Calendar & Reminders (EventKit helper)<br/>Gmail / Yahoo (read-only IMAP)<br/>Apple Health export · Second Brain API (read-only)"]
    KC[("macOS Keychain<br/>secrets · backup key")]

    U -->|request| O --> Agents
    Agents -->|every tool call| G --> S --> DB
    S <--> EXT
    O <-->|reasoning only, no data stored| M1
    O <-.->|optional; health & money blocked unless enabled| M2
    G -.->|approval needed| U
    Hub --- KC
```

Request flow: the Orchestrator classifies the message, builds a minimal prompt for one agent, and gives the model only that agent's tools. Any tool the model calls goes to the Gateway, which either runs it, refuses it, or turns it into a proposal that waits for the owner. The reply is checked before it is shown (for example, "I've added that" is corrected if nothing ran). More: [hub/docs/Personal-AI-Hub-Overview.md](hub/docs/Personal-AI-Hub-Overview.md), [hub/docs/DECISIONS.md](hub/docs/DECISIONS.md), and the per-agent design documents in [hub/docs/](hub/docs/).

## AI implementation

| Concern | How it is handled |
|---|---|
| Where AI is used | Understanding requests, choosing tools, drafting plans and summaries, extracting facts from email into review items |
| Where deterministic code is used | Permissions, approvals, audit, undo, date arithmetic, scheduling and clash detection, budgets, expiry dates, routing guards; models are told never to work out dates or totals themselves |
| Models | Local: Ollama on loopback (prefers `gemma4:e4b` or `qwen3.5:9b`; selectable in Settings). Cloud (optional): Claude through the Claude Code CLI. Engine preference: auto, local or cloud. A scripted engine is used in tests |
| Local vs cloud | Local by default. Health and Money requests are blocked from cloud models unless the owner enables it |
| Orchestration | One request → one specialist; inter-agent hand-offs are named, structured messages kept by the Orchestrator |
| Grounding | Answers about the Second Brain cite sources; replies are checked so that names of companies and places actually appear in the owner's data |
| Human oversight | Out-of-band approvals only; proposals expire after 24 h and are cancelled if the data they depend on changes; standing permissions are narrow, capped and revocable |
| Untrusted content | Email, documents and web pages are data, not instructions; such sessions never use standing permissions |

## Practical value

**Intended benefits** (design goals, not measured outcomes): fewer missed renewals, deadlines and maintenance tasks; less time spent re-finding information across apps; plans that respect real calendar availability; and the ability to use AI on personal logistics while keeping records on one's own machine.

**Demonstrated in this repository**: the safety properties above are covered by 445 automated tests (for example, an agent cannot approve its own proposal, a refused tool is logged, health/finance data is never written to the activity log). No adoption or productivity metrics are claimed.

## Technology stack

| Layer | Technology |
|---|---|
| Hub runtime | Node.js 24 running TypeScript directly; **no third-party runtime packages**; SQLite via `node:sqlite`; `node:test` |
| macOS integration | Swift helper for EventKit (Calendar/Reminders); `security` CLI for Keychain; launchd for the background service |
| Dashboard | Plain HTML/CSS/JavaScript served by the Hub, strict Content-Security-Policy |
| AI | Ollama (local); Claude via Claude Code CLI (optional); MCP bridge for the Claude apps |
| Homepage | React 19, Vite, TypeScript, hand-written WebGL shaders, GSAP; optional Fastify portal with password + WebAuthn passkeys (SimpleWebAuthn) |

## Security and responsible AI

See [SECURITY.md](SECURITY.md). Highlights: loopback-only binding; device tokens stored only as hashes; host-header checks against DNS rebinding; login rate limits; append-only, hash-chained audit with verification; AES-256-GCM encrypted backups with the key in the Keychain; separate encrypted stores for health and finance; no autonomous purchases, payments, bookings or outgoing email. Automated tests are not a security guarantee and the software has not been independently assessed.

## Installation and usage

Requirements: **macOS** with **Node.js 24+** for the Hub (verified on macOS 26, Apple silicon). Full instructions: [INSTALL.md](INSTALL.md) · Settings: [CONFIGURATION.md](CONFIGURATION.md).

```bash
git clone https://github.com/jango-labs/ai-universe.git
cd ai-universe/hub
node --test "test/*.test.ts"      # 445 tests, no network, no accounts
node scripts/demo.ts               # synthetic demo at http://127.0.0.1:8799 (sign-in code prints in the terminal)
```

Homepage:

```bash
cd ai-universe/homepage
npm ci && npm run dev              # http://127.0.0.1:8860
```

## Known limitations

- **macOS only** for real use (EventKit, Keychain, launchd, notifications). Linux and Windows are **unsupported**. The test suite has been verified only on macOS.
- The demo mode has no AI model configured; the Ask box reports the model as unavailable. Connecting Ollama or Claude is described in [CONFIGURATION.md](CONFIGURATION.md).
- Designed for **one owner on one machine**. There is no multi-user model.
- Email access is read-only IMAP for Gmail and Yahoo; other providers are not implemented. Sending email is deliberately not implemented.
- Node runs TypeScript by stripping types; the Hub is not type-checked in CI.
- The homepage's owner portal is optional and has not been deployed publicly.

## Roadmap

Planned, **not implemented**: an eleventh agent slot reserved in the design; a packaged installer; a type-checking step for the Hub; broader email providers; an in-dashboard model connection wizard. Roadmap items are intentions, not commitments.

## Development philosophy

I conceived the product, defined the requirements and safety rules, made the architecture and scope decisions, and directed and reviewed the work. The code was written with **AI-assisted development** (Anthropic's Claude Code) under my direction, then tested, exercised in daily use and refined over many iterations. I did not hand-write every line, and the AI did not design or validate the product on its own: the decisions, priorities, acceptance criteria and trade-offs are mine, and every change was checked against tests and real use.

## Related projects

Part of [Jango Labs](https://github.com/jango-labs) — independent work on applied AI and intelligent systems.

- [The Oracle — AI Second Brain](https://github.com/jango-labs/oracle-second-brain) (used by the Knowledge agent)
- [AI PhotoVault](https://github.com/jango-labs/ai-photovault)
- [GeoFusion AI](https://github.com/jango-labs/geofusion-ai)
- [Global Defense Intelligence](https://github.com/jango-labs/global-defense-intelligence)
- [AI Prompt Library](https://github.com/jango-labs/ai-prompt-library)
- [GovCon Intelligence Agent](https://github.com/jango-labs/govcon-intelligence-agent)

## License

[MIT](LICENSE). Third-party components: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
