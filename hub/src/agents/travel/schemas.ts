import { arr, bool, int, obj, str, type Schema } from '../../core/permissions/schemas.ts';

const LOCAL = 'Local date and time at that place, like 2027-02-08T19:30.';
const SEG_PROPS: Record<string, Schema> = {
  kind: { type: 'string', enum: ['flight', 'lodging', 'ground', 'activity', 'other'], description: 'Kind of part. For lodging, start is check-in and end is check-out.' },
  title: str('Short title, e.g. "BA 117 to London" or "Hotel Avenida"'),
  start: str(LOCAL),
  startTz: str('IANA time zone of the start place. Optional when an airport code is in from (or to, for lodging).'),
  end: str(`${LOCAL} In the time zone of the arrival place. Required for flights.`),
  endTz: str('IANA time zone of the arrival place. Optional when an airport code is in to.'),
  from: str('Where it starts, e.g. "JFK" or "New York (JFK)"'),
  to: str('Where it ends / the address of a stay, e.g. "LHR"'),
  carrier: str('Airline, rail company or hotel brand'),
  number: str('Flight or train number'),
  confirmation: str('Booking reference. Stays private. Do not ask the owner to type it in chat.'),
  status: { type: 'string', enum: ['planned', 'booked', 'cancelled'] },
  notes: str('Short note'),
};
const TRIP_PROPS: Record<string, Schema> = {
  name: str('Trip name, e.g. "Lisbon in May"'),
  status: { type: 'string', enum: ['idea', 'planning', 'booked', 'active', 'done', 'cancelled'], description: 'Only booked or active trips with dates mark the owner as away.' },
  startDate: str('First day, YYYY-MM-DD (local). Give both dates or neither.'),
  endDate: str('Last day, YYYY-MM-DD'),
  destination: str('Where, e.g. "Lisbon, Portugal"'),
  international: bool('True when the trip crosses a border (adds passport and entry-rule checks)'),
  travelers: arr(str('First name'), 'Who is going'),
  notes: str('Short note'),
};

/** Argument descriptions for the Travel tools (kept apart from Agent 1's so each agent's list stays exact). */
export const TRAVEL_SCHEMAS: Record<string, Schema> = {
  travel_trips_list: obj({ includeFinished: bool('Also show done and cancelled trips') }),
  travel_trip_get: obj({ tripId: str('Trip id') }, ['tripId']),
  travel_departure_plan: obj({ tripId: str('Trip id'), driveMinutes: int('Optional drive time to the airport in minutes', 0, 600) }, ['tripId']),
  documents_list: obj({ tripId: str('Only this trip'), kind: { type: 'string', enum: ['passport', 'visa', 'ticket', 'confirmation', 'insurance', 'id', 'other'] } }),
  documents_expiring: obj({ days: int('Look this many days ahead (default 180)', 1, 1500) }),
  travel_import_from_review: obj({ reviewItemId: str('Review Queue item id of a travel confirmation') }, ['reviewItemId']),
  travel_trip_create: obj(TRIP_PROPS, ['name']),
  travel_trip_update: obj({ tripId: str('Trip id'), ...TRIP_PROPS }, ['tripId']),
  travel_trip_cancel: obj({ tripId: str('Trip id') }, ['tripId']),
  travel_trip_delete: obj({ tripId: str('Trip id') }, ['tripId']),
  travel_segment_add: obj({ tripId: str('Trip id'), ...SEG_PROPS, sourceRef: str('Review Queue reference, when the draft came from an email') }, ['tripId', 'kind', 'title', 'start']),
  travel_segment_update: obj({ segmentId: str('Part id'), ...SEG_PROPS }, ['segmentId']),
  travel_segment_remove: obj({ segmentId: str('Part id') }, ['segmentId']),
  travel_calendar_sync: obj({ tripId: str('Trip id') }, ['tripId']),
  travel_checklist_add: obj({
    tripId: str('Trip id'), useTemplate: bool('Add the standard checklist for this trip'),
    items: arr(obj({ title: str('Item'), category: str('Group, e.g. documents'), dueDate: str('YYYY-MM-DD') }, ['title']), 'Your own items'),
    asTasks: bool('Also create a Reminders task for each item'),
  }, ['tripId']),
  travel_checklist_done: obj({ itemId: str('Checklist item id'), done: bool('true to tick, false to untick') }, ['itemId', 'done']),
};

/** Schema for any tool either agent can use. */
export function schemaFor(tool: string, agent1: Record<string, Schema>): Schema {
  return agent1[tool] ?? TRAVEL_SCHEMAS[tool] ?? { type: 'object' };
}
