/**
 * What the Context Store is allowed to hold, what each key must look like, its default,
 * its sensitivity, and which agents may read or propose changes to which parts.
 */
export type Zone = 'profile' | 'household' | 'preference' | 'state';
export type Sensitivity = 'general' | 'personal' | 'protected-health' | 'protected-finance' | 'protected-identity';
export const SENSITIVITIES: readonly Sensitivity[] = ['general', 'personal', 'protected-health', 'protected-finance', 'protected-identity'];
const RANK: Record<Sensitivity, number> = { general: 0, personal: 1, 'protected-health': 2, 'protected-finance': 2, 'protected-identity': 2 };
export const stricter = (a: Sensitivity, b: Sensitivity): Sensitivity => (RANK[a] >= RANK[b] ? a : b);

export const ZONE_OF_NAMESPACE: Record<string, Zone> = {
  profile: 'profile',
  household: 'household',
  scheduling: 'preference',
  notifications: 'preference',
  calendars: 'preference',
  email: 'preference',
  privacy: 'preference',
  shared: 'preference',
  travel: 'preference',
  health: 'preference',
  photography: 'preference',
  knowledge: 'preference',
  meals: 'preference',
  home: 'preference',
  admin: 'preference',
  purchases: 'preference',
  finance: 'preference',
  ai: 'preference',
  state: 'state',
};

type V = (v: unknown) => string | null;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

export const vTime: V = (v) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? null : 'must be a time like 06:45 (24-hour)');
const vTimeOrNull: V = (v) => (v === null ? null : vTime(v));
const vDay: V = (v) => (typeof v === 'string' && DAYS.includes(v.toLowerCase()) ? null : 'must be a day name like sunday');
const vInt = (min: number, max: number): V => (v) => (Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? null : `must be a whole number from ${min} to ${max}`);
const vBool: V = (v) => (typeof v === 'boolean' ? null : 'must be true or false');
const vStr = (max: number): V => (v) => (typeof v === 'string' && v.trim().length > 0 && v.length <= max ? null : `must be text up to ${max} characters`);
const vList = (item: V, max = 50): V => (v) => {
  if (!Array.isArray(v) || v.length > max) return `must be a list of at most ${max} items`;
  for (const [i, x] of v.entries()) {
    const e = item(x);
    if (e) return `item ${i + 1}: ${e}`;
  }
  return null;
};
const vRange: V = (v) => {
  if (!isObj(v)) return 'must be {start, end}';
  return vTime(v.start) ?? vTime(v.end) ?? ((v.start as string) < (v.end as string) ? null : 'start must be before end');
};
const vObj = (fields: Record<string, V>, optional = true): V => (v) => {
  if (!isObj(v)) return 'must be an object';
  for (const k of Object.keys(v)) if (!(k in fields)) return `unknown field "${k}"`;
  for (const [k, f] of Object.entries(fields)) {
    if (!(k in v)) { if (optional) continue; return `missing "${k}"`; }
    const e = f(v[k]);
    if (e) return `${k}: ${e}`;
  }
  return null;
};
const vTz: V = (v) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: String(v) });
    return typeof v === 'string' ? null : 'must be text';
  } catch {
    return 'must be an IANA timezone like America/New_York';
  }
};
const vEnum = (...opts: string[]): V => (v) => (typeof v === 'string' && opts.includes(v) ? null : `must be one of: ${opts.join(', ')}`);
const vRecord = (val: V): V => (v) => {
  if (!isObj(v)) return 'must be an object';
  for (const [k, x] of Object.entries(v)) { const e = val(x); if (e) return `${k}: ${e}`; }
  return null;
};
const vFreeObjList = (max: number): V => vList((x) => (isObj(x) && JSON.stringify(x).length < 1000 ? null : 'must be a small object'), max);

export interface KeySpec {
  validate: V;
  sensitivity: Sensitivity;
  /** Value used until the owner sets one. */
  default?: unknown;
}

const wakeSleep = vObj({ weekday: vTime, weekend: vTime });

export const KEY_SPECS: Record<string, KeySpec> = {
  // profile
  'profile.name': { validate: vStr(80), sensitivity: 'general' },
  'profile.home_timezone': { validate: vTz, sensitivity: 'general' },
  'profile.home_city': { validate: vStr(80), sensitivity: 'personal' },
  'profile.languages': { validate: vList(vStr(40), 10), sensitivity: 'general' },
  'profile.time_format': { validate: vEnum('12h', '24h'), sensitivity: 'general', default: '12h' },
  'profile.birthdate': { validate: (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? null : 'must be YYYY-MM-DD'), sensitivity: 'personal' },
  // household
  'household.members': { validate: vList(vObj({ name: vStr(60), relationship: vStr(40), calendarInMine: vBool }, true), 20), sensitivity: 'personal' },
  // scheduling
  'scheduling.wake_time': { validate: wakeSleep, sensitivity: 'general' },
  'scheduling.sleep_time': { validate: wakeSleep, sensitivity: 'general' },
  'scheduling.planning_hours': { validate: vObj({ weekday: vList(vRange, 4), weekend: vList(vRange, 4) }), sensitivity: 'general' },
  'scheduling.protected_windows': { validate: vList(vObj({ name: vStr(60), days: vList(vDay, 7), start: vTime, end: vTime, importance: vInt(1, 3) }), 30), sensitivity: 'general' },
  'scheduling.buffer_minutes': { validate: vInt(0, 120), sensitivity: 'general', default: 10 },
  'scheduling.buffer_after': { validate: vRecord(vInt(0, 120)), sensitivity: 'general' },
  'scheduling.focus_block_length': { validate: vInt(10, 240), sensitivity: 'general', default: 50 },
  'scheduling.energy_windows': { validate: vObj({ demanding: vEnum('morning', 'afternoon', 'evening'), light: vEnum('morning', 'afternoon', 'evening') }), sensitivity: 'general' },
  'scheduling.no_plan_days': { validate: vList(vObj({ day: vDay, from: vTime, to: vTime }), 14), sensitivity: 'general' },
  'scheduling.learning_enabled': { validate: vBool, sensitivity: 'general', default: true },
  'scheduling.notes': { validate: vList(vStr(200), 20), sensitivity: 'general' },
  'scheduling.recurring_commitments_draft': { validate: vFreeObjList(30), sensitivity: 'general' },
  'scheduling.routines_draft': { validate: vFreeObjList(30), sensitivity: 'general' },
  // notifications
  'notifications.quiet_hours': { validate: vObj({ start: vTime, end: vTime }, false), sensitivity: 'general', default: { start: '22:00', end: '06:30' } },
  'notifications.critical_overrides_quiet': { validate: vBool, sensitivity: 'general', default: true },
  'notifications.briefing_times': {
    validate: vObj({ morning: vTimeOrNull, evening: vTimeOrNull, weekly: (v) => (v === null ? null : vObj({ day: vDay, time: vTime }, false)(v)) }),
    sensitivity: 'general',
    default: { morning: '06:45', evening: null, weekly: { day: 'sunday', time: '17:00' } },
  },
  'notifications.max_important_per_day': { validate: vInt(0, 20), sensitivity: 'general', default: 3 },
  'notifications.max_critical_per_week': { validate: vInt(0, 10), sensitivity: 'general', default: 2 },
  'notifications.brief_push': { validate: vBool, sensitivity: 'general', default: true },
  'notifications.muted_topics': { validate: vList(vStr(80), 30), sensitivity: 'general' },
  'notifications.channels_by_level': { validate: vRecord(vList(vEnum('push', 'mac', 'brief'), 3)), sensitivity: 'general' },
  // calendars (owner's own classification; used by setup guidance)
  'calendars.roles': { validate: vList(vObj({ name: vStr(80), role: vEnum('personal', 'family_readonly', 'holidays', 'work_exclude') }, false), 40), sensitivity: 'general' },
  'calendars.busy_only': { validate: vList(vStr(80), 40), sensitivity: 'general' },
  'calendars.reminder_lists': { validate: vObj({ mode: vEnum('hub', 'map'), lists: vList(vStr(80), 20) }), sensitivity: 'general' },
  // email (read by the Email Service, not by agents)
  'email.accounts': { validate: vList(vObj({ label: vEnum('gmail', 'yahoo'), address: vStr(120), folders: vList(vStr(80), 20), skip_folders: vList(vStr(80), 20) }, true), 4), sensitivity: 'personal' },
  'email.skip_senders': { validate: vList(vStr(120), 100), sensitivity: 'personal' },
  'email.trusted_senders': { validate: vList(vStr(120), 100), sensitivity: 'personal' },
  // privacy rules used when indexing events
  'privacy.health_display_title': { validate: vStr(40), sensitivity: 'general', default: 'Appointment' },
  'privacy.health_title_keywords': {
    validate: vList(vStr(40), 60),
    sensitivity: 'general',
    default: ['dr', 'doctor', 'dentist', 'dental', 'clinic', 'hospital', 'therapy', 'therapist', 'medical', 'physio', 'pharmacy', 'orthodontist', 'optometrist', 'surgery'],
  },
};

const vIsoDate: V = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? null : 'must be a date like 2026-02-08');
// travel (Agent 2). Passport details: only the country and expiry date are ever stored, never the number.
Object.assign(KEY_SPECS, {
  'travel.home_airport': { validate: vStr(60), sensitivity: 'personal' },
  'travel.airport_buffer_domestic_min': { validate: vInt(30, 360), sensitivity: 'general', default: 120 },
  'travel.airport_buffer_international_min': { validate: vInt(30, 480), sensitivity: 'general', default: 180 },
  'travel.min_connection_min': { validate: vInt(20, 600), sensitivity: 'general', default: 75 },
  'travel.preferences': { validate: vList(vStr(200), 20), sensitivity: 'general' },
  'travel.loyalty_programs': { validate: vList(vStr(80), 20), sensitivity: 'personal' },
  'travel.passport_country': { validate: vStr(60), sensitivity: 'protected-identity' },
  'travel.passport_expiry': { validate: vIsoDate, sensitivity: 'protected-identity' },
} satisfies Record<string, KeySpec>);

// photography (Agent 5). Where home is (for working out the light), whether to ask a forecast service, and how long it takes to get to a spot.
const vNumIn = (min: number, max: number): V => (v) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? null : `must be a number from ${min} to ${max}`);
Object.assign(KEY_SPECS, {
  'photography.home_location': { validate: vObj({ name: vStr(80), lat: vNumIn(-90, 90), lon: vNumIn(-180, 180) }, false), sensitivity: 'personal' },
  'photography.weather_enabled': { validate: vBool, sensitivity: 'general', default: false },
  'photography.travel_buffer_min': { validate: vInt(0, 240), sensitivity: 'general', default: 30 },
} satisfies Record<string, KeySpec>);

// knowledge (Agent 4). A switch only: whether a CLOUD assistant may read the Second Brain. Notes themselves are never copied into the Hub.
Object.assign(KEY_SPECS, {
  'knowledge.assistant_access': { validate: vBool, sensitivity: 'general', default: false },
} satisfies Record<string, KeySpec>);

// meals (Agent 6). What the owner has said about food. Diet and foods to avoid are their own words and are never verified.
Object.assign(KEY_SPECS, {
  'meals.diet': { validate: vList(vStr(60), 12), sensitivity: 'personal' },
  'meals.avoid': { validate: vList(vStr(60), 30), sensitivity: 'personal' },
  'meals.dinner_time': { validate: vTime, sensitivity: 'general', default: '18:30' },
  'meals.weeknight_cook_minutes': { validate: vInt(10, 180), sensitivity: 'general', default: 40 },
  'meals.weekend_cook_minutes': { validate: vInt(10, 300), sensitivity: 'general', default: 75 },
} satisfies Record<string, KeySpec>);

// home (Agent 3). How early to start reminding you about a home job when the job does not say.
Object.assign(KEY_SPECS, {
  'home.default_lead_days': { validate: vInt(0, 120), sensitivity: 'general', default: 7 },
} satisfies Record<string, KeySpec>);

// admin (Agent 8). Whether the hourly check should propose reminders for renewals on its own (it only ever proposes; you still approve).
Object.assign(KEY_SPECS, {
  'admin.propose_reminders': { validate: vBool, sensitivity: 'general', default: true },
} satisfies Record<string, KeySpec>);

// purchases (Agent 9). Brands you have said you like or avoid.
Object.assign(KEY_SPECS, {
  'purchases.preferred_brands': { validate: vList(vStr(60), 30), sensitivity: 'personal' },
  'purchases.avoid_brands': { validate: vList(vStr(60), 30), sensitivity: 'personal' },
} satisfies Record<string, KeySpec>);

// finance (Agent 10). Switches and a lead time only: money itself lives in its own compartment, never here.
Object.assign(KEY_SPECS, {
  'finance.assistant_access': { validate: vBool, sensitivity: 'personal', default: false },
  'finance.bill_lead_days': { validate: vInt(0, 60), sensitivity: 'general', default: 5 },
} satisfies Record<string, KeySpec>);

// ai: which thinking engine answers questions. Not readable by any agent.
Object.assign(KEY_SPECS, {
  'ai.engine': { validate: vEnum('auto', 'local', 'cloud'), sensitivity: 'general', default: 'auto' },
  'ai.local_model': { validate: vStr(80), sensitivity: 'general' },
} satisfies Record<string, KeySpec>);

// health (Agent 7). Preferences only: readings and results are never stored here.
Object.assign(KEY_SPECS, {
  'health.units': { validate: vEnum('metric', 'us'), sensitivity: 'personal', default: 'us' },
  'health.sleep_goal_hours': { validate: vInt(4, 12), sensitivity: 'personal' },
  'health.step_goal': { validate: vInt(1000, 50000), sensitivity: 'personal' },
  'health.workouts_per_week_goal': { validate: vInt(1, 14), sensitivity: 'personal' },
  'health.assistant_access': { validate: vBool, sensitivity: 'personal', default: false },
  'health.notify_changes': { validate: vBool, sensitivity: 'personal', default: false },
  'health.stale_after_days': { validate: vInt(2, 30), sensitivity: 'general', default: 3 },
  'health.procedure_remind_months': { validate: vInt(0, 24), sensitivity: 'general', default: 6 },
} satisfies Record<string, KeySpec>);


/** Away periods are state entries keyed away:<id>. */
const AWAY_SPEC: KeySpec = {
  validate: (v) => vObj({ from: vIsoDate, to: vIsoDate, label: vStr(80), timezone: vTz }, true)(v) ?? (isObj(v) && typeof v.from === 'string' && typeof v.to === 'string' && v.from <= v.to ? (v.from && v.to ? null : 'needs from and to') : 'from must not be after to'),
  sensitivity: 'general',
};

export function specFor(namespace: string, key: string): KeySpec | null {
  if (namespace === 'state' && /^away:[A-Za-z0-9-]{1,40}$/.test(key)) return AWAY_SPEC;
  return KEY_SPECS[`${namespace}.${key}`] ?? null;
}

// ---------- who may see / propose what ----------

export interface AgentPolicy {
  /** Highest sensitivities readable at all. Protected tags are never in this list for Agent 1. */
  sensitivities: Sensitivity[];
  readNamespaces: string[];
  /** 'personal' facts are visible only if listed here (minimum fields). */
  personalAllow: string[];
  proposeNamespaces: string[];
}

export const AGENT_POLICIES: Record<string, AgentPolicy> = {
  schedule: {
    sensitivities: ['general', 'personal'],
    readNamespaces: ['profile', 'household', 'scheduling', 'notifications', 'calendars', 'shared', 'state'],
    personalAllow: ['profile.home_city', 'household.members'],
    proposeNamespaces: ['scheduling', 'notifications'],
  },
  travel: {
    sensitivities: ['general', 'personal', 'protected-identity'],
    readNamespaces: ['profile', 'household', 'travel', 'shared', 'state'],
    personalAllow: ['profile.home_city', 'household.members', 'travel.home_airport', 'travel.loyalty_programs'],
    proposeNamespaces: ['travel'],
  },
  meals: {
    sensitivities: ['general', 'personal'],
    readNamespaces: ['profile', 'household', 'meals', 'shared', 'state'],
    personalAllow: ['household.members', 'meals.diet', 'meals.avoid'],
    proposeNamespaces: ['meals'],
  },
  home: {
    sensitivities: ['general', 'personal'],
    readNamespaces: ['profile', 'household', 'home', 'shared', 'state'],
    personalAllow: ['household.members'],
    proposeNamespaces: ['home'],
  },
  admin: {
    sensitivities: ['general', 'personal'],
    readNamespaces: ['profile', 'household', 'admin', 'shared', 'state'],
    personalAllow: ['household.members'],
    proposeNamespaces: ['admin'],
  },
  purchases: {
    sensitivities: ['general', 'personal'],
    readNamespaces: ['profile', 'purchases', 'shared'],
    personalAllow: ['purchases.preferred_brands', 'purchases.avoid_brands'],
    proposeNamespaces: ['purchases'],
  },
  finance: {
    sensitivities: ['general', 'personal', 'protected-finance'],
    readNamespaces: ['profile', 'finance', 'shared'],
    personalAllow: ['finance.assistant_access'],
    proposeNamespaces: ['finance'],
  },
  knowledge: {
    sensitivities: ['general'],
    readNamespaces: ['profile', 'knowledge', 'shared'],
    personalAllow: [],
    proposeNamespaces: ['knowledge'],
  },
  photography: {
    sensitivities: ['general', 'personal'],
    readNamespaces: ['profile', 'photography', 'shared', 'state'],
    personalAllow: [], // the home location is used only inside the tools; the assistant never reads the coordinates
    proposeNamespaces: ['photography'],
  },
  health: {
    sensitivities: ['general', 'personal', 'protected-health'],
    readNamespaces: ['profile', 'health', 'shared'],
    personalAllow: ['health.units', 'health.sleep_goal_hours', 'health.step_goal', 'health.workouts_per_week_goal', 'health.notify_changes', 'health.assistant_access'],
    proposeNamespaces: ['health'],
  },
};

export function mayRead(agent: string, namespace: string, key: string, sensitivity: Sensitivity): boolean {
  const p = AGENT_POLICIES[agent];
  if (!p) return false;
  if (!p.sensitivities.includes(sensitivity)) return false;
  if (!p.readNamespaces.includes(namespace)) return false;
  if (sensitivity === 'personal' && !p.personalAllow.includes(`${namespace}.${key}`)) return false;
  return true;
}

export const MAYBE_STATED = ['user', 'observed', 'inferred'] as const;
