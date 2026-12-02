import { arr, bool, int, num, obj, str, type Schema } from '../../core/permissions/schemas.ts';
import { DELIVERY_STATUSES, ITEM_KINDS, WHO } from '../../services/home/service.ts';

const DATE = 'a date like 2026-11-01';
const CADENCE: Schema = {
  description: 'How often. Either {"every": 3, "unit": "months"} (unit: days, weeks, months or years), or for maintenance {"months": [3, 9]} (due from the 1st of those months), or for a chore {"weekdays": [1, 4]} (0 is Sunday).',
  type: 'object',
  properties: { every: int('How many units between times', 1, 120), unit: { type: 'string', enum: ['days', 'weeks', 'months', 'years'] }, months: arr(int('Month number', 1, 12)), weekdays: arr(int('Day number, 0 = Sunday', 0, 6)) },
  additionalProperties: false,
};

const ITEM: Record<string, Schema> = {
  name: str('What it is, e.g. "Dishwasher" or "Furnace"'),
  kind: { type: 'string', enum: [...ITEM_KINDS], description: 'appliance, system (furnace, water heater), structure (roof, windows), outdoor, electronics or other' },
  room: str('Where it is, e.g. "Kitchen"'), make: str('Make'), model: str('Model'), serial: str('Serial number (optional)'),
  purchasedOn: str(`When it was bought, ${DATE}`), installedOn: str(`When it was installed, ${DATE}`), status: { type: 'string', enum: ['active', 'retired'] },
  knowledgeRef: str('Reference of a note about it in the Second Brain'), notes: str('Short note'),
};
const MAINT: Record<string, Schema> = {
  itemId: str('The item this is for (optional)'), title: str('The job, e.g. "Replace the HVAC filter"'), cadence: CADENCE,
  lastDoneOn: str(`When it was last done, ${DATE}. Ask if you do not know.`), nextDue: str(`Override the next due date, ${DATE}`),
  leadDays: int('Start reminding this many days before it is due (default 7)', 0, 120), effortMinutes: int('About how long it takes, in minutes', 1, 1440),
  who: { type: 'string', enum: [...WHO], description: 'me, contractor or either' }, contractorId: str('The tradesperson who usually does it'),
  hard: bool('True if it matters for safety or a warranty if it slips'), supply: str('What has to be bought, e.g. "20x25x1 air filter"'), notes: str('Short note'), active: bool('False pauses the job'),
};
const CHORE: Record<string, Schema> = {
  title: str('The chore, e.g. "Take out the bins"'), room: str('Where'), cadence: CADENCE, assignedTo: str('A first name from the household'), minutes: int('About how long it takes', 1, 600),
  lastDoneOn: str(`When it was last done, ${DATE}`), nextDue: str(`Override the next due date, ${DATE}`), asTask: bool('Also remind through Reminders'), active: bool('False pauses the chore'), notes: str('Short note'),
};
const DELIVERY: Record<string, Schema> = {
  what: str('What is coming, e.g. "Air filters"'), carrier: str('Carrier or shop'), expectedOn: str(`Expected day, or the first day of the window, ${DATE}`), expectedTo: str(`Last day of the window, ${DATE}`),
  status: { type: 'string', enum: [...DELIVERY_STATUSES] }, needsSomeone: bool('A signature, or someone at home, is needed'), notes: str('Short note (no tracking numbers)'),
};
const CONTRACTOR: Record<string, Schema> = {
  name: str('Name or company'), trade: str('What they do, e.g. "plumber"'), phone: str('Phone'), email: str('Email'), rating: int('Your rating, 1 to 5', 1, 5), notes: str('Short note'),
};

/** Argument descriptions for the Home tools. */
export const HOME_SCHEMAS: Record<string, Schema> = {
  home_overview: obj({ days: int('How many days ahead (default 14)', 1, 120) }),
  home_items_list: obj({ includeRetired: bool('Also show retired items') }),
  home_item_get: obj({ itemId: str('Item id') }, ['itemId']),
  home_maintenance_list: obj({ includeInactive: bool('Also show paused jobs'), itemId: str('Only jobs for this item') }),
  home_chores_list: obj({ assignedTo: str('Only this person\'s chores'), includeInactive: bool('Also show paused chores') }),
  home_deliveries_list: obj({ includeFinished: bool('Also show arrived, missed and cancelled') }),
  home_contractors_list: obj({}),
  home_service_history: obj({ itemId: str('Only this item'), limit: int('How many entries (default 20)', 1, 100) }),
  home_away_impact: obj({ from: str(`First day away, ${DATE}`), to: str(`Last day away, ${DATE}`) }, ['from', 'to']),
  home_import_from_review: obj({ reviewItemId: str('Review Queue item id') }, ['reviewItemId']),
  home_item_save: obj({ itemId: str('Pass to change an existing item'), ...ITEM }),
  home_item_delete: obj({ itemId: str('Item id') }, ['itemId']),
  home_maintenance_save: obj({ jobId: str('Pass to change an existing job'), ...MAINT }),
  home_maintenance_done: obj({ jobId: str('Job id'), doneOn: str(`The day it was done (default today), ${DATE}`), summary: str('What was done'), contractorId: str('Who did it, if a tradesperson'), cost: num('What it cost, in dollars (optional)', 0, 1_000_000) }, ['jobId']),
  home_maintenance_delete: obj({ jobId: str('Job id') }, ['jobId']),
  home_chore_save: obj({ choreId: str('Pass to change an existing chore'), ...CHORE }),
  home_chore_done: obj({ choreId: str('Chore id'), doneOn: str(`The day it was done (default today), ${DATE}`) }, ['choreId']),
  home_chore_delete: obj({ choreId: str('Chore id') }, ['choreId']),
  home_delivery_save: obj({ deliveryId: str('Pass to change an existing delivery'), ...DELIVERY, sourceRef: str('From home_import_from_review, so the email is marked handled') }),
  home_delivery_delete: obj({ deliveryId: str('Delivery id') }, ['deliveryId']),
  home_contractor_save: obj({ contractorId: str('Pass to change an existing contractor'), ...CONTRACTOR }),
  home_contractor_delete: obj({ contractorId: str('Contractor id') }, ['contractorId']),
  home_tasks_sync: obj({ horizonDays: int('Look this many days ahead (default 14)', 1, 120) }),
};
