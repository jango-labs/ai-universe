/** The agents the Hub knows about, as shown on the Agents page. "live" agents are built and working; "planned" ones would be roadmap cards only (none now). Keep these descriptions in step with what each agent's tools actually do. */
export interface AgentDef {
  id: string;
  number: number;
  name: string;
  status: 'live' | 'planned';
  purpose: string;
  responsibilities: string[];
  notResponsible: string[];
  /** What it will need from the shared Hub (planned agents) or reads from today (live). */
  relies: string;
}

export const AGENTS: AgentDef[] = [
  {
    id: 'schedule', number: 1, name: 'Schedule & Productivity Manager', status: 'live',
    purpose: 'Your chief of staff for time: keeps commitments, tasks and routines in one trustworthy place, catches clashes early, and turns each day and week into a realistic plan. It proposes and, with your approval, makes the change; it never books, buys or sends anything.',
    responsibilities: [
      'Your calendar: reading it, finding free time, adding and changing events on the Hub calendar, and warning about overlaps, overloaded days and deadlines at risk',
      'Tasks and reminders (kept in Apple Reminders), with priority, effort and hard or soft deadlines; time blocks for the ones you want scheduled',
      'Routines (fixed classes or flexible habits) and standing commitments, shown with when they happen next and how they went',
      'Daily and weekly plans, and a morning brief and weekly review; unfinished work is offered a new time or dropped, never silently moved',
      'Away periods: you can say you are away, and Travel sets them for booked trips; it plans around them',
      'Reading Gmail and Yahoo (read only) and putting appointments, deadlines and action items in the Review Queue for you to accept, edit or dismiss; it can draft a reply in chat but never sends one',
      'Private events (shown as "Appointment" or busy only), calendars left out of planning, and quiet hours and limits on how often it interrupts you',
      'Showing what it did and why ("what did my agents do today?", "why is this here?"), undoing its last change, exporting your data, and keeping the standing permissions you have granted',
    ],
    notResponsible: [
      'Booking, buying, paying for or sending anything (email sending is switched off)',
      'Trips, flights and hotels (Travel), meals and groceries (Meals), photo outings (Photography), health content or workout design (Health)',
      'Bills, renewals and household maintenance logic (roadmap agents)',
      'Storing notes or research (Knowledge)',
      'Inviting or messaging other people, or changing events that involve them without your approval',
      'Anything touching employer systems, work email or business calendars',
    ],
    relies: 'Apple Calendar & Reminders (through the Mac helper), Gmail and Yahoo (read-only), your scheduling preferences and memory, the away periods shared with Travel, notifications to your phone and Mac, and the Gateway that asks you before any change',
  },
  {
    id: 'travel', number: 2, name: 'Travel Manager', status: 'live',
    purpose: 'Keeps your personal trips straight: what is booked, what is missing, what could go wrong, and what to do before you leave. It records and checks; it never books, pays or sends anything.',
    responsibilities: [
      'Trips and their parts: flights, stays, ground transport, activities, each in its own local time zone',
      'A day-by-day itinerary with problems flagged (tight connections, nights with nowhere to stay, passport validity, overlaps)',
      'Marking you away for booked trips, so the Schedule agent plans around them',
      'A preparation checklist, optionally as Reminders tasks',
      'Putting the trip on your Hub calendar (with your approval)',
      'Timely alerts: check-in opening, when to be at the airport, preparation nudges, expiring documents',
      'Encrypted storage for tickets, confirmations and passport scans; for your passport only the country and expiry date are kept, never the number',
      'Turning travel emails found in the Review Queue into draft trip parts (adding one asks you first)',
    ],
    notResponsible: [
      'Booking, buying, paying for or cancelling anything',
      'Contacting airlines, hotels or other people',
      'Visa, entry, health, currency or weather facts (it has no live source and will tell you to check the official one)',
      'Everyday calendar and task planning (that is the Schedule agent)',
      'Business travel, employer systems or work email',
      'Budgets and expenses, meals, health, purchases',
    ],
    relies: 'Hub calendar and Reminders, the away-state shared with the Schedule agent, the Documents service, notifications, your travel preferences, and travel emails held in the Review Queue',
  },
  {
    id: 'home', number: 3, name: 'Home Maintenance & Chore Coordinator', status: 'live',
    purpose: 'Keeps the house running: what needs looking after and when, the chores, the deliveries you are expecting and the tradespeople you use, and what has been done. Jobs that are coming due become ordinary Reminders tasks (after you approve), so the Schedule agent finds time for them. It keeps records and reminders; it never books, hires, buys or contacts anyone.',
    responsibilities: [
      'The things you look after: appliances, systems like the furnace, parts of the house and outdoor items, with make, model and age',
      'Repeating maintenance jobs ("every 3 months", "each March and September") with the next due date, who does it, and what has to be bought',
      'Household chores, who does each one, and when it is next due',
      'A record of what was done, when, by whom and what it cost; ticking a home reminder off in Reminders records it and sets the next date',
      'Deliveries and repair visits you are expecting, including drafts from delivery emails in the Review Queue',
      'Your tradespeople: what they do, how you rate them and when you last used them',
      'What falls due at home while you are away, shown on the trip too',
      'The warranty, manual and receipts for each appliance, read from Personal Admin; supplies a job needs can go on the shopping list',
    ],
    notResponsible: [
      'Hiring, booking, buying, ordering or paying for anything, or contacting a tradesperson or a household member',
      'Keeping warranties, manuals, receipts and insurance (Personal Admin)',
      'Repair instructions for gas, mains electrical, roof or structural work, or judging whether something is safe',
      'Knowing the manufacturer\'s schedule: it uses the rhythm you give it',
      'Everyday calendar and task planning (the Schedule agent), trips (Travel), meals (Meals)',
      'Door codes, alarm codes or passwords: it never asks for or keeps them',
    ],
    relies: 'Your tasks and calendar (so reminders are planned by the Schedule agent), away periods and trips from Travel, the paperwork kept by Personal Admin, the Review Queue for delivery emails, your household list, and your own house notes in the Second Brain (read only)',
  },
  {
    id: 'knowledge', number: 4, name: 'Knowledge', status: 'live',
    purpose: 'Finds, explains and connects what is in your Second Brain (your Obsidian notes, people, places, trips, projects, purchases, decisions and the documents you captured), and shows where every fact came from and how sure the Brain is of it.',
    responsibilities: [
      'Searching the Second Brain by meaning and words, and opening a note with its facts and the source excerpts behind them',
      'Following links between notes: what is connected to a person, place, trip, project or purchase',
      'Saying where a fact came from, reading the original wording on request, and telling checked facts from unchecked ones',
      'What was true on a date, and what has since been replaced (history)',
      'Projects with their goals and next actions, dated things on a timeline, what is coming up and what was added lately',
    ],
    notResponsible: [
      'Writing to, editing or deleting anything in the Second Brain (it only reads)',
      'The Brain\'s encrypted Protected records (health, finance, insurance, tax, legal, identity)',
      'Doing anything with what it finds: reminders, calendar entries, tasks, purchases and messages go through the other agents and your approval',
      'Work or employer information, and your email or photo libraries (those stay with their own services)',
    ],
    relies: 'The Second Brain service on this Mac (read-only access with its own read key from the Keychain; nothing is copied into the Hub). A cloud assistant may read your notes only after you switch that on under Knowledge > Settings. Photography and Meals may look up their own kinds of note (places, techniques, equipment, recipes, restaurants) and nothing else.',
  },
  {
    id: 'photography', number: 5, name: 'Photography', status: 'live',
    purpose: 'Plans your photo outings: keeps a list of shoots you want to do, works out when the light is right (golden hour, blue hour, dark sky), finds the times you are actually free, and, if you switch it on, checks the weather forecast.',
    responsibilities: [
      'A list of shoots: what to photograph, the kind of light, how long, where, and what gear to bring; your own places, techniques and equipment come from the Second Brain',
      'When the light happens each day at home or at a place you give (worked out on this Mac, no internet needed)',
      'Best windows for a shoot: right light, free on your calendar, not while you are away, and good weather when weather is switched on',
      'Choosing any day, or your own start and end time, and showing the light and forecast for it (with pictures); putting a chosen shoot on your Hub calendar (only after you approve) and taking it off again',
    ],
    notResponsible: [
      'Editing, storing or sorting photos (it never sees your pictures)',
      'Booking, buying or paying for anything: permits, flights, gear, models',
      'Contacting or inviting anyone',
      'Trips and flights (the Travel agent); everyday scheduling (the Schedule agent)',
      'Treating a forecast as certain: weather is a guess, and it says so',
    ],
    relies: 'Your Hub calendar (free time), your away periods, the sun position worked out locally, and optionally a weather forecast service (off until you turn it on)',
  },
  {
    id: 'meals', number: 6, name: 'Meal Planner & Grocery Concierge', status: 'live',
    purpose: 'Plans what you eat around your evenings and your household: which nights are busy, tight or free, who is home, what you like and avoid, and the shopping list that follows. It suggests; it never orders or buys.',
    responsibilities: [
      'Reading each coming evening from your calendar and away periods: dinner clash, tight, open or free, and how many minutes there are to cook',
      'A meal plan for breakfast, lunch, dinner and snacks: cook, leftovers, takeout or restaurant, proposed a whole week at a time for one approval',
      'A shopping list built from the planned meals (same ingredient merged, grouped by aisle) plus things you add',
      'A recipe collection: save a recipe from a web page, a YouTube video\'s description, pasted text or by typing; a planned meal can use it, scaled to the servings, and its ingredients fill the shopping list',
      'Using your own restaurants and saved notes from the Second Brain first',
      'Remembering diet, foods to avoid, usual dinner time, how long you will cook, and who is in the household',
    ],
    notResponsible: [
      'Ordering, buying, paying, booking, reserving or arranging delivery, and contacting any shop or restaurant',
      'Nutrition, calorie or medical diet advice, and declaring any food safe for an allergy (you are always told to check labels)',
      'Inventing restaurants, menus, prices or opening hours, or guessing what is in your fridge',
      'Reading a video\'s spoken words, or recipes from photos and PDFs',
      'Changing your calendar, tasks or notes, and anything about work',
    ],
    relies: 'Your calendar (planning calendars) and away periods, your household and food preferences, the Second Brain for saved recipes and restaurants (read-only, and a cloud assistant needs your switch under Knowledge > Settings)',
  },
  {
    id: 'health', number: 7, name: 'Health Manager', status: 'live',
    purpose: 'Brings the health information from your Apple Health app into one private place and helps you understand it: sleep, activity, workouts, vitals, immunizations, lab results, medications and allergies. It describes and compares; it never diagnoses or gives medical advice.',
    responsibilities: [
      'Importing your Apple Health export, and keeping it fresh through a daily file drop or a private push from your phone',
      'Sleep, activity, workouts and vitals with charts, compared with your own usual',
      'Immunizations, lab results (with the range printed on the result), conditions, medications, allergies, procedures',
      'A one-page summary for a doctor visit',
      'A draft routine based on your real workout habits, for the Schedule agent to plan (only if you approve)',
      'Records you type in yourself (for example a pharmacy flu shot), which only you can add or delete',
      'A repeat schedule for procedures you tell it about (a colonoscopy every 5 years, an endoscopy every 7) with ONE reminder on your Reminders list ahead of the date (6 months by default). The interval is yours, from your doctor; the date moves on when you say it was done',
      'Telling you when your data has stopped updating',
    ],
    notResponsible: [
      'Diagnosing, treating, or saying a result is fine or not',
      'Advice about medication, doses, vaccines due, or how often to be screened (the interval is always the one you give it)',
      'Booking appointments, refills or tests, or contacting anyone',
      'Seeing your calendar or email',
      'Workout or meal design (yet), nutrition tracking',
      'Putting health details in alerts, calendar events or messages to other agents. A procedure reminder says only "Book a health appointment" unless you choose to show the name',
    ],
    relies: 'Your Apple Health data, sent from your iPhone as an export, a daily file in iCloud Drive, or a private push. Stored in its own database, separate from everything else. A cloud AI can read it only if you switch that on under Health > Privacy; the AI on this Mac needs no switch because nothing leaves the Mac.',
  },  {
    id: 'admin', number: 8, name: 'Personal Admin & Documents', status: 'live',
    purpose: 'Keeps the paperwork of life in order, above all the dates: passports, licences, registrations, insurance, warranties, subscriptions, memberships and contracts, with their papers in the encrypted vault. It watches for what is running out, turns coming renewals into reminders (after you approve) and keeps identity numbers sealed. It never renews, pays, cancels or contacts anyone.',
    responsibilities: [
      'A record for each piece of paperwork that can run out or renew, with whose it is, the issuer and the date, and how early to start reminding you',
      'Watching the dates: what has expired, what is coming up, and quiet notifications as each approaches',
      'Renewal reminders on your Reminders list, one per expiry date; after you tick one off it waits for the new date',
      'Subscriptions and what they cost a year, and ones that renew by themselves',
      'The papers themselves, in the same encrypted vault Travel uses, attached to the right record',
      'Policy, licence and passport numbers, sealed with the vault key and shown only to you on the Paperwork page, never to an assistant',
      'One passport record that Travel checks trips against, and the warranty and manual for each appliance that Home shows',
      'Draft records from bill and renewal emails in the Review Queue',
    ],
    notResponsible: [
      'Renewing, paying, cancelling, applying for or signing anything, or contacting any agency, insurer or company',
      'Taking, repeating or storing an identity number in chat',
      'Reading the contents of your files (it sees names and dates)',
      'Legal, tax or insurance advice, or what a country or an issuer will accept',
      'Bills due, payment status and budgets (the Finance agent, not built yet)',
      'Tickets and trip papers (Travel), appliances and upkeep (Home)',
    ],
    relies: 'The shared Documents vault (with Travel), your tasks and calendar so renewals are planned by the Schedule agent, the Review Queue for bill and renewal emails, the paperwork links to Home, and your own notes on purchases and policies in the Second Brain (read only)',
  },
  {
    id: 'purchases', number: 9, name: 'Purchase & Product Research', status: 'live',
    purpose: 'Remembers your research on significant purchases so you never start from scratch: the products you considered with their prices (and when you saw them), specs, pros and cons, what you rejected and why, what you chose and why, and what you bought. Tell it you bought something and, with one approval, it can add it to your home list, add its warranty to Personal Admin and set a reminder for the return deadline. It never buys, orders or pays.',
    responsibilities: [
      'A search for each thing you may buy, with a budget and a date you want it by',
      'The products in each search: price and the day it was seen, specs, pros, cons, reviews, links kept for you',
      'A side-by-side comparison against your budget, with prices more than 30 days old flagged',
      'Rejected products with the reason you ruled them out, so you do not research them twice',
      'Which product you chose and why, and the price history of each product',
      'What you bought: price, shop, warranty, return deadline; and the connected things made in the same approval (a thing at home, a warranty record, a return reminder)',
      'Looking in your Second Brain for earlier research, and drafting a purchase from an order email in the Review Queue',
    ],
    notResponsible: [
      'Buying, ordering, reserving or paying for anything, or contacting a shop',
      'Live prices, stock, deals or review scores: it has none, and every price is one that was noted with its date',
      'Browsing the web or opening a link',
      'Your household money, bills and budgets (Finance)',
      'The upkeep of what you bought (Home) or its warranty paperwork (Personal Admin), beyond creating them when you record a purchase',
    ],
    relies: 'Your own notes about products, equipment and vehicles in the Second Brain (read only), the Review Queue for order emails, and, when you record a purchase, Home, Personal Admin and your Reminders list. Money reads your planned and bought purchases from here.',
  },
  {
    id: 'finance', number: 10, name: 'Personal Finance & Household Money', status: 'live',
    purpose: 'Keeps the household\'s money in view: recurring bills and what you paid, what you spent, budgets you set, standing commitments, and what is coming out in the next 30 days from every place it is known. Money is the most protected thing in the Hub: it lives in its own encrypted compartment, and the cloud AI cannot see it unless you switch that on. It records and adds up; it never moves money, pays or gives advice.',
    responsibilities: [
      'Recurring bills with the usual amount, how often, the next due date and whether each pays itself; recording that you paid one moves the date on',
      'Bill reminders on your Reminders list (name and date only, never an amount); ticking one off records the bill as paid',
      'Expenses you record, by category, with this month against your budgets and last month for comparison',
      'Budgets you set: overall, per category, and per trip, with what each trip has cost',
      'Standing commitments such as a loan payment, with when each ends',
      'What is coming out: bills, commitments, the subscriptions and renewals kept in Personal Admin, and planned purchases from Purchases',
      'Logging a purchase from Purchases as an expense, and drafting a bill from a bill email in the Review Queue',
    ],
    notResponsible: [
      'Moving, sending, transferring or paying money, or connecting to a bank, card or broker',
      'Keeping account, card or routing numbers: there is no place for them, and it will not accept them',
      'Investment, tax, legal or personal financial advice, whether you can afford something, or what a budget should be',
      'Knowing spending nobody recorded: totals add up only what was entered',
      'Sharing amounts with other agents (only a bill\'s name and date ever reach your reminders)',
      'Anything about work, a business or an employer',
    ],
    relies: 'Its own encrypted compartment (finance.db), your Reminders list for bill reminders, the subscriptions and renewals in Personal Admin, planned and bought purchases from Purchases, trip names from Travel, and the Review Queue for bill emails. The cloud AI may read your money only after you allow it under Money > Privacy; the AI on this Mac needs no permission.',
  },
];

export function agentDef(id: string): AgentDef | undefined {
  return AGENTS.find((a) => a.id === id);
}
