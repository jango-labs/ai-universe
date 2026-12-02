import { arr, int, num, obj, str, type Schema } from '../../core/permissions/schemas.ts';
import { LIGHTS } from '../../services/photography/sun.ts';

const LIGHT = { type: 'string', enum: [...LIGHTS], description: 'The kind of light: golden hour or blue hour (morning, evening or either), night (dark sky), daylight, or any usable light' } as Schema;
const WHERE = {
  place: str('Name of the place, e.g. "Great Falls overlook". Optional.'),
  lat: num('Latitude of the place in degrees. Give it together with lon, only when the shoot is not near home.', -90, 90),
  lon: num('Longitude of the place in degrees (west is negative).', -180, 180),
};
const SHOOT_PROPS: Record<string, Schema> = {
  name: str('Short name, e.g. "Sunset at the reservoir"'),
  subject: str('What you want to photograph'),
  ...WHERE,
  light: LIGHT,
  durationMinutes: int('How long the shoot takes, in minutes (default 90)', 15, 720),
  travelMinutes: int('Getting there, in minutes. Defaults to your preference.', 0, 480),
  status: { type: 'string', enum: ['idea', 'planned', 'done', 'skipped'], description: 'Use the schedule action to put it on the calendar.' },
  earliestDate: str('Only look for times from this date, YYYY-MM-DD'),
  latestDate: str('Only look for times up to this date, YYYY-MM-DD'),
  gear: arr(str('Item'), 'Gear to bring'),
  notes: str('Short note'),
};

/** Argument descriptions for the Photography tools. */
export const PHOTOGRAPHY_SCHEMAS: Record<string, Schema> = {
  photography_shoots_list: obj({ includeFinished: { type: 'boolean', description: 'Also show done and skipped shoots' } }),
  photography_light: obj({ from: str('First date, YYYY-MM-DD (default today)'), days: int('How many days (default 3, at most 14)', 1, 14), shootId: str('Use this shoot\'s place'), ...WHERE }),
  photography_weather: obj({ date: str('The day, YYYY-MM-DD. May be left out for a shoot that is already on the calendar: then its own day and time are used.'), shootId: str('Use this shoot\'s place and light'), ...WHERE, start: str('Optional start of the stretch to judge, local time like "2026-10-18T17:30"'), end: str('Optional end of the stretch, e.g. "2026-10-18T19:00"'), timezone: str('IANA time zone. Defaults to your home time zone.') }),
  photography_find_windows: obj({
    date: str('Look at this one day only, YYYY-MM-DD. Use when the owner names a day.'),
    shootId: str('Shoot to plan. Or give light and durationMinutes instead.'), light: LIGHT, durationMinutes: int('Length of the shoot in minutes', 15, 720), travelMinutes: int('Getting there, in minutes', 0, 480),
    ...WHERE, from: str('First date, YYYY-MM-DD (default today)'), to: str('Last date, YYYY-MM-DD (default 10 days on, at most 21)'), count: int('How many options (default 5, at most 10)', 1, 10),
  }),
  photography_shoot_create: obj(SHOOT_PROPS, ['name']),
  photography_shoot_update: obj({ shootId: str('Shoot id'), ...SHOOT_PROPS }, ['shootId']),
  photography_shoot_delete: obj({ shootId: str('Shoot id') }, ['shootId']),
  photography_shoot_schedule: obj({ shootId: str('Shoot id'), start: str('Local time like "2026-10-17T17:40", or an exact instant with Z. Use an option\'s sessionStart.'), end: str('Local time like "2026-10-17T19:10". Use the same option\'s sessionEnd.'), timezone: str('IANA time zone. Defaults to your home time zone.') }, ['shootId', 'start', 'end']),
  photography_shoot_unschedule: obj({ shootId: str('Shoot id'), outcome: { type: 'string', enum: ['planned', 'done', 'skipped'], description: 'What the shoot becomes (default planned)' } }, ['shootId']),
};
