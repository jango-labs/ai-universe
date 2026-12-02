import crypto from 'node:crypto';
import type { Clock } from './clock.ts';
import type { Db } from './db/index.ts';

/**
 * Handshakes: the few, named ways one agent's information is used by another.
 *
 * The agents are not separate apps. They share one set of records (the calendar, Reminders, the Documents vault, the Review Queue,
 * the household and the away periods) and a short list of agreed hand-overs between them. This file is that list. A hand-over that is
 * not written here does not exist: the code that performs it names its handshake id, every use is written to the message log (so
 * "what did my agents do together today?" has an answer), and a test makes sure each one is real.
 *
 * What crosses is always the minimum: names, dates and counts. Never a booking reference, an identity number or a health detail.
 */
export interface Handshake {
  id: string;
  from: string;
  to: string;
  /** Short title shown on the Agents page. */
  label: string;
  /** What actually crosses, in plain words. */
  detail: string;
  /** read: the receiver looks something up. task: becomes a Reminders task. event: reacts when something changes. draft: prepares something for you to approve. */
  how: 'read' | 'task' | 'event' | 'draft';
  /** True for hand-overs that existed before Home and Personal Admin were added. */
  existing?: boolean;
}

export const HANDSHAKES: Handshake[] = [
  // ---- new with Home (Agent 3) and Personal Admin (Agent 8) ----
  { id: 'home.tasks', from: 'home', to: 'schedule', how: 'task', label: 'Home jobs become your tasks', detail: 'Maintenance that is coming due becomes a Reminders task (after you approve), so the Schedule agent plans time for it like any other task.' },
  { id: 'tasks.home_done', from: 'schedule', to: 'home', how: 'event', label: 'Ticking it off updates the house', detail: 'When you tick a home task in Reminders, Home records the service and works out the next due date.' },
  { id: 'home.away_impact', from: 'home', to: 'travel', how: 'read', label: 'Home while you are away', detail: 'A trip shows what falls due at home while you are gone: maintenance, deliveries and chores.' },
  { id: 'home.records', from: 'admin', to: 'home', how: 'read', label: 'Warranties and manuals for each appliance', detail: 'An appliance or system shows the warranty, manual, receipt and service contract Personal Admin keeps for it.' },
  { id: 'home.supplies', from: 'home', to: 'meals', how: 'draft', label: 'Supplies go on the shopping list', detail: 'Things a job needs (a filter, a bulb) can be added to the shopping list under Household, when you press the button.' },
  { id: 'home.review', from: 'schedule', to: 'home', how: 'draft', label: 'Delivery and repair emails', detail: 'Shipping and service emails held in the Review Queue can become a draft delivery for you to confirm.' },
  { id: 'home.brain', from: 'knowledge', to: 'home', how: 'read', label: 'Your notes about the house', detail: 'Home can look up your own notes about appliances, products and places in the Second Brain (read only, notes about the house only).' },
  { id: 'admin.tasks', from: 'admin', to: 'schedule', how: 'task', label: 'Renewals become your tasks', detail: 'A record that is coming up for renewal becomes a Reminders task with a deadline (after you approve).' },
  { id: 'tasks.admin_done', from: 'schedule', to: 'admin', how: 'event', label: 'Ticking it off asks for the new date', detail: 'When you tick a renewal task, Personal Admin asks for the new expiry date and closes the renewal.' },
  { id: 'admin.passport', from: 'admin', to: 'travel', how: 'read', label: 'One passport record', detail: 'Travel checks your trips against the passport record in Personal Admin (country and expiry only, never the number), so it is entered once.' },
  { id: 'admin.review', from: 'schedule', to: 'admin', how: 'draft', label: 'Bills and renewals from email', detail: 'Renewal and bill emails held in the Review Queue can become a draft record for you to confirm.' },
  { id: 'admin.brain', from: 'knowledge', to: 'admin', how: 'read', label: 'Your notes on purchases and policies', detail: 'Personal Admin can look up your own notes about products, vehicles and insurance in the Second Brain (read only; the Brain\'s protected records stay locked).' },
  { id: 'vault.shared', from: 'admin', to: 'travel', how: 'read', label: 'One encrypted document vault', detail: 'Travel and Personal Admin keep files in the same encrypted vault. Each sees only its own kinds of file.' },
  // ---- new with Purchases (Agent 9) and Finance (Agent 10) ----
  { id: 'purchases.home', from: 'purchases', to: 'home', how: 'draft', label: 'A purchase becomes something you look after', detail: 'When you record that you bought something, it can be added to your home list (make, model, date) in the same approval.' },
  { id: 'purchases.admin', from: 'purchases', to: 'admin', how: 'draft', label: 'A purchase gets its warranty', detail: 'The same approval can add a warranty record in Personal Admin, linked to the thing at home, with the expiry worked out from the warranty length.' },
  { id: 'purchases.return', from: 'purchases', to: 'schedule', how: 'task', label: 'The return window becomes a reminder', detail: 'The same approval can put the last day to return it on your Reminders list, so the Schedule agent plans around it.' },
  { id: 'purchases.review', from: 'schedule', to: 'purchases', how: 'draft', label: 'Order emails', detail: 'Order and receipt emails held in the Review Queue can become a draft purchase for you to confirm.' },
  { id: 'purchases.brain', from: 'knowledge', to: 'purchases', how: 'read', label: 'Your earlier research and notes', detail: 'Purchases can look up your own notes about products, equipment, vehicles and preferences in the Second Brain (read only; its protected records stay locked).' },
  { id: 'finance.purchases', from: 'purchases', to: 'finance', how: 'read', label: 'Planned and bought purchases', detail: 'Money reads what you plan to buy (title, date, favourite\'s price or budget) and what you bought, and can log a purchase as an expense. Nothing goes back.' },
  { id: 'finance.admin', from: 'admin', to: 'finance', how: 'read', label: 'Subscriptions and renewals', detail: 'Money reads the renewals and subscription amounts kept in Personal Admin, so they are entered once and counted once.' },
  { id: 'finance.trips', from: 'travel', to: 'finance', how: 'read', label: 'Trip budgets', detail: 'Money reads trip names and dates so expenses can be counted toward a trip and compared with its budget.' },
  { id: 'finance.tasks', from: 'finance', to: 'schedule', how: 'task', label: 'Bills become your tasks', detail: 'A bill coming due becomes a Reminders task (name and date only, never an amount) after you approve, so the Schedule agent plans around it.' },
  { id: 'tasks.finance_done', from: 'schedule', to: 'finance', how: 'event', label: 'Ticking it off records the payment', detail: 'When you tick a bill reminder in Reminders, Money records the bill as paid and sets the next due date.' },
  { id: 'finance.review', from: 'schedule', to: 'finance', how: 'draft', label: 'Bill emails', detail: 'Bill and statement emails held in the Review Queue can become a draft bill for you to confirm.' },
  // ---- the connections that already existed ----
  { id: 'travel.away', from: 'travel', to: 'schedule', how: 'event', existing: true, label: 'Trips mark you away', detail: 'A booked trip sets an away period; the Schedule agent stops planning at-home items and lists what clashes.' },
  { id: 'health.procedures', from: 'health', to: 'schedule', how: 'task', label: 'Procedure reminders', detail: 'A procedure you track (for example a screening every few years) becomes one Reminders task, ahead of its date. The task says only "health appointment" unless you choose to show the name.' },
  { id: 'health.routine', from: 'health', to: 'schedule', how: 'draft', existing: true, label: 'Routines from real workouts', detail: 'Health can draft a routine from your actual workout habits for the Schedule agent to plan, if you approve.' },
  { id: 'photo.calendar', from: 'schedule', to: 'photography', how: 'read', existing: true, label: 'Free time for photo outings', detail: 'Photography reads your calendar and away periods to find windows when you are free.' },
  { id: 'meals.calendar', from: 'schedule', to: 'meals', how: 'read', existing: true, label: 'Busy evenings shape the meal plan', detail: 'Meals reads each evening from your calendar and away periods to decide what is realistic to cook.' },
  { id: 'brain.photo_meals', from: 'knowledge', to: 'photography', how: 'read', existing: true, label: 'Your notes inform the plan', detail: 'Photography and Meals look up your own saved places, techniques, recipes and restaurants (their own kinds of note only).' },
];

export function handshake(id: string): Handshake {
  const h = HANDSHAKES.find((x) => x.id === id);
  if (!h) throw new Error(`Unknown handshake "${id}".`);
  return h;
}

/** Write one use of a handshake to the message log. `summary` is plain words and must not contain private details. */
export function recordHandshake(db: Db, clock: Clock, id: string, summary: string, payload: Record<string, unknown> = {}): void {
  const h = handshake(id);
  db.prepare('INSERT INTO agent_messages (id, from_agent, to_agents, type, subject, payload, privacy_tags, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(crypto.randomUUID(), h.from, JSON.stringify([h.to]), 'FYI', `handshake:${id}`, JSON.stringify({ summary: summary.slice(0, 300), ...payload }).slice(0, 2000), '["general"]', clock.now().toISOString());
}

export interface HandshakeUse { id: string; count: number; lastAt: string | null; lastSummary: string | null }

/** How often each handshake has been used lately. */
export function handshakeUsage(db: Db, clock: Clock, days = 7): HandshakeUse[] {
  const since = new Date(clock.now().getTime() - days * 86400_000).toISOString();
  const rows = db.prepare("SELECT subject, payload, created_at FROM agent_messages WHERE subject LIKE 'handshake:%' AND created_at >= ? ORDER BY created_at DESC").all(since) as { subject: string; payload: string; created_at: string }[];
  const by = new Map<string, HandshakeUse>();
  for (const r of rows) {
    const id = r.subject.slice('handshake:'.length);
    const u = by.get(id) ?? { id, count: 0, lastAt: r.created_at, lastSummary: null };
    u.count++;
    if (u.lastSummary === null) { try { u.lastSummary = (JSON.parse(r.payload) as { summary?: string }).summary ?? null; } catch { /* keep null */ } }
    by.set(id, u);
  }
  return HANDSHAKES.map((h) => by.get(h.id) ?? { id: h.id, count: 0, lastAt: null, lastSummary: null });
}

/** Messages other agents have left for this agent (most recent first). The agents' own inbox; nothing here is acted on automatically. */
export function messagesFor(db: Db, clock: Clock, agent: string, days = 14): { id: string; from: string; type: string; subject: string; payload: unknown; at: string }[] {
  const since = new Date(clock.now().getTime() - days * 86400_000).toISOString();
  const rows = db.prepare("SELECT id, from_agent, to_agents, type, subject, payload, created_at FROM agent_messages WHERE subject NOT LIKE 'handshake:%' AND created_at >= ? ORDER BY created_at DESC LIMIT 200").all(since) as { id: string; from_agent: string; to_agents: string; type: string; subject: string; payload: string; created_at: string }[];
  return rows.filter((r) => { try { return (JSON.parse(r.to_agents) as string[]).includes(agent); } catch { return false; } })
    .map((r) => ({ id: r.id, from: r.from_agent, type: r.type, subject: r.subject, payload: ((): unknown => { try { return JSON.parse(r.payload); } catch { return null; } })(), at: r.created_at }));
}
