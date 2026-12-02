# Owner guide (M0)

You never need to edit code. Everything below is a command typed in Terminal from the PersonalAIHub folder. Prefix each with `node src/cli/index.ts` (shown here as `hub`).

## First time
1. `hub init` – creates your private data folder (`~/PersonalAIHubData`) and database.
2. `hub status` – should say `"ok": true`.

## Safety basics
- **Nothing the AI proposes happens until you approve it** (for anything that changes data). Approvals are done by you, in Terminal (`hub confirmations list`, then `hub confirmations approve <id>` or `reject <id>`), or later from your phone page. The AI cannot approve for itself.
- Proposals expire after 24 hours, and are cancelled automatically if the data they depend on changes.
- **Standing permissions** (pre-approved, narrow, revocable): `hub grants list`, `hub grants revoke <id>`. None exist yet. They can never cover deleting things, editing other people's events, or sharing your information.
- **What happened?** `hub audit recent 20`. `hub audit verify` checks nobody has altered the history.

## Secrets (passwords, tokens)
`hub secrets set <name>` asks you privately in the terminal and stores it in the macOS Keychain. Never paste secrets into chat or files.

## Devices (for phone/remote access later)
`hub device add "my iphone" --approver` prints a token **once**. Put it into the device. `hub device revoke "my iphone"` cuts it off. A device without `--approver` can read status but never approve anything.

## Backups
1. Choose a backup folder on a different drive and set `"backupDir"` in `config/hub.config.json` (copy `config/hub.config.example.json`).
2. `hub backup` – writes an encrypted snapshot. The key is in your Keychain: **keep a recovery copy of it**, because without it snapshots cannot be opened if this Mac is lost.
3. **Restore:** stop the Hub, then `hub restore <snapshot-file>`. Your previous database is kept beside it, not deleted.
4. **Export (readable files):** `hub export ~/Desktop/hub-export`.

## Running as a background service
`hub service plist` writes the launchd file but does **not** start it. Starting it is optional and I will walk you through it when you ask.

## Revoke everything (M0 portion)
Stop the service, `hub device revoke` each device, `hub grants revoke` each grant, delete the `~/PersonalAIHubData` folder (run `hub export` first if you want a copy), and remove the Keychain items named `PersonalAIHub`. Google/Yahoo/Pushover steps are added in later milestones.

# Calendar & Reminders (M1)

Run these in **your own Terminal** (so macOS's permission pop-up appears), from the PersonalAIHub folder. `hub` = `node src/cli/index.ts`.

## One-time setup
1. Make sure this Mac is signed in to the same iCloud account as your iPhone, with Calendar and Reminders turned on.
2. `helper/build.sh` – builds the small Apple helper (about 20 seconds).
3. `hub calendars authorize` – click **Allow** (full access) for Calendar and for Reminders.
4. `hub calendars list` – lists every calendar. All start as access "none" = **invisible to the Hub**.
5. Include only your personal ones:
   - `hub calendars include "Personal"` (read only)
   - add `--write` only if you want to let the Hub propose edits to that calendar (each edit still asks you)
   - `--busy-only` shows it as "Busy" with no details; `--sensitivity protected-health --title "Appointment"` hides health details.
   - **Never include a work calendar.** `hub calendars exclude "Work"` makes the Hub forget it.
6. `hub calendars setup` – creates the **Hub** calendar and the Reminders lists **Hub – Inbox** and **Hub – Scheduled**. To delete everything the Hub ever made, just delete that calendar and those lists.
7. `hub sync` – first sync. `hub status` shows when it last worked.
8. Optional: `hub reminders lists`, then `hub reminders include "Groceries"` to let the Hub see an existing list.

## Checking it works (your part of M1's tests)
- Ask the AI to add a test event; approve it with `hub confirmations approve <id>`. It should appear on your iPhone's Hub calendar within about a minute.
- Tick off a Hub reminder on your iPhone; within a minute `hub sync` (or the running service) shows it done.
- Please tell me the results so I can record them.

## What needs your approval
Always asks, every time: deleting anything, changing a repeating series, editing an event the Hub didn't create, editing an event with other attendees. Adding an event to the Hub calendar or a task asks until you create a standing permission (recommended only after the first week).
**The Hub never invites or messages anyone.** If you organize an event with guests and it is changed, Apple Calendar itself may notify them; the approval screen warns you.

# Your preferences, memory and privacy (M2)

`hub` = `node src/cli/index.ts`.

## Telling the Hub about yourself (onboarding)
1. `hub onboarding template onboarding.json` – writes a blank questionnaire file. Replace `null` with your answer to set something, or leave it to use the default. Worked examples are under `_example`.
2. `hub onboarding load onboarding.json` – checks every answer first; if anything is wrong it lists each problem in plain language and changes nothing. You can load again any time; old values are kept as history.
You can also set one thing directly: `hub memory set scheduling focus_block_length 45`.

## What the Hub remembers
- `hub memory list` – everything it knows, where each value came from ("default", "you", or "approved").
- **The assistant can only *propose* what to remember.** `hub memory proposals` shows them; `hub memory approve <id>` or `reject <id>` decides. Nothing it guesses is ever used until you approve.
- `hub memory correct <id> '<new value>'` – "that's wrong, change it to…" (the old value is kept as history).
- `hub memory forget <id>` – deletes it **and all its history**. A copy is kept 30 days, then it is gone. The activity log records only that something was deleted, never what.
- `hub export ~/Desktop/hub-export` – readable copy of everything, including `memory.md` in plain English. No passwords or tokens.

## Keeping health and private events private
- Calendars: `hub calendars include "Clinic" --sensitivity protected-health --title "Appointment"` or `--busy-only`.
- A single event: `hub events list`, then `hub events hide <id> --sensitivity protected-health`. The real title and place are then not stored at all. `hub events unhide <id>` reverses it (only you can).
- **Automatic rule:** events with words like doctor, dentist, clinic, therapy in the title show to the assistant as "Appointment" (still blocking the time). To change the word list: `hub memory set privacy health_title_keywords '["dentist","clinic"]'`; to switch it off: `'[]'`.

## Housekeeping
`hub retention run` (also runs daily while the service is on): old history expires after 2 years, unused learned memory is flagged after 90 days, unanswered proposals lapse after 60 days, and activity-log entries older than 2 years are trimmed (the log still verifies).

# Talking to Agent 1 (M3)

`hub` = `node src/cli/index.ts`. The Hub service must be running for chat from the Claude app: `hub serve` (leave that Terminal window open for now; automatic start-up comes later and I will walk you through it).

## Option A: chat in the Claude app (recommended)
1. `hub mcp setup` – creates a connection for the Claude app. Its secret goes straight into your Keychain; you never see or copy it. This connection can read and **propose**, never approve.
2. Follow the printed text: for the Claude desktop app, paste the small block it prints into Settings > Developer > Edit Config; for Claude Code, run the one `claude mcp add ...` line it prints. Restart the Claude app.
3. Just talk: "Put dinner with Maya on Thursday at 7", "Remind me to renew the registration by the 20th", "When can I take a long photo walk this weekend?", "Anything at risk this week?".
4. Anything that changes your calendar or tasks is only a **proposal** until you approve it yourself: `hub confirmations list`, then `hub confirmations approve <id>` (a phone approval page comes later). The assistant cannot approve for you.

## Option B: ask from Terminal using your Claude plan
1. `hub model login` (once; opens your browser; the Hub never sees your password). `hub model check` shows whether you are signed in.
2. `hub ask "What does my week look like?"` – the reply appears in Terminal, with the exact approval commands for anything it proposed.
This uses your own Claude plan's usage allowance. If the AI is unavailable, the Hub says so and changes nothing; your calendar and Reminders keep working normally.

## What it will and won't do
- Looks before it writes: checks your calendar, tasks, protected times, buffers, away periods.
- Reports clashes with 2–3 concrete options and a recommendation. It never moves your fixed events, recurring commitments, or anything with other people; it moves only its own Hub blocks, and only automatically if you gave it a standing permission for that.
- If you have more to do than time, it says so and gives a do / defer / drop list instead of overbooking.
- Every claim of "done" must be backed by a real result, otherwise the Hub marks the reply as unconfirmed.
- Planning hours default to 9 AM–6 PM and waking hours to 7 AM–10:30 PM until you say otherwise (`hub onboarding`).

# Notifications, briefs and the schedule (M4)

`hub` = `node src/cli/index.ts`. **The schedule only runs while `hub serve` is running.** I will help you install it to start automatically when you are ready.

## Setting up your iPhone alerts (Pushover)
1. Create a Pushover account, install the iPhone app, buy the license.
2. `hub secrets set pushover-token` (the application token from your Pushover app page) and `hub secrets set pushover-user` (your user key). Each asks privately in the terminal.
3. `hub notify status` should show `pushover: ready`; `hub notify test` sends a test. The phone shows only generic text ("You have something that needs your attention"); the details are in your brief and on your Mac.
Without Pushover the Hub still works: items reach you on the Mac and in your brief.

## What interrupts you (and what never will)
- **Critical** (rare, max 2 a week): only an overlap in the next 2 hours, a hard deadline with no time left, or a proposal about to expire. Can break through quiet hours (10 PM–6:30 AM) unless you turn that off.
- **Important** (max 3 a day): at-risk deadlines, conflicts in the next few days, problems with a connection. Held during quiet hours, then sent together as one summary.
- **Routine**: never pings. It appears in your brief.
- Anything over budget moves down a level and is listed in your brief. The same problem is never repeated unless it gets worse.
- Don't want a kind of alert? `hub notify mute conflict` (or ask the assistant). It is still recorded and shown in the brief. `hub notify status` lists mutes; `hub notify unmute <id>` reverses.
- Change limits and quiet hours in your onboarding answers (`max_important_per_day`, `quiet_hours`, `critical_overrides_quiet`).

## Briefs
- **Morning brief** at 6:45 AM (change it in `briefing_times`): today's agenda in your timezone, what's due, what's overdue (and asks whether to reschedule or drop; never does it by itself), heads-ups, what is waiting for you. One short push says it is ready.
- **Sunday weekly plan** at 5 PM: last week, each day's load, hard deadlines with no time set aside, proposed time blocks (nothing is booked until you approve), a do/defer/drop list for overloaded days, and questions for you.
- Evening preview: off until you set `evening` to a time.
- `hub brief show` (latest), `hub brief daily` (build now, no push), `hub brief daily --deliver` (also sends the push), `hub brief weekly`, `hub brief daily --ai` (AI wording, only after `hub model login`; it is discarded if it leaves anything out).
- If the AI or the calendar is unavailable, you still get a plain brief, with a note saying what could not be checked.

## Checking it works (your part of M4's tests)
1. Create a timed Reminder on your iPhone with an alert, then stop the Hub (close the `hub serve` window). The iPhone alert must still fire; it lives in Apple's Reminders, not the Hub.
2. With Pushover set up: `hub notify test --critical` should reach your phone even with Do Not Disturb on.

# Email (M5): read-only, with a Review Queue

The Hub **reads** your two personal mailboxes to notice appointments and deadlines. It **cannot send, delete, move or mark anything**; there is no send tool at all. Email bodies are never saved. Anything it finds is only a *suggestion* in your Review Queue until you approve it.

## Before you connect anything: protect work mail
Tell the Hub which senders/domains to ignore completely (they are skipped before any message is even opened):
`hub memory set email skip_senders '["@yourcompany.com","someone@else.com"]'`
Optional: `hub memory set email trusted_senders '["@mydentist.com"]'` (only raises confidence; nothing is ever added automatically).

## Gmail (Google Cloud steps; the Google console's menu names change, so names may differ slightly)
1. Go to console.cloud.google.com, create a project called "Personal AI Hub".
2. APIs & Services > Library: enable **Gmail API**.
3. OAuth consent screen (Google Auth Platform): choose **External**; fill in app name and your email; add the single scope **gmail.readonly** ("View your email messages and settings"); add yourself as a test user.
4. **Publish the app ("In production").** If you leave it in "Testing", Google expires the Hub's access every 7 days. You will see an "unverified app" warning when you sign in: it is your own app, so choose Advanced > continue.
5. Credentials > Create credentials > OAuth client ID > Application type **Desktop app**. Copy the client ID and secret.
6. In Terminal (never in chat): `hub secrets set gmail-client-id`, then `hub secrets set gmail-client-secret`.
7. `hub email setup gmail` – your browser opens; approve read-only access. The Hub refuses anything broader and stores the token only in your Keychain.

## Yahoo
1. Yahoo Account Security > **Generate app password** (name it "Personal AI Hub"). Your normal password will not work.
2. `hub secrets set yahoo-app-password`
3. `hub email setup yahoo you@yahoo.com`

## Everyday use
- `hub email status` – connections; `hub email poll` – check now (the service checks every 15 minutes).
- `hub review list` – what was found (appointments, deadlines, action items; bills, travel and reservations are labelled and held). `hub review show <id>`.
- `hub review accept <id>` – asks you to confirm exactly what will be added (a Hub-calendar event, or a task); nothing is invited or sent. `hub review edit <id> --time 14:30 --title "…"`, `hub review dismiss <id>`, `hub review hold <id>`.
- Anything marked **SUSPICIOUS** looked like it was trying to give the assistant orders. Ignore it or dismiss it; never accept it unless you checked the email yourself.
- Health-related mail (dentist, doctor, clinic…) appears only as "Appointment"; the details are never kept or shown to the AI.
- You can also just ask the assistant ("anything from my dentist?"); it can search and read for one answer, but cannot change your mail.

## If something stops working
- **Gmail needs re-authorizing:** you get a notification. Run `hub email setup gmail` again (and make sure the app is "In production").
- **Yahoo rejected the password:** create a new app password and run `hub secrets set yahoo-app-password`.
- **Disconnect completely:** `hub email revoke gmail` / `hub email revoke yahoo` (then also remove the Hub at myaccount.google.com/permissions and delete the app password in Yahoo Account Security).

# Routines, travel, learning, and "what happened?" (M6)

## Where am I? `hub setup`
Prints a checklist of everything: what is set up, what is still needed, and the exact next command for each. Run it any time. `hub health` lists any problem with its fix.

## Routines ("work out 3 times a week")
- `hub routines add "Morning run" --cadence FREQ=WEEKLY;BYDAY=MO,WE,SA --minutes 45 --goal 3 --window "mon,wed,sat 06:30-09:00"` (asks you to confirm). The assistant schedules **time**; it does not design the activity.
- `hub routines plan <id>` shows suggested times inside your windows. Nothing is booked until you approve (ask the assistant to apply the plan).
- `hub routines log <id> done|skipped|moved|missed` records how it went. `hub routines list` shows "1 of 3 this week" (never scolding). If nobody records an occurrence, it is marked "missed" 6 hours after it ends (you can correct it). **Two missed in a row** and the Hub asks whether it still fits your week: keep it, change the times, or pause it (`hub routines pause <id> 2026-12-31`).

## Travel: away periods
Say it plainly ("I'll be away Feb 8–22") or `hub away set 2027-02-08 2027-02-22 India` (asks you to confirm). The Hub stops planning at-home things for those days and lists everything that clashes, **with a concrete proposal for each** (a free time after you are back, your first day back for tasks). Nothing is moved or cancelled for you, and nobody is contacted. `hub away list`, `hub away clear <id>`.

## Habits it notices (always proposals)
Weekly, the Hub looks for habits in what you actually do ("none of your last 20 events started before 9 AM") and **proposes** them as preferences: `hub memory proposals`, then `hub memory approve <id>` or `reject <id>`. Nothing changes until you approve; a rejected idea never comes back. Switch it off: `hub memory set scheduling learning_enabled false`. `hub patterns list` shows what it has noticed. It needs a few weeks of calendar history before it has anything to say.

## "What did my agents do today?", "Why is this on my calendar?", "Undo that"
- `hub audit summary` (or ask the assistant): what **changed** (and who allowed it), what is **waiting for you**, what was **read** (counts only), and any **problems**. It is built only from the activity log, so it cannot invent anything. `hub audit summary 2026-10-02` for another day.
- `hub audit explain <event-or-task-id>`: what created it, what triggered that, and who approved it. If the Hub did not make it, it says so.
- `hub undo`: reverses the most recent change that can be undone (within 24 hours, one step at a time; asks you first). It only removes things the Hub made. **Deleted items cannot be fully restored** (a 30-day record exists).

# Running the Hub day to day (operations)

## Start automatically
`hub service install` (asks first) makes the Hub start when you log in and restart if it stops. `hub service status`, `hub service uninstall`. Until you do this, nothing scheduled (briefs, email checks, alerts) happens unless a `hub serve` window is open.

## Backups, restore, export
- Connect a backup drive, set `"backupDir"` in `config/hub.config.json`, run `hub backup` (encrypted; keep a recovery copy of the Keychain item `backup-key` somewhere safe, or backups cannot be opened if this Mac is lost).
- `hub backup test` proves a backup can be restored (no drive needed): it restores into a temporary place and compares every table.
- To restore for real: stop the Hub, `hub restore <snapshot-file>` (your current database is kept beside it, not deleted), start the Hub; it re-syncs with Calendar, Reminders and mail without duplicating anything.
- `hub export <folder>` writes readable copies of everything.

## Re-authorize a connection
Gmail: `hub email setup gmail` (and keep the Google app "In production"). Yahoo: new app password, `hub secrets set yahoo-app-password`. The AI: `hub model login`. The Claude app: `hub mcp setup --reset`. Pushover: `hub secrets set pushover-token` / `pushover-user`.

## Upgrading
Every change to the database is a numbered migration, preceded by an automatic encrypted snapshot. The Hub refuses to start on a database newer than itself.

## Revoke everything
`hub revoke-all --export ~/Desktop/hub-final --wipe` (you must type REVOKE EVERYTHING). It stops the service, removes every stored secret (and tells Google to cancel its grant), revokes all standing permissions and device tokens, exports your data, and optionally deletes the database. **It does not delete anything in Calendar, Reminders or your mailboxes.** Do these yourself: delete the "Hub" calendar and the "Hub – Inbox" / "Hub – Scheduled" Reminders lists (deleting the Hub calendar removes everything the Hub put on it); delete the Yahoo app password at Yahoo Account Security; remove the Hub at myaccount.google.com/permissions; delete old backup files on your backup drive.

## The 7-day soak
Use it for real for 7 days. Each day: `hub soak status` and `hub audit summary`. It checks: no duplicate or lost items, every action recorded, logs intact, a backup restore tested, permissions revocable. Tell me anything that surprised you. After the soak I will write the review of what should change in the shared architecture before Agent 2 (I will not design Agent 2).


# The dashboard (use this instead of Terminal)

1. Double-click **Open Personal AI Hub.command** in the PersonalAIHub folder. A Mac dialog asks to start the Hub; click OK. Your browser opens the dashboard (http://127.0.0.1:8765/ unless you changed the port).
2. Press **Get a sign-in code**. A 6-digit code appears on the Mac screen. Type it in. It works once and lasts 5 minutes.
3. **Home** shows today. **Agents** shows Agent 1 (live) and the planned agents (cards only). **Waiting for you** is where you approve or reject what the assistant proposes. **Setup** walks through everything (Calendar permission, which calendars, preferences, email, phone alerts, AI sign-in, Claude app, backups) with buttons and forms. **Settings** has automatic start, remote access over Tailscale (port 8443, private to your devices), devices, backups, export and the danger zone.
4. Passwords and keys are typed into the dashboard forms and kept in the Mac Keychain. They are never shown again.
5. To try it with fake data first: `node src/cli/demo.ts 8799` (developer-only; the code is in the printed temp folder).


# Trips and the Travel agent (Agent 2)

Open **Trips** in the dashboard (or tell **Chat**: "Plan a trip to Lisbon Nov 10 to 17"). The Travel agent **records and checks**. It never books, pays, cancels, checks you in or sends anything, and it has no live data, so it will not tell you visa rules or flight status; it will tell you to check the official source.

1. **Add a trip** (name, dates, where). Status matters: *Idea* and *Planning* do not affect your schedule; **Booked** with dates marks you **away**, so the Schedule agent stops planning at-home items then and lists anything that clashes (nothing is moved).
2. **Add parts**: flights, stays, transport, activities. Enter times as they are *where they happen* (a flight leaves at the departure time and lands at the arrival time). Type airport codes like JFK and LIS and the time zones fill in. A booking reference can be saved; only you ever see it.
3. **Things to check** lists problems, worst first: tight connections, nights with nowhere to stay (an overnight flight counts), overlaps, passport validity, documents that expire mid-trip, only one flight listed, still "not booked" close to departure.
4. **Before you go**: add the standard checklist (optionally as Reminders tasks). **When should I leave?** works out airport arrival and leave-home times from your settings.
5. **Put it on my Hub calendar** adds a banner and one event per part (approval first). Run it again after changes.
6. **Documents** (Travel agent → Documents, or inside a trip): upload tickets, confirmations, passport scans. They are encrypted on the Mac. The assistant sees only the name, kind and expiry date.
7. **Travel settings**: home airport, how early to be at the airport, shortest connection, passport country and expiry date (never the number), loyalty programme names.

**Alerts you may get:** check-in opening, "be at the airport by", problems found in the last 3 days, preparation reminders at 14, 7 and 2 days, and expiring documents. They respect quiet hours.

**Backups:** the **Back up now** button copies your stored documents (still encrypted) to the backup drive along with the database. Keep your recovery copy of the backup key: it opens the documents too.

**Try it with made-up data:** `node src/cli/demo.ts 8799` (it has a sample Lisbon trip).


# Health (Agent 7)

Open **Health** in the dashboard. It brings your Apple Health data to this Mac and shows it in plain charts and tables. It describes your data and compares it with your own usual; it never diagnoses or gives medical advice.

**Why it needs a few steps:** Apple keeps Health encrypted on your iPhone, and nothing on a Mac can read it. So your phone has to send the data. The Hub accepts three ways:

1. **The full export (do this first).** On the iPhone: Health app → your picture (top right) → Export All Health Data → Export → Save to Files or AirDrop to the Mac (you get `export.zip`). Then in the dashboard: Health → Connect your phone → choose the file → Import. It can be large and takes a few minutes. It is the only route that includes **medical records and immunizations**. Repeating it later is safe.
2. **A folder in iCloud Drive.** Press "Create the folder in iCloud Drive" (iCloud Drive must be on). Save exports or daily files there from your iPhone; the Hub looks every 10 minutes and imports anything new. It never deletes your files. If iCloud keeps files "in the cloud", the Hub asks for them and says if some are still coming.
3. **Daily freshness.** The easiest: the **Health Auto Export** app (paid) set to save JSON into that folder, or to post to the Hub's private address with an upload key (Connect page, step 3). A free alternative is an iPhone Shortcut using Find Health Samples (the page shows the format). I could not test the live app, so tell me if an import looks wrong.

**What you get:** Overview (sleep, steps, workouts, resting heart rate, HRV, weight, and anything that changed from your usual), Sleep (nights with stages), Activity (steps, workouts, and a routine drafted from your real habits), Vitals (any measure over time), Records (immunizations, labs with the printed range, medications, allergies, conditions, reports) and a one-page **doctor-visit summary** you can print.

**Check-ups: a reminder for procedures that repeat (Health → Check-ups).** For something like a colonoscopy every 5 years or an endoscopy every 7: type the name, how often it repeats (as your doctor set it; the Hub never suggests this), and either when you last had it or when it is next due. The Hub works out the next date and puts **one reminder on your Reminders list 6 months before** (change that per item, or the default under Privacy & settings). When you have it done, press **I had it done**: the date moves on by the interval and a new reminder is made for next time. You can also just say it in Chat: "My colonoscopy is every 5 years, last done March 2026, remind me 6 months before." You will be asked to approve, and "undo that" reverses it.
- The reminder on your phone says only **"Book a health appointment (due Mar 2031)"** because Reminders sync through iCloud. Tick **Show the name in the reminder** on an item if you would rather see the name.
- Ticking the reminder off means "dealt with for this date"; it will not come back. The Hub never decides a procedure is overdue medically; it only tells you (once, in generic words) when your date has come or passed.

**Privacy, in plain words**
- Everything is stored on this Mac in its own database file. The Schedule and Travel agents cannot see it; the Health agent cannot see your calendar or email.
- Medical record names and details are encrypted in that file. **FileVault is off on the Mac Mini: please turn it on** (System Settings → Privacy & Security → FileVault).
- **The AI is off for health by default.** Asking Chat "How has my sleep been?" would send the data it reads to Claude to answer. Turn it on in Health → Privacy only if you are comfortable with that. The charts and records on these pages never use the AI.
- Alerts never show details; they wait for your morning brief.
- Health → Privacy has **Delete all my health data** (type DELETE). Backups include a protected copy; "export my data" writes readable files.

**Try it with made-up data:** `node src/cli/demo.ts 8799`.


# The Calendar, the Ask box, and the AI on this Mac

## Calendar (in the sidebar)
One page with everything for the month: your calendar events (repeating ones marked ↻), tasks that fall due, routines, standing commitments (a weekly class), trips (a bar across the days, with each flight and check-in at its local time) and time away. **Dashed, italic items are patterns that are not booked yet** (a routine you intend to do, a weekly commitment). Use the arrows to change month, **Month / List** to switch views (List suits a phone), and the coloured buttons to show or hide each kind. Workouts from Health are off until you switch them on. Click a day for details and to add an event or a task (you are shown what will happen and asked first).

## The Ask box (top of every page)
Type a question and press Enter, or press **/** (or Cmd-K) from anywhere. A panel opens on the right.
- **Ask:** *Any* lets the Hub choose the agent; or pick **Schedule, Travel or Health** yourself.
- **Answered by:** *Automatic* (uses the AI on this Mac when it is running), *This Mac*, or *Claude*. Each answer shows which one produced it and how long it took.
- Try: "How have I been sleeping lately?" (Health), "What is on my calendar this week?", "What do I need to do before my next trip?". Follow-up questions work. If an answer proposes a change, a **Review & decide** button appears.
- A model on this Mac takes 20 to 60 seconds, mostly the first time while it loads. It is private: nothing leaves the Mac. It is less sharp than Claude; for a hard question choose *Claude*.

## Settings > Which AI answers your questions
Shows whether Ollama is running, which models are installed, and lets you choose the engine and the model, with a **Test it** button. Health questions are answered by the AI on this Mac with no extra permission; the cloud AI can read your health data only if you allow it under Health > Privacy.

If it says the local AI is not running, open the Ollama app on the Mac Mini (it should also start at login).

# Photography (Agent 5)

## What it is
A planner for photo outings. It keeps a list of **shoots** (what you want to photograph, the kind of light, how long, where), works out **when the light happens** each day (sunrise, sunset, golden hour, blue hour, dark sky), and finds the times you are actually **free**. It never sees your photos and never books or buys anything.

## First time
1. Open **Photography** in the left menu, then **Settings**.
2. Enter where home is as a latitude and longitude (in Apple Maps, press and hold on your spot and the numbers appear; in the Americas the longitude is negative). This stays on the Mac and is never shown to the assistant.
3. Optional: tick **Check the weather forecast**. This is off until you turn it on. When on, an approximate place (about a kilometre) is sent to Open-Meteo, a free forecast service with no account.

## Everyday use
- **Light** tab: the next week of sunrise, sunset, golden hour, blue hour and dark-sky times.
- **Shoots** tab: add a shoot, press **Find times**, and pick one of the options. Each option already includes the time to get there, and only appears if it fits in free time on your calendar and you are not away. **Put on calendar** shows you exactly what will be added and waits for your **Approve**.
- Or just ask in Chat (choose the Photography agent, or say "golden hour" or "plan a sunset shoot"): "Plan a sunset shoot for me this week."
- "Undo that" takes the last shoot change back.

## What to know
- Sun times are calculated on the Mac and are good to a couple of minutes; hills and buildings are not considered.
- A forecast is a guess. When weather is off, or the forecast does not reach that far, the answer says so.
- It does not know park hours, permits, tides or closures. Check the official source.

# House (Agent 3) and Paperwork (Agent 8)

## House: what needs looking after at home
Open **House** in the sidebar. **Today** shows what is overdue, what is coming up, chores due, deliveries expected, and things to buy for upcoming jobs. **Things** is the list of what you look after (the furnace, the dishwasher, the roof). **Jobs** are the repeating tasks ("replace the filter every 3 months", "service the furnace each October"). Add a job and tell it when it was last done; it works out the next date.

- **Reminders.** When jobs are coming due, a blue banner offers to put them on your reminders list. Press the button and approve; the Schedule agent then finds time for them like any other task. Tick one off in Reminders (or press **Done**) and the work is recorded and the next date is set. Deleting a reminder means "not this time".
- **Chores** can be given to someone in your household (the household list is edited under Meals > Settings and shared by every agent). **Deliveries** and **Tradespeople** are lists; the Hub never contacts anyone.
- **Away.** A trip shows what falls due at home while you are gone, and you get one note before you leave.
- It never books, hires, buys or sends anything, and it will not give instructions for gas, mains electrical or roof work.

## Paperwork: the dates that matter
Open **Paperwork**. **Today** shows what has run out, what is coming up in 90 days, and what your subscriptions cost a year. **Records** is where you add a passport, licence, insurance, warranty or subscription with the date it runs out. Each record has a card:

- **Add number / Show**: policy, licence and passport numbers are typed **only here**, never into chat. They are sealed on this Mac; the assistant cannot read them (it does not even see the last four of a passport). The number you open closes itself after 30 seconds.
- **Add a file**: scans and PDFs go in the same encrypted vault Travel uses. The assistant sees names and dates, never contents.
- **I renewed it**: you renew it yourself with the company; press this and give the new date. A reminder you tick off first leaves the record "waiting for a new date".
- A warranty can be tied to an appliance; it then appears on that appliance in House.

## How the agents work together
**Agents** now ends with a map of the hand-overs between agents and how often each was used this week. For example: home jobs and renewals become your reminders; Travel checks your trips against the passport you entered once in Paperwork and shows what falls due at home while you are away; warranties show on the appliance; delivery and renewal emails in your Review Queue can become drafts. Anything on the map is in the activity log.

# Purchases (Agent 9) and Money (Agent 10)

## Purchases: research you can come back to
Open **Purchases**. Start a **search** for something you may buy (say "Telephoto lens", budget, a date). Add the **products** you are considering with the price you saw, where and when, specs, pros, cons and what reviews said. The page lines them up side by side against your budget. A price older than 30 days is marked as possibly out of date, because the Hub has no live prices: it only knows what you or the assistant noted.

- **Rule out** a product and say why, so you never research it twice. **Choose this one** keeps your reason.
- **I bought it**: you buy it yourself; this records it. One approval can also add it to your list of things at home (House), add its warranty to Paperwork, and put the last day to return it on your reminders list. Undo removes all of it together.
- Nothing is ever bought, ordered or paid by the Hub.

## Money: bills, spending, budgets
Open **Money**. Everything about your money is kept in its own encrypted file on this Mac. **Today** shows what is coming out in the next 30 days (your bills, commitments, the subscriptions and renewals in Paperwork, and things you plan to buy), what is overdue, and this month against your budgets.

- **Bills**: add each recurring bill with the usual amount, how often and the next due date. You pay it yourself, then press **I paid it** (or tick its reminder off): the date moves on. Link a bill to a subscription or policy in Paperwork so it is counted once. A reminder on your list shows the bill's name and date, never an amount.
- **Spending**: record what you spend; set budgets under **Budgets** (the Hub never suggests a number). Tag spending with a trip to see what the trip has cost.
- **Privacy**: the AI on this Mac can answer money questions with no permission. Claude (in the cloud, including the Claude app) can answer them only if you tick the box on the Privacy tab. It is off until you do. This page always works either way.
- It never moves money, pays, connects to a bank, takes an account or card number, or gives advice. Notifications never name a bill or show an amount.
