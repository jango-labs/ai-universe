// Public, plain-language summary of the Personal AI Hub's agent roster. Names and one-line jobs only: no tools, data, prompts or private details.
// Mirrors the Hub's own registry (eleven live specialists, numbered 1–11) plus its orchestrator. If the registry changes, update this list: the page counts from it.

export interface PublicAgent { number: number; name: string; short: string; job: string }

export const ORCHESTRATOR = {
  name: "Orchestrator",
  job: "Reads each request and hands it to the right specialist.",
};

export const AGENTS: PublicAgent[] = [
  { number: 1, name: "Schedule & Productivity", short: "Schedule", job: "Time, tasks and routines in one trustworthy place, with clashes caught early." },
  { number: 2, name: "Travel", short: "Travel", job: "Trips straight: what is booked, what is missing, what to do before leaving." },
  { number: 3, name: "Home & Chores", short: "Home", job: "What needs looking after, the chores, deliveries and who does what." },
  { number: 4, name: "Knowledge", short: "Knowledge", job: "Finds and connects what is in the Second Brain." },
  { number: 5, name: "Photography", short: "Photos", job: "Plans photo outings around the light and free time." },
  { number: 6, name: "Meals & Groceries", short: "Meals", job: "Plans meals around the week and builds the shopping list." },
  { number: 7, name: "Health", short: "Health", job: "Brings Apple Health data into one private place to understand it." },
  { number: 8, name: "Personal Admin", short: "Admin", job: "Paperwork and the dates that matter: renewals, warranties, subscriptions." },
  { number: 9, name: "Purchase Research", short: "Purchases", job: "Remembers the research on significant purchases so it never restarts." },
  { number: 10, name: "Household Money", short: "Money", job: "Bills, budgets and what is coming out in the next 30 days." },
  { number: 11, name: "GovCon Intelligence", short: "GovCon", job: "Federal contracting research and briefings." },
];
