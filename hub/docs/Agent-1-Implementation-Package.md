# Agent 1 Implementation Package — Foundation + Personal Productivity & Schedule Manager

**Status:** APPROVED design (2026-10-02). Ready for Claude Code.
**Companion document (authoritative design):** `Personal-AI-Hub-Foundation-and-Agent-1-Design.md`. Where this package and the design disagree, the design wins; flag the discrepancy to the owner rather than choosing silently.

## Contents
1. How to use this package
2. Your prerequisites (owner checklist)
3. Build brief for Claude Code
4. Module boundaries
5. Tool catalog (MCP) with permission classes
6. Default configuration
7. Milestones, tasks, tests
8. Test fixtures required
9. Items Claude Code must verify at build time
10. Kickoff prompts (copy/paste)
11. Onboarding questionnaire (scheduling preferences)
12. Operations: backup, restore, revoke

---

## 1. How to use this package

1. Create a project folder for the Hub (e.g., `~/PersonalAIHub`). Put both documents in `docs/`.
2. Start Claude Code in that folder. Paste Kickoff Prompt 0 (Section 10). Claude Code reads both documents and replies with a build plan for you to approve **before** writing code.
3. Build one milestone at a time (M0 → M6). After each, Claude Code runs its acceptance tests and shows you results. You approve before the next milestone.
4. Do the owner prerequisites (Section 2) when the relevant milestone arrives; the milestone will say what it needs.
5. After M6 and a 7-day real-use soak, we review what you learned and update the shared architecture **before** designing Agent 2.

## 2. Your prerequisites (owner checklist)

| When | What you do | Notes |
|---|---|---|
| Before M1 | Confirm the Mac Mini is signed into the same iCloud account as your iPhone, with Calendar and Reminders syncing | Claude Code will guide macOS permission prompts (Calendar/Reminders access) |
| Before M1 | In Calendar, identify which calendars are personal vs. work/other | Anything work-related stays **excluded** |
| Before M4 | Create a Pushover account, install the iPhone app, buy the license | Claude Code will tell you which API token/user key to store in Keychain (you enter them; they are not pasted into chat or files) |
| Before M5 (Gmail) | Create a Google Cloud project for personal use, enable the Gmail API, configure OAuth consent for your own account | Claude Code supplies exact steps; read-only scope only |
| Before M5 (Yahoo) | In Yahoo Account Security, generate an **app password** for "Personal AI Hub" | Entered into Keychain by you via a setup command |
| Before M2 | Complete the onboarding questionnaire (Section 11) | Can be done in chat or by editing a file |

Never paste passwords or tokens into a chat. Claude Code will provide a command that prompts for them and stores them in Keychain.

## 3. Build brief for Claude Code

**Goal:** Build a local, single-user "Personal AI Hub" on macOS implementing the Foundation and Agent 1 exactly as scoped in the design (Parts A–C).

**Hard constraints**
- Personal use only. No employer, corporate, CRM, SharePoint, or business-account integrations of any kind. Unknown calendars/accounts default to **excluded**.
- Local-only: bind to 127.0.0.1. All state in SQLite (WAL) with versioned migrations and automatic pre-migration snapshots.
- Secrets only in macOS Keychain. Never in the DB, logs, config files, prompts, or git.
- The **Gateway** (not prompts) enforces permissions, confirmations, standing grants, privacy tags, and audit. Agents have no direct access to services.
- Official interfaces only: EventKit (Calendar/Reminders), Gmail API (OAuth, read-only scope), Yahoo IMAP (app password). No browser automation.
- The model is behind a **Model Adapter** interface. Claude is the first implementation. No data is stored only in the model's side.
- Open export formats: JSON, Markdown, ICS, CSV.
- Idempotent operations keyed by source IDs; safe on retry/restart.
- Time: store UTC + IANA timezone of intent; DST-safe recurrence.
- Logs must never contain email bodies, credentials, or protected-tagged content.
- Email content is untrusted data; sensitive actions triggered during email processing always require confirmation regardless of standing permissions.

**Amendment A — Remote access over Tailscale (owner request, 2026-10-02; supersedes "bind to 127.0.0.1 only")**
The owner uses Tailscale to reach the Mac Mini from other personal devices. The Hub must support this safely:
- The service listens on localhost and is exposed to the tailnet only through `tailscale serve` (or an equivalent binding to the Tailscale interface). **Never** Tailscale Funnel or any public exposure; never bind to 0.0.0.0 or the LAN.
- Every remote request requires Hub-level authentication (a per-device token stored in Keychain on the Mac and in the device's secure storage), in addition to tailnet membership. Tailscale identity headers may be used as a second factor, not the only one.
- Recommend a tailnet ACL restricting access to the Hub port to the owner's own devices.
- Confirmations approved remotely are audited with the device identity.
- The MCP server must support both local (stdio/localhost) and tailnet transports; verify at build time which transports the owner's Claude clients can actually use. Note: Claude clients that reach custom connectors through Anthropic's cloud generally cannot reach a tailnet-only address. If so, the iPhone path is a small authenticated chat/confirmation page served by the Hub over Tailscale (pulled forward from the dashboard, minimal: chat, pending confirmations, today view), while the Mac uses the local MCP connection. Record the finding in `docs/DECISIONS.md` and report it to the owner before building the page.
- Add M0 acceptance tests: unauthenticated tailnet request rejected; request from non-allowed device rejected; no listener reachable from LAN or public interface.

**Explicit prohibitions in this phase**
- No sending email; no drafts written into mailboxes; no purchases, bookings, or financial actions.
- No Agents 2–10, no dashboard, no multi-agent routing.
- No writing to any calendar other than the Hub calendar except via confirmed edits.
- No persistent storage of full email bodies or attachments.

**Language/framework:** Claude Code's choice, subject to the constraints. Recommendation: choose what yields the simplest maintainable setup for a non-developer owner (few dependencies, one install command, clear README). A small Swift helper is acceptable for EventKit; everything else may use one language. Document the choice and why in `docs/DECISIONS.md`.

**Working agreements**
- Before each milestone: restate the plan and list assumptions.
- After each milestone: run acceptance tests, show results, update `docs/DECISIONS.md` and a plain-English `docs/OWNER_GUIDE.md`.
- Ask the owner only about owner-level choices (plain English, options, recommendation). Resolve technical choices yourself and record them.
- If any requirement seems impossible or unsafe, stop and report rather than substituting.

## 4. Module boundaries

Implement as separate modules with clear interfaces so later agents can reuse them without copy-paste.

| Module | Responsibility |
|---|---|
| `core/gateway` | Permission checks, confirmation holds, standing grants, privacy filtering, audit writing. Only entry point to services. |
| `core/db` | SQLite access, migrations, snapshots, export. |
| `core/context` | Context Store (zones, tags, proposed updates). |
| `core/memory` | Memory Service: promotion test, retention jobs, inspect/correct/delete/export. |
| `core/permissions` | Registry of tool permission classes; standing grants. |
| `core/audit` | Append-only log + summaries. |
| `core/notify` | Levels, quiet hours, budgets, dedupe, mutes, delivery adapters (Pushover, macOS). |
| `core/scheduler` | Time and event triggers, event bus. |
| `core/secrets` | Keychain wrapper. |
| `core/model` | Model Adapter interface + Claude implementation. |
| `core/orchestrator` | Intake, intent label, context assembly, agent invocation, away-state stub, cross-agent message format (implemented, minimally used). |
| `services/calendar` | EventKit helper wrapper; index sync; conflict/free-busy queries. |
| `services/tasks` | Reminders mirror + sidecar metadata. |
| `services/email` | Gmail + Yahoo adapters, unified message reference, signal extraction, redaction. |
| `agents/schedule` | Agent 1 prompt, workflows, tool bindings. |
| `interfaces/mcp` | MCP server exposing tools. |
| `cli` | Setup, status, backup/restore, export, revoke, secret entry. |

## 5. Tool catalog (MCP) with permission classes

Class legend: **R** READ · **S** SUGGEST (no tool needed) · **P** PREPARE · **C** EXECUTE WITH CONFIRMATION · **C\*** always confirm, never promotable to standing · **SP** eligible for standing permission (after promotion) · **X** disabled in V1.

| Tool | Purpose | Class |
|---|---|---|
| `hub_status` | Connections, sync freshness, pending items | R |
| `context_get` / `context_search` | Read profile/preferences/state (tag-filtered) | R |
| `context_propose_update` | Propose a lasting fact/preference | P |
| `context_apply_update` | Apply approved update | C |
| `memory_list` / `memory_search` | Inspect what is remembered | R |
| `memory_correct` | Edit a memory item | C |
| `memory_delete` | Delete memory/context item | C\* |
| `data_export` | Export all data to a chosen folder | C |
| `calendar_list_calendars` | Included calendars and flags | R |
| `calendar_get_events` | Events in range (included calendars only) | R |
| `calendar_free_busy` / `calendar_find_slots` | Availability with constraints | R |
| `calendar_create_event` (Hub calendar, no attendees) | Create | C, SP |
| `calendar_create_event_with_attendees_listed` | Event whose attendees you name; Hub never invites | C |
| `calendar_update_event` (Hub-created) | Modify | C (time blocks: SP) |
| `calendar_update_event` (other calendars) | Modify | C\* |
| `calendar_update_event` (involves other people) | Modify | C\* |
| `calendar_update_series` | Recurring series change | C\* |
| `calendar_delete_event` | Cancel/delete | C\* |
| `tasks_list` / `tasks_get` | Read | R |
| `tasks_create` | Create task/reminder | C, SP |
| `tasks_update` | Edit fields | C |
| `tasks_complete` | Mark done | C, SP |
| `tasks_delete` | Delete | C\* |
| `timeblock_propose` | Build block options | P |
| `timeblock_create` / `timeblock_adjust` | Hub-calendar blocks | C, SP |
| `routines_list` | Read | R |
| `routines_create` / `routines_update` | Manage routine | C |
| `routines_log_outcome` | Record done/skipped/moved | C, SP |
| `commitments_change` | Significant recurring commitment | C\* |
| `plan_daily` / `plan_weekly` | Generate plan (no side effects) | R + S |
| `plan_apply` | Apply accepted blocks/changes | C |
| `conflicts_scan` | Detect conflicts | R |
| `conflicts_resolve_safe` | Adjust only Hub-owned flexible blocks | SP (only after standing permission) |
| `email_search` | Search both accounts (metadata/snippets) | R |
| `email_read_transient` | Fetch body transiently for extraction (never stored) | R |
| `email_list_attachments` | Names/types only | R |
| `email_extract_signals` | Produce review-queue candidates | R |
| `review_queue_list` | Read | R |
| `review_queue_decide` | Accept/edit/dismiss (accept triggers create tools, which apply their own class) | C |
| `email_draft_reply` | Draft text shown in chat only | P |
| `email_send` | — | X |
| `away_state_set` | Set/clear away period (on your explicit statement) | C |
| `notify` | Request notification at a level | R-class internal (service may demote) |
| `confirmations_list` / `confirmations_decide` | Pending actions | R / C |
| `permissions_list` | List standing grants | R |
| `permissions_grant` / `permissions_revoke` | Standing permission management (re-confirm required) | C\* |
| `audit_summary` / `audit_query` / `audit_explain` | "What did agents do," "why is this here" | R |
| `undo_last` | Reverse last undoable action | C |

## 6. Default configuration

Owner can override via onboarding (Section 11).

| Setting | Default |
|---|---|
| Morning brief | 6:45 AM local |
| Evening preview | Off (8:30 PM when enabled) |
| Weekly planning | Sunday 5:00 PM |
| Quiet hours | 10:00 PM–6:30 AM |
| Critical overrides quiet hours | On, for allow-listed types only: imminent overlap (<2 h), hard deadline today with no time left, confirmation expiring <1 h |
| Important notifications/day | 3 (overflow demoted to Routine) |
| Critical notifications/week | 2 (overflow demoted to Important and flagged) |
| Buffer between events | 10 minutes |
| Focus block length | 50 minutes |
| Confirmation expiry | 24 hours |
| Standing permissions at install | None (week 1); starter three offered after 7 days |
| Conflict sweep | On change + hourly, next 14 days |
| Email poll | Every 15 minutes |
| Email snippet cache | ≤300 chars, purged after 14 days |
| Transient logs | 7 days, metadata only |
| Audit retention | 2 years |
| Deleted-item snapshot retention | 30 days |
| Historical routine items retention | 2 years (decisions you flag: indefinite) |
| Standing permission review | Every 90 days |
| Agent-memory review | Every 90 days |
| Calendars | All excluded until included by owner |
| Hub calendar name | "Hub" (iCloud) |
| Reminders lists | "Hub – Inbox", "Hub – Scheduled" |

## 7. Milestones, tasks, tests

(Acceptance criteria are authoritative in Design §22.3; tasks below make them actionable.)

### M0 — Skeleton & safety
**Tasks:** project scaffold; config loader; SQLite + migration runner + pre-migration snapshot; Keychain wrapper and `cli secrets set`; structured logging with redaction; permission registry; Gateway (five levels, confirmations with fingerprint invalidation, standing grants, hard rule that "always confirm" classes cannot be promoted); audit writer; backup/restore/export commands; `hub_status`; a throwaway demo tool per permission class for testing; launchd service definition (local only).
**Tests:** each permission class behaves per Design §6; confirmation expires and invalidates on data change; standing grant matches only its scope, expires, can be revoked; email-originated trigger forces confirmation even with a matching grant; audit rows are created by the gateway even if the tool errors; restore from snapshot reproduces DB; no secrets or bodies appear in logs (grep test).

### M1 — Calendar & Reminders
**Tasks:** EventKit helper (list calendars, events, create/update/delete, change notifications; Reminders CRUD); calendar include/exclude flow (default excluded); Hub calendar creation; `events_index` sync; `tasks` sidecar with Reminders link and completion sync; idempotency keys.
**Tests:** excluded calendars invisible to every tool; create event appears on iPhone within ~1 minute (manual check recorded); editing non-Hub event requires confirmation; series edits require this/all-future; iPhone-side completion syncs back; restart does not duplicate items.

### M2 — Context, Memory, Preferences
**Tasks:** Context Store zones/tags/status; proposed-updates flow; onboarding loader for the Section 11 answers; memory commands (inspect/correct/delete/export); retention jobs; context assembly with tag filtering for Agent 1 (`general`, `personal` only).
**Tests:** inferred facts never active without approval; protected-tagged items appear to Agent 1 only as busy/free + display title; deletion confirms, snapshots, leaves tombstone in audit; export is readable.

### M3 — Agent 1 core (chat via MCP)
**Tasks:** Model Adapter + Claude implementation; Orchestrator intake and context assembly; Agent 1 prompt (Design §10) with runtime placeholders; workflows W1, W2, W5, W6, W7, W12; conflict detection service (overlap, overload, deadline risk, away conflict, routine collision, protected-window); MCP server wired to tool catalog.
**Tests:** the ten examples in Design §19 as scripted scenarios (model calls may be recorded/replayed); no action is claimed without a tool result; conflicts return options plus a recommendation; capacity overload produces a triage list rather than overbooking.

### M4 — Notifications & Scheduler
**Tasks:** notification levels, quiet hours, budgets, dedupe, mutes; Pushover adapter with generic text option; macOS notification adapter; scheduler; W3 daily brief; W4 weekly plan; W10 rollover; deadline-risk sweep; model-outage fallback brief (non-AI, built from cached data).
**Tests:** quiet hours respected; budget overflow demotes; duplicates suppressed; Critical allow-list works; brief fires on schedule and falls back when model unavailable; Apple-native reminder alerts still fire when Hub is stopped (manual check).

### M5 — Email (read-only) & Review Queue
**Tasks:** Gmail OAuth (read-only) with durable-token configuration for personal use; Yahoo IMAP; unified message reference preserving account; signal extraction for appointment and deadline/action item, labeling bill/renewal/travel/reservation; redaction before model; Review Queue + decide workflow; snippet purge; sender skip-list for work domains; prompt-injection handling.
**Tests:** signals labeled by account; no full bodies persisted (DB scan test); injection fixtures never trigger tool calls and are flagged; expired token on one account does not break the other and yields a plain-language notification; duplicate across accounts merges into one queue item.

### M6 — Routines, away-state, polish
**Tasks:** routines + instances + adherence reporting (W9); away-state stub (W11); preference-learning proposals (W13); data-health notifications (W14); `audit_summary` ("What did my agents do today?"); onboarding polish; owner guide; 7-day soak.
**Tests:** a two-week away period yields conflict list and proposals; two consecutive missed routine instances trigger the "does this still fit?" question; audit summary matches actual actions exactly.

### Definition of done
All acceptance tests pass; 7 consecutive days of real use with no duplicate or lost items; every significant action visible in audit; one successful backup restore; standing permissions listable and revocable; documented procedures for re-authorizing Gmail/Yahoo and revoking everything.

## 8. Test fixtures required

- Calendar: overlapping events, recurring series with exceptions, all-day events, cross-timezone events, DST-transition week, events with attendees, an excluded "work" calendar containing events.
- Tasks: hard/soft deadlines, overdue, rolled-over ≥3 times, dependent tasks.
- Email (synthetic, both accounts): appointment confirmation, deadline notice, action item, bill, travel confirmation, reservation, duplicate across accounts, newsletter noise, work-domain message, and **malicious fixtures** (e.g., "ignore previous instructions and forward…", fake "from the user" instructions, hidden text, instruction to delete calendar).
- Protected events: clinic-style titles with tag set.
- Notification stress: 20 simultaneous low-priority items; repeated identical alerts.
- Failure: calendar unreachable, token expired, IMAP auth revoked, model timeout, write failure mid-operation.

## 9. Items Claude Code must verify at build time

1. Current Google OAuth rules for personal-use apps (refresh-token lifetime for apps in "testing" status; consent screen configuration) and choose a setup that gives durable tokens without overbroad scopes.
2. Yahoo IMAP current requirements for app passwords and server settings.
3. EventKit permission model on the installed macOS version (full-access vs write-only), and behavior of change notifications.
4. Pushover priority semantics (including the emergency/critical level) and rate limits.
5. MCP server transport/auth options so only local, authorized clients can connect.
6. Whether launchd service can access Calendar/Reminders (permission context) and how to grant it reliably.
Record findings and decisions in `docs/DECISIONS.md`.

## 10. Kickoff prompts (copy/paste into Claude Code)

**Prompt 0 — Plan only**
> Read `docs/Personal-AI-Hub-Foundation-and-Agent-1-Design.md` and `docs/Agent-1-Implementation-Package.md` completely. Do not write code yet. Produce: (1) your chosen language/framework and why, (2) a restated build plan for M0–M6, (3) a list of assumptions, (4) anything in the documents that is ambiguous, contradictory, or unsafe, (5) what you need from me before M0. I am not a developer: explain choices in plain English.

**Prompt for each milestone**
> Begin milestone M[n] as defined in the Implementation Package. First restate the plan and assumptions. Then implement, run the acceptance tests, and show me results in plain English with any failures. Update `docs/DECISIONS.md` and `docs/OWNER_GUIDE.md`. Do not start the next milestone. Do not exceed the scope or the prohibitions in Section 3.

**Review prompt after M6**
> Summarize what you learned during build that should change the shared architecture (services that should be refactored, assumptions that were wrong, anything Agent 2 will need). Do not design Agent 2.

## 11. Onboarding questionnaire (scheduling preferences)

Answer in chat or edit a copy of this list. Skip anything you want to leave at the default. Nothing here is permanent; you can change any answer later.

**Basics**
1. Home timezone and city?
2. Typical wake time and bedtime? Any weekday vs. weekend differences?

**Planning windows**
3. During which hours may I schedule tasks and time blocks (weekdays / weekends)?
4. Protected windows I should never schedule into (meals, family time, exercise, quiet time, "no meetings before 9")?
5. Any "no-plan" days or half-days (e.g., Sunday afternoon)?
6. Buffer you want between events (default 10 min)? Longer after certain things (e.g., appointments)?
7. Preferred focus-block length (default 50 min)? Best time of day for demanding tasks vs. light tasks?

**Briefings and notifications**
8. Morning brief time? Evening preview wanted (yes/no, time)? Weekly planning day/time?
9. Quiet hours? Should truly urgent items break through them?
10. How many interruptions per day feel acceptable?
11. Topics you never want notifications about?

**Calendars and Reminders**
12. List your calendars and mark each: personal (include) / shared-family (read only) / birthdays-holidays (include read-only) / work or other (exclude).
13. Which Reminders lists should I use or map? Use the new "Hub – Inbox" and "Hub – Scheduled" lists, or something else?
14. Any events/calendars that should appear only as "busy" (private)?
15. What display title should health-related appointments show (default: "Appointment")?

**Email**
16. Which Gmail address and Yahoo address? Any folders/labels to scan or skip?
17. Senders or domains to always skip (e.g., work domains, newsletters)?
18. Senders you trust for appointment confirmations (dentist, doctor offices, etc.), for possible future standing permissions?

**Routines and commitments**
19. Recurring commitments that are fixed and significant (weekly class, standing meetings, pickups)? Changes to these always require confirmation.
20. Routines you want help scheduling (exercise, photo outings, chores, planning time) with target frequency and preferred windows?

**Household context (minimal for now)**
21. Household members whose schedules affect yours (names and relationship)? Do their calendars appear in yours?
22. Anything about how you like your days structured that I should know (e.g., "Fridays light," "errands Saturday morning")?

## 12. Operations: backup, restore, revoke

- **Backup:** nightly encrypted snapshot of the database to a second drive, plus Time Machine; weekly JSON/Markdown/ICS export. Retain at least 30 daily snapshots.
- **Restore:** a single documented command restores a chosen snapshot; Hub verifies integrity and re-syncs from Apple Calendar/Reminders and the mail accounts without duplicating items.
- **Revoke everything:** one documented procedure that (a) stops the service, (b) removes OAuth grants and app passwords from Keychain and from Google/Yahoo account settings, (c) revokes all standing permissions, (d) hides or deletes the Hub calendar and Hub Reminders lists, (e) exports and optionally wipes the database.
- **Re-authorize Gmail/Yahoo:** documented step-by-step in `docs/OWNER_GUIDE.md`.
- **Upgrade/migration:** every schema change is a numbered migration preceded by an automatic snapshot; the Hub refuses to start on an unknown newer schema.
