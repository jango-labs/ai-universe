# Acceptance report: Foundation + Agent 1 (M0-M6)

**Automated:** 209 tests, all passing (run: `npm test`). **Manual checks** are listed at the end: they need you, your iPhone, or your real accounts.

| Milestone | New tests | Running total | What the tests prove (plain English) |
|---|---|---|---|
| M0 Skeleton & safety | 33 | 33 | Each permission level behaves as designed; confirmations expire and cancel if data changes; standing permissions stay inside their scope; "always ask" actions can never become automatic; email-triggered actions always ask; the audit log is written by the Gateway even on crashes and cannot be altered; backups restore exactly; no secrets or personal text in logs; the network listener is loopback-only and device tokens are required; the AI's connection can never approve anything. |
| M1 Calendar & Reminders | 25 | 58 | Excluded calendars are invisible everywhere; the Hub writes only to its own calendar; edits to anything else, repeating events and events with attendees always ask; phone-side changes cancel stale proposals; no duplicates on retry or restart; completion on the phone syncs back; health/private events never store real titles; DST handled. |
| M2 Context, Memory, Preferences | 18 | 76 | Guesses never become facts without approval; Agent 1 sees only what its policy allows (a real leak was found and fixed); protected events reach it only as busy + a generic title; deletes ask, keep a 30-day copy and leave only a tombstone; export is readable; retention jobs; onboarding all-or-nothing. |
| M3 Agent 1 core | 45 | 121 | The Agent 1 prompt is word-for-word the design's; the ten example conversations run end to end (scripted model); free-time finding, six conflict types with options and recommendations, overload triage, time blocks that follow the phone; replies cannot claim unconfirmed actions; the Claude-app connection (MCP) cannot approve; model-down handling. |
| M4 Notifications & Scheduler | 33 | 154 | Quiet hours, budgets, dedupe, mutes, Critical allow-list, generic phone text; briefs fire once on time, catch up only within a grace window, fall back to a plain brief; rollover never moves or drops silently; weekly plan; sweeps map conflicts to the right loudness. |
| M5 Email & Review Queue | 32 | 186 | Read-only Gmail/Yahoo (verified at protocol level); no bodies stored anywhere; skip list; health mail hidden; malicious emails flagged and never obeyed; one account failing never breaks the other; duplicates merge; accepting always asks. |
| M6 Routines, away, learning, polish | 23 | 209 | Routine planning within windows and neutral reporting; two misses trigger the "still fit?" question; away periods list conflicts with concrete proposals and move nothing; learned preferences are proposals only and never nag; the daily audit summary matches reality exactly; undo reverses only what it should; health checks name each problem and fix; setup, backup-restore test, soak check, revoke-all. |

Safety rules were also checked by **deliberately breaking them** (about 25 breaks across the milestones); every break made a test fail, then the code was restored.

## Definition of done (Package §7) against this report
| Requirement | Status |
|---|---|
| All milestones' acceptance tests pass | **Done** (automated) |
| 7 consecutive days of real use, no duplicate or lost items | **Pending: your soak.** `hub soak status` measures it |
| Every significant action visible in the audit | Done and tested; the soak re-checks it on real data |
| One successful backup restore | Automated restore test passes (`hub backup test`); **a restore from your real backup drive is pending** (no drive yet) |
| Standing permissions listable and revocable | Done (`hub grants list|revoke`) |
| Documented: backup, restore, re-authorize Gmail/Yahoo, revoke everything | Done ([OWNER_GUIDE.md](OWNER_GUIDE.md)) |

## Manual checks still needed (nothing here can be verified without you)
1. **iPhone round trip (M1):** an event the Hub adds appears on your iPhone within ~1 minute; ticking a Hub reminder on the phone syncs back.
2. **Apple alerts with the Hub stopped (M4):** a timed Reminder alert still fires.
3. **Pushover (M4):** account + keys, `hub notify test --critical` reaches the phone with Do Not Disturb on.
4. **AI route (M3):** `hub model login`, then `hub ask "..."`; connect the Claude app (`hub mcp setup`) and try a request.
5. **Gmail and Yahoo (M5):** real connection, accuracy of what it finds on your real mail, and Google's behaviour for an owner-only unverified app.
6. **Background service (M6):** `hub service install`, restart the Mac, confirm the 6:45 brief arrives.
7. **Real backup drive:** `hub backup` to the drive, then a real `hub restore` on a copy.
8. **Away period and a routine for real (M6).**

## Not built, on purpose (decisions for you)
The phone chat/approval page over Tailscale (Amendment A; see D-M3-3), Tailscale itself (not installed here), weather/maps, voice capture, sending email, contacts, the dashboard, Agents 2-10.


## Dashboard addendum
- Automated: `test/dashboard.test.ts` (14 tests: sign-in code rules, cookie/CSRF/origin, unsigned rejection, traversal, security headers, approvals by browser vs. non-approver device, agents 1 live + 9 planned, no secret leaks, Tailscale port 8443, no HTML-injection patterns). Full suite: 223/223. Break-it checks done: removing the cross-site check and removing the non-approver check each made a test fail.
- Manually checked in a real browser against demo data: sign-in, Home, Agents, all 7 Agent 1 tabs, planned-agent page, Chat, Waiting for you, Setup, What happened, Settings (no script errors).
- Still needs you: double-click the launcher once, sign in, check on your phone over Tailscale (https://your-mac.your-tailnet.ts.net:8443).


## Agent 2 (Travel) addendum
- Automated: `test/travel.test.ts` (31 tests) and the travel cases in `test/dashboard.test.ts`. Full suite: 258/258. Covers: prompt locked to the design document; agents walled off in the Gateway; itinerary checks (connections, lodging gaps, overnight flights, passport, documents, overlaps, no return); time zones across the Atlantic; approval for every change and stale-approval protection; away period set/moved/cleared and clashes listed; calendar sync repeatable and Hub-only; booking reference never in assistant output, approvals, audit log, alerts or calendar; documents encrypted, tamper-evident, backed up, exported, wiped; alerts sent once; travel emails as drafts only; undo; chat routing; the assistant's connection locked out of the dashboard API.
- Break-it checks done (each made a test fail, then restored): agent wall removed; booking reference exposed; every trip marks away; assistant connection allowed on the dashboard; documents stored unencrypted; trip delete no longer always asks.
- Looked at in a real browser against demo data: Trips list, trip page (itinerary, checks, checklist, documents), add-a-flight with the approval step, the Travel agent tabs, Chat, Home card, phone width.
- Real Hub: database upgraded to version 8 with a snapshot taken first.
- **Still needs you:** add a real trip and compare the day-by-day view with your actual booking; set your passport expiry and home airport in Travel settings; try the calendar button and see the events on your iPhone; confirm an alert arrives (needs Pushover); check an overnight and a long-haul flight show the right local times.
- **Not built, on purpose:** booking, payment, live flight status, weather, maps and travel time, visa/entry rules, reading PDFs, sharing itineraries, group trips.


## Agent 7 (Health) addendum
- Automated: `test/health.test.ts` (24 tests) plus Health cases in `test/dashboard.test.ts` (upload, the phone's key, settings, chat, the Claude-app connection). Full suite: 292/292. Covers: prompt locked to the design; agents walled off both ways; unit and time-zone conversion; a streamed export parsed the same however it is cut up (and hostile XML treated as text); phone and watch never double counted (either device can be the larger); staged, overlapping sleep; safe re-import and "thinner data never shrinks a day"; FHIR records (kinds, flags, contained medications, attachments dropped) encrypted at rest; Hub JSON, Health Auto Export JSON, zips, folders and the inbox; "changed from usual" only for real shifts; routine suggestion; the AI switch (and the model never contacted when off); nothing health-related in the main database, log, drafts or notifications; generic alerts; backup, export, wipe; the upload key's single-purpose door.
- Break-it checks done (each made a test fail, then restored): AI switch ignored; Health agent allowed every tool; Schedule agent allowed health tools; records stored readable; the upload key reaching everything; devices added together; measure names leaking into the log; health alerts able to reach the lock screen. One of these (devices added together) was first missed by the tests and a test was added.
- Real data: a dry run on your earlier Apple Health export (371 medical records: 193 lab results, 102 vitals, 37 reports, 21 medications, 17 documents, 1 allergy; no immunizations in that folder; no export.xml) parsed completely into a throwaway database that was then deleted.
- Looked at in a real browser against made-up data: Overview, Sleep, Activity, Vitals, Records (with a lab trend), Connect, Privacy, the agent page.
- **Still needs you:** do a real full export from your iPhone and import it (step 1); check immunizations appear (they come only from the full export, and only if your clinics sent them to Health); decide on the AI switch; turn on FileVault; if you want daily updates, try Health Auto Export or tell me to walk you through the Shortcut.
- **Not built, on purpose:** a phone app, background sync, ECG and GPS route files, nutrition and symptom logs, any clinical interpretation.


## Local AI, Ask box and Calendar addendum
- Automated: `test/local-ai.test.ts` (7), `test/agenda.test.ts` (6) and new cases in `test/dashboard.test.ts` and `test/agent.test.ts`. Full suite: 309/309. Covers: only-this-Mac addresses accepted; installed models listed (embedding-only left out); messages, tool calls and results translated both ways against a fake Ollama; plain-words errors; automatic vs forced engine and fall-back; local answers health with no permission while cloud stays blocked and the model is never contacted; short tool lists for local models; the Ask endpoint (agent override, follow-up history, junk history dropped, one at a time); month merge of events, repeats, tasks, routines, commitments, trips, away; no duplicates; time zones and a clock change; stale calendar; the false "I changed something" warning.
- Break-it checks done (each made a test fail, then restored): cloud allowed to read health; local-AI address no longer restricted; health allowed for any model; local model offered every tool; trips shown twice; projections for past days (first missed, test strengthened); paused routines still projected.
- Real checks on this Mac: Ollama 0.35.1 found with gemma4:e4b and qwen3.5:9b (both tool-capable). In a browser against made-up data, "How have I been sleeping lately?" was routed to the Health agent and answered by gemma4:e4b on this Mac in 28 s from the sleep data; "What is on my calendar this week?" in 27 s from the calendar.
- **Still needs you:** try the Ask box on your own data once health is imported; judge whether the local model's answers are good enough or choose Claude for some questions; look at the Calendar once your real calendars are included (Setup step 2).
- **Not built, on purpose:** streaming answers word by word; using the embedding model for semantic search across everything; editing or dragging events on the calendar page.
