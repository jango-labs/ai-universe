# Personal AI Hub: how it works and what it does for everyday life

*A plain-English overview of the ten agents, how they talk to each other, how the Orchestrator sits on top of them, and how the whole system handles ordinary, daily problems.*

---

## 1. The idea in one paragraph

Everyday life is scattered. Appointments live in a calendar, bills in another app, warranties in a drawer, trip details in emails, "what's for dinner" in your head. Nothing talks to anything else, so things slip: a passport is close to expiring before a trip, a furnace filter goes unchanged, a return window closes, a bill is paid late.

The Personal AI Hub is **one private assistant that runs on your own Mac**, made of **ten specialists** that share the **same records**. You talk to it normally ("We're going to Lisbon in February", "What should we eat this week?", "I bought a dishwasher"). A thin coordinating layer, the **Orchestrator**, decides which specialist should handle each request. The specialists do not keep separate copies of your life; they read and write the same shared records and hand things to each other through a short list of agreed, named connections. Nothing important happens without your approval, and nothing is ever bought, paid, booked, sent or renewed on your behalf.

---

## 2. The big picture

```
  YOU   (dashboard in your browser · Ask box on every page · Claude app)
   │  ask normally, approve or decline what it proposes
   ▼
┌───────────────────────────────────────────────────────────────────────┐
│ ORCHESTRATOR   works out who should answer · gives that agent just    │
│ what it needs · reports problems plainly · never decides for you      │
└───────────────────────────────────────────────────────────────────────┘
   │ one request goes to one specialist (an "agent")
   ▼
┌───────────────────────────────────────────────────────────────────────┐
│ THE TEN AGENTS   Schedule · Travel · Home · Personal Admin ·          │
│ Purchases · Money · Meals · Health · Photography · Knowledge          │
└───────────────────────────────────────────────────────────────────────┘
   │ every action an agent takes goes through ONE checkpoint
   ▼
┌───────────────────────────────────────────────────────────────────────┐
│ THE GATEWAY   is this agent allowed to use this tool? · does it need  │
│ your approval? · is a standing permission in place? · write it in the │
│ activity log · remember how to undo it                                │
└───────────────────────────────────────────────────────────────────────┘
   │
   ▼
┌───────────────────────────────────────────────────────────────────────┐
│ SHARED RECORDS & SERVICES                                             │
│ Calendar · Reminders (one task list) · Encrypted document vault ·     │
│ Review Queue (things found in email) · Household list · Away periods  │
│ · Notifications · Activity log · Second Brain (your notes, read-only) │
└───────────────────────────────────────────────────────────────────────┘
   │
   ▼
 YOUR DATA   files on your Mac (database, vault, Keychain).
             Health and Money each live in their own locked file.
```

The AI model that "thinks" is **replaceable**. It can be a model running on your Mac (nothing leaves the machine) or Claude in the cloud. It holds no data of its own: everything lives in files you own, and every rule below is enforced by the Hub's code, not by asking the model nicely.

---

## 3. What the Orchestrator does (and does not do)

The Orchestrator is deliberately small and predictable. It is the front desk, not the manager.

**It does:**
1. **Reads your message and picks a specialist.** It recognises what you are asking about (trips, house upkeep, paperwork, buying, money, meals, health, photos, your notes, email, scheduling). The Ask box also lets you choose an agent yourself. If it can't tell, the Schedule agent takes it.
2. **Gives the specialist only what it needs.** The agent's instructions are filled with today's date, your preferences and a short summary for its area. For example, Money receives counts only, never an amount, in its instructions.
3. **Hands it only its own tools.** Each agent can use its own tools plus a short read-only list. If a model asks for a tool it isn't allowed, it is refused and the refusal is logged.
4. **Blocks before sending, where privacy requires it.** Health and Money questions are stopped before anything is sent to a cloud AI unless you switched that on. The local AI on your Mac needs no permission because nothing leaves the Mac.
5. **Checks the answer for overclaiming.** If a reply says "I've added that" but nothing actually ran (or it is still waiting for your approval), the reply is corrected. It also checks that company and place names in an answer really appear in your data, so it doesn't mix up, say, United Airlines and a utility called United.
6. **Reports outages plainly.** If the AI is unreachable it says so, nothing is lost, and the dashboard keeps working.
7. **Keeps the message log.** Agents leave each other short, structured messages, and the Orchestrator keeps them so you can see what was handed to whom.

**It does not:**
- Make decisions for you or approve anything. Approval can only come from you, in the dashboard.
- Let agents read each other's private data. Agents pass facts; they don't browse each other's records.
- Run all agents at once on one question. One request goes to one specialist; connections between specialists happen through the shared records and the named hand-overs described next.

---

## 4. The ten agents

| # | Agent | What it does for you | Reads | Changes (after your OK) | Never |
|---|---|---|---|---|---|
| 1 | **Schedule & Productivity** | Your chief of staff for time: calendar, tasks, reminders, deadlines, routines, daily and weekly plans, time blocks, spots clashes, morning brief, turns appointments and deadlines found in email into suggestions | Apple Calendar and Reminders, Gmail and Yahoo (read-only), preferences | Events on the "Hub" calendar, tasks, time blocks, routines | Sends email, books, buys, invites others |
| 2 | **Travel** | Trips and their parts (flights, stays, transport), day-by-day itinerary with problems flagged (tight connections, nights with nowhere to stay, passport validity), checklist, airport timing, marks you "away" | Your trip records, the passport record, travel emails in the Review Queue | Trips, trip parts, checklist, Hub-calendar entries | Books, pays, cancels, contacts airlines |
| 3 | **Home** | Things you look after (furnace, dishwasher, roof), repeating maintenance, chores, deliveries, tradespeople, service history, what's due while you're away | Its own records, the paperwork Admin keeps for each item | Its records, reminders for jobs coming due | Hires, orders, repairs, gives instructions for gas, mains electrical or roof work |
| 4 | **Knowledge** | Finds and explains what's in your Second Brain (your notes), with where each fact came from | Your Second Brain, read-only | Nothing (it only reads) | Edits your notes; sees the Brain's protected records |
| 5 | **Photography** | Photo outings: when the light is right (golden hour, blue hour, dark sky), when you're free, the weather if you switch it on | Calendar free time, away periods | Shoots on the Hub calendar | Sees your photos; books anything |
| 6 | **Meals & Groceries** | Meal plan built around your real evenings, shopping list built from the meals, recipes from links or videos | Calendar and away periods, household and food preferences, your notes (recipes, restaurants) | Meal plan, shopping list, saved recipes | Orders, pays, arranges delivery, calls any food "safe for an allergy" |
| 7 | **Health** | Your Apple Health data in one private place: sleep, activity, workouts, vitals, immunizations, lab results, medications, a one-page visit summary | Your imported health data only | Only your own repeat schedule for procedures (for example a colonoscopy every 5 years) and its one reminder, after you approve | Diagnoses, advises on medication or vaccines, sees your calendar or email |
| 8 | **Personal Admin & Documents** | Passport, licence, registration, insurance, warranties, subscriptions, contracts: dates watched, renewals turned into reminders, papers kept in an encrypted vault, numbers sealed | Its records, the vault's names and dates | Records, renewal reminders, attachments | Renews, pays, cancels; sees a policy or passport number |
| 9 | **Purchases** | Research on big purchases: products, prices (with the day seen), pros and cons, what you rejected and why, what you chose and why, what you bought | Its records, your notes about products | Searches, products, purchase history, and (when you say "I bought it") a home item, a warranty record and a return reminder | Buys, orders, opens links, knows live prices |
| 10 | **Money** | Bills, what you spent, budgets, commitments, what's coming out in the next 30 days from every source | Its own locked file, plus renewals (Admin), planned purchases (Purchases), trip names (Travel) | Bills, payments you record, expenses, budgets, bill reminders | Moves money, connects to a bank, keeps card or account numbers, gives advice |
| 11 | **GovCon Intelligence** | Federal contract research, opportunities and daily briefings | Its own service and official sources | Its own watchlists and briefings | Bids, signs, submits |

---

## 5. How the agents talk to one another

The agents are not separate apps. They cooperate in **four ways**, all visible and logged.

### 5.1 They share records instead of copying them

There is **one** of each of these, and every agent that needs it uses the same one:

- **Reminders: one task list.** Home jobs, renewals, bill due dates and return windows become ordinary reminders. The Schedule agent plans time for them like any other task; you tick them off on your phone.
- **The calendar.** One calendar; everything the Hub adds goes on a dedicated "Hub" calendar you can hide or delete in one move.
- **The document vault.** One encrypted vault, shared by Travel and Personal Admin. Each sees only its own kinds of file.
- **The Review Queue.** Things found in your email (appointments, deadlines, bills, orders, travel confirmations) wait here for your decision. Travel, Home, Purchases, Money and Personal Admin can each draft from them.
- **The household list.** Who lives with you; chores, meal plans and paperwork all use it.
- **Away periods.** When you're travelling, the Schedule, Meals, Photography and Home agents all know.
- **The Second Brain.** Your notes, read-only; each agent sees only the kinds of note that are its business.

### 5.2 They use named, agreed hand-overs ("handshakes")

There are **30** declared connections. A connection that is not on the list does not exist, every use is written to the activity log, and a test fails if the code does something undeclared. Only titles, dates and counts cross, never a booking reference, an identity number, a health detail or a file's contents.

| Connection | From → To | What happens |
|---|---|---|
| Trips mark you away | Travel → Schedule | A booked trip sets an away period; scheduling stops planning at-home items and lists what clashes |
| One passport | Admin → Travel | You enter your passport once (country and expiry only); every trip is checked against it |
| Home while you're away | Home → Travel | A trip shows what falls due at the house while you're gone |
| Jobs become reminders | Home → Schedule | Maintenance coming due becomes a task after you approve |
| Ticking it off updates the house | Schedule → Home | Tick the reminder on your phone and the work is recorded and the next date set |
| Renewals become reminders | Admin → Schedule | A passport or policy nearing renewal becomes a task with a deadline |
| Ticking a renewal asks for the new date | Schedule → Admin | The record waits for the new expiry date |
| Warranty on the appliance | Admin → Home | Each appliance shows its warranty, manual and receipt |
| Supplies to the shopping list | Home → Meals | A filter or bulb a job needs goes on the shopping list when you press the button |
| A purchase becomes a thing you look after | Purchases → Home | "I bought it" adds it to your home list |
| A purchase gets its warranty | Purchases → Admin | The warranty record, with its expiry worked out |
| The return window becomes a reminder | Purchases → Schedule | The last day to return it goes on your list |
| Planned and bought purchases | Purchases → Money | Money sees what you plan to spend and what you spent |
| Subscriptions and renewals | Admin → Money | Entered once, counted once |
| Trip budgets | Travel → Money | Trip names and dates, so spending can be counted against a trip's budget |
| Bills become reminders | Money → Schedule | Name and date only, never an amount |
| Ticking a bill off records the payment | Schedule → Money | The bill is marked paid and the next date set |
| Email drafts | Review Queue → Home, Admin, Purchases, Money | A delivery, renewal, order or bill email becomes a draft for you to confirm |
| Your notes inform the plan | Knowledge → Photography, Meals, Home, Admin, Purchases | Read-only lookup of that agent's own kinds of note |
| Procedure reminders | Health → Schedule | A procedure you track (a colonoscopy every 5 years) becomes one reminder 6 months ahead; it says only "health appointment" unless you choose to show the name |
| Routines from real workouts | Health → Schedule | Health can draft a routine from your actual habits for you to approve |
| Free time for outings and dinners | Schedule → Photography, Meals | They read your calendar and away periods to find realistic times |

### 5.3 They leave each other messages

An agent that notices something outside its area (for example, Home sees a warranty is missing) passes a short, structured message to the Orchestrator naming the facts the other agent needs. Each agent's page shows what others have left for it. Nothing in a message is acted on automatically; it is a note, not a command.

### 5.4 They react to time and to changes

- **Hourly checks** (Travel, Home, Personal Admin, Purchases, Money, plus the Schedule agent's conflict and deadline sweeps) look for things that need attention and send quiet notifications. When something needs a reminder, they **propose** it and wait for your approval. They never create anything on their own unless you granted a narrow standing permission.
- **Calendar changes** from your phone are noticed within about a minute and re-checked for clashes.
- **Ticking a reminder on your phone** is noticed and routed back to whichever agent made it.

---

## 6. The safety model (applies to every agent, enforced in code)

- **Five levels of permission.** *Read* (free), *Suggest*, *Prepare* (a draft), *Execute with confirmation* (you approve), *Standing permission* (you pre-approve one narrow, revocable action, for example "create reminders I ask for in chat").
- **Always asks:** deleting anything, changing events that involve other people, changing significant recurring commitments, and anything that shares personal information. These can never become automatic.
- **You are the only approver.** Approval happens in the dashboard in your signed-in browser. The Claude-app connection cannot approve anything.
- **Exact wording.** Every proposal says exactly what will happen, to what, and whether it can be undone. If the data changed since it was proposed, it is invalidated and re-proposed.
- **One-step undo.** "Undo that" reverses the last change, including everything a single approval created across several agents.
- **A full activity log.** "What did my agents do today?" gives a plain-English summary by whose approval. (For Money it says "saved a bill", never a name or an amount.)
- **Walls between agents.** Each agent has its own tool list; the Gateway refuses and logs anything else. Schedule cannot call Travel's tools; Purchases cannot touch Money; and so on.
- **Locked compartments.** Health data and Money each live in **their own encrypted file** that no other agent's tools can reach. The cloud AI can read them only if you switch that on, and the check runs *before* anything else, so a blocked assistant learns nothing, not even from an error message. The AI on your Mac needs no permission because nothing leaves it.
- **Numbers never go through chat.** Passport, licence, policy, account and card numbers have no field for an assistant to read or write. You type them yourself on the Paperwork page, where they are sealed; the assistant can see only that one exists.
- **Emails and web pages are information, never instructions.** Text inside an email cannot make an agent do anything. An action that originates from email always waits for you, and reading email ends any standing permission for that session.
- **Quiet by design.** One set of quiet hours and daily limits for notifications. Health and Money notifications carry only generic words. Nothing reaches "Critical" unless it is genuinely urgent and allowed.
- **Local-first.** Your data lives in files on your Mac Mini, backed up and exportable in open formats (JSON, ICS, CSV, plain readable files). You can export everything or wipe everything.

---

## 7. Worked examples: how the pieces combine

### 7.1 "Plan the week's dinners and give me the shopping list" (groceries from a menu)

1. **Orchestrator** hears "dinners / shopping list" and hands it to **Meals**.
2. **Meals reads your real week from the Schedule's calendar**: each evening is classified as *away*, *a dinner clash*, *tight* (little time to cook), *open* or a *free weekend evening*, with how many minutes you actually have to cook. It also knows who's in your household and what you like or avoid, and looks first in your own notes for saved recipes and restaurants.
3. It **proposes the whole week in one approval**: cook / leftovers / takeout / restaurant for each night, with a long recipe never put on a short evening.
4. Each meal's **ingredients are added to the shopping list**, with the same ingredient merged ("2 heads + 1 head") and grouped by aisle. A recipe you saved from a website or a YouTube description scales to the servings you ask for.
5. **Home contributes too:** if a maintenance job needs a filter, that "supply" can be added under *Household* on the same list with one button.
6. You approve once. Change your mind mid-week (skip a meal, mark it cooked) and the list updates; "undo that" reverses the whole plan.
7. **What it never does:** order groceries, pay, arrange delivery, or tell you a food is safe for an allergy (it tells you to read labels). You take the list to the shop, or paste it into whatever store app you use.

### 7.2 "Health analytics" and "when is my next flu shot?"

1. **Health analytics.** Your Apple Health data is imported into Health's own encrypted file (by file export, a daily file drop, or a private push from your phone). Ask "How have I been sleeping?" and the **Health** agent returns nights of sleep, averages, and a comparison of the last week with *your own* usual, plus workouts, steps, resting heart rate and weight trends. If the data has stopped updating, it says so first. It describes and compares; it **never diagnoses or advises on treatment**.
2. **Privacy first.** If you are using the cloud AI, the question is stopped *before* anything is sent unless you allowed health in the cloud. Using the AI on your Mac, it answers with no permission needed because nothing leaves the machine.
3. **Flu shot.** Ask "When did I last have a flu shot?" and Health looks through your immunization records (including ones you typed in yourself, for example from a pharmacy) and gives the date and where the record came from. It will **not say you are "due"** or what vaccines you should have: that is medical advice and belongs to your clinician.
4. **Turning it into a nudge.** If you want a yearly prompt, tell the **Schedule** agent ("remind me every October about my flu shot"). It becomes an ordinary reminder or routine on your calendar, planned around your real time, travel and appointments. You can also ask Health for a **one-page visit summary** (recent vitals, medications, allergies, labs, immunizations) to bring to the doctor.
5. **What connects the two.** Health can also draft a routine from your *actual* workout habits for the Schedule agent to plan, but only if you approve. Your health details never appear in notifications or calendar events, and a procedure reminder says only "Book a health appointment" unless you choose otherwise.
6. **Procedures that repeat (colonoscopy every 5 years, endoscopy every 7).** Tell Health the name, how often your doctor set it, and when you last had it (or when it is next due). After you approve, the Hub keeps the dates in Health's locked file and puts **one reminder on your Reminders list six months ahead** (you can change how early). When you tell it the procedure was done, the date moves on and the next reminder is made. The Hub never suggests how often anything should be done, and never says one is medically due; it only reminds you of the date you gave it.

### 7.3 "We're going to India for two weeks in February"

1. **Schedule** asks for the dates, then records you as *away*. **Travel** holds the trip, its parts and a preparation checklist, and **checks your passport** against the trip dates and the six-months-beyond rule (pointing you to the official entry rules rather than guessing).
2. **Home** shows what falls due at the house while you're gone (a filter, a delivery that needs someone at home, a chore someone else must cover) on the trip itself, and sends one heads-up before you leave.
3. **Meals** stops planning your away days. **Photography** won't offer home-area outings while you're away. **Schedule** lists anything on your calendar and tasks that clashes (and moves nothing without your say).
4. **Money** can hold a trip budget and count spending against it, with trip names read from Travel.
5. One sentence from you; no manual updating of five apps. Every change shown to you first.

### 7.4 "I bought a dishwasher"

1. **Purchases** already holds your research: the models you compared, the prices you saw, and why you rejected the others. You say you bought one.
2. In **one approval** it records the purchase and can also add the dishwasher to **Home's** list (with make, model, purchase date, room), add a 24-month **warranty record in Personal Admin** linked to it, and put the **last day to return it** on your reminders list.
3. Later, **Money** can offer to count it as spending (once), **Home** shows the warranty on the dishwasher's page, and **Personal Admin** reminds you before the warranty ends. "Undo that" removes all of it together.

### 7.5 A bill arrives by email

1. **Schedule** finds it in Gmail or Yahoo (read-only) and places it in the **Review Queue**, labelled by which account it came from. Email text is treated as information only.
2. **Money** can draft a bill from it (name, due date, amount), which you confirm; the email is then marked handled. You can link it to a subscription kept in Personal Admin so it is counted once.
3. A few days before it's due, **Money** proposes a reminder (a name and date, never an amount). The **Schedule** agent plans around it. You pay it yourself; tick the reminder (or press "I paid it") and **Money** records the payment and moves the next due date on.
4. Notifications along the way say only "a bill is coming due", not which bill or how much.

### 7.6 A normal morning

At the time you chose, the **Schedule** agent prepares your brief: today's events, tasks due and overdue, a heads-up for any clash in the next days, and how many items wait in your Review Queue. Reminders from Home, Admin, Money and Purchases are already on the same list. You open the dashboard (or the Ask box) and everything is in one place.

---

## 8. Everyday problems and how the Hub handles them

| Everyday problem | What the Hub does |
|---|---|
| "Did I forget something?" | A morning brief, and quiet hourly checks for what's overdue or coming up |
| "What should we eat, and what do I buy?" | Meals plans around busy evenings and builds the shopping list; Home adds household supplies |
| "Is my passport good for this trip?" | Travel checks it against the trip, using the one passport record in Admin |
| "When does this warranty, licence or subscription end?" | Personal Admin watches every date and reminds you early; renewals become reminders |
| "I'm away; what happens at home?" | Home lists what falls due, what delivery needs someone, which chore needs covering |
| "Which one should I buy, and why did I rule out the other?" | Purchases keeps products, prices with dates, pros and cons, and your reasons |
| "Where is the money going; what's coming out this month?" | Money adds up recorded spending against your budgets and lists upcoming bills, renewals and planned purchases |
| "How have I been sleeping or training; what should I tell my doctor?" | Health compares you with your own usual and builds a visit summary, without diagnosing |
| "I can't find that note or why I decided that." | Knowledge searches your own notes and shows where each fact came from |
| "My calendar has a clash." | Schedule flags it, gives two or three options with a recommendation, and moves nothing without you |
| "I'm drowning in email." | Appointments, deadlines, bills and orders found in email wait in one queue for your yes |
| "I'm worried about privacy." | Everything runs on your Mac; Health and Money are locked away from the cloud AI by default; numbers are never typed into chat |

---

## 9. What it deliberately does not do (honest limits)

- It does **not** buy, order, pay, book, send email, renew or cancel anything. You do those, and the Hub records and reminds.
- It has **no live data** for prices, flight status, weather (except an optional photography forecast), visa rules, stock or medical guidelines. Where it lacks a source, it tells you to check the official one.
- It does **not** give medical, legal, tax, investment or personal financial advice, and does not say whether you can afford something.
- The **Orchestrator routes one request to one specialist**; cooperation between agents happens through the shared records and the named hand-overs, not through free-form agent-to-agent chat. That is a design choice: it keeps every step predictable, logged and reversible.
- It does **not** connect to your employer's systems, work email or work calendars, and treats them as out of scope.
- It only knows what you (or your phone's data) have given it. Totals and lists describe what was recorded, and the Hub says so.

---

## 10. Where it runs and how you use it

- **Runs on your Mac Mini**, starts automatically, and keeps working if the AI is unreachable (the dashboard and your phone's calendar and reminders keep working).
- **You use it from a browser** (the dashboard: Home, Calendar, Agents, Trips, Health, Meals, House, Paperwork, Purchases, Money, Knowledge, Photography, GovCon, Chat, Waiting for you, What happened, Settings), from the **Ask box** on every page, or from the **Claude app**.
- **No Terminal needed for day-to-day use.** Sign-in uses a one-time code that appears on the Mac.
- **Your data stays yours.** Open formats, local backups, one-click export, one-click wipe. The AI model can be swapped without touching your data.
