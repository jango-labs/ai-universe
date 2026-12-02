import type { ContextService } from './context/service.ts';

type Json = unknown;
const isObj = (v: Json): v is Record<string, Json> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Where each questionnaire section goes in the Context Store. */
const MAP: Record<string, Record<string, [string, string]>> = {
  profile: { name: ['profile', 'name'], home_timezone: ['profile', 'home_timezone'], home_city: ['profile', 'home_city'], languages: ['profile', 'languages'] },
  sleep: { wake_time: ['scheduling', 'wake_time'], sleep_time: ['scheduling', 'sleep_time'] },
  planning: {
    planning_hours: ['scheduling', 'planning_hours'], protected_windows: ['scheduling', 'protected_windows'], no_plan_days: ['scheduling', 'no_plan_days'],
    buffer_minutes: ['scheduling', 'buffer_minutes'], buffer_after: ['scheduling', 'buffer_after'], focus_block_length: ['scheduling', 'focus_block_length'],
    energy_windows: ['scheduling', 'energy_windows'],
  },
  notifications: {
    briefing_times: ['notifications', 'briefing_times'], quiet_hours: ['notifications', 'quiet_hours'],
    critical_overrides_quiet: ['notifications', 'critical_overrides_quiet'], max_important_per_day: ['notifications', 'max_important_per_day'],
    muted_topics: ['notifications', 'muted_topics'],
  },
  calendars: {
    roles: ['calendars', 'roles'], busy_only: ['calendars', 'busy_only'], reminder_lists: ['calendars', 'reminder_lists'],
    health_display_title: ['privacy', 'health_display_title'],
  },
  email: { accounts: ['email', 'accounts'], skip_senders: ['email', 'skip_senders'], trusted_senders: ['email', 'trusted_senders'] },
  routines: { recurring_commitments: ['scheduling', 'recurring_commitments_draft'], routines: ['scheduling', 'routines_draft'] },
  household: { members: ['household', 'members'] },
};

export function onboardingExample(): Record<string, unknown> {
  return {
    _help: 'Fill in what you want to set. Leave anything as null to skip it (the Hub then uses its defaults). Times are 24-hour like "06:45". Days are lowercase names like "sunday". Nothing here is permanent.',
    profile: { name: null, home_timezone: 'America/New_York', home_city: null, languages: null },
    sleep: { wake_time: { weekday: '06:30', weekend: null }, sleep_time: { weekday: '22:30', weekend: null } },
    planning: {
      planning_hours: { weekday: [{ start: '09:00', end: '17:00' }], weekend: null },
      protected_windows: [{ name: 'Dinner', days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'], start: '18:00', end: '19:30', importance: 2 }],
      no_plan_days: [{ day: 'sunday', from: '12:00', to: '17:00' }],
      buffer_minutes: 10,
      buffer_after: { appointment: 20 },
      focus_block_length: 50,
      energy_windows: { demanding: 'morning', light: 'afternoon' },
    },
    notifications: {
      briefing_times: { morning: '06:45', evening: null, weekly: { day: 'sunday', time: '17:00' } },
      quiet_hours: { start: '22:00', end: '06:30' },
      critical_overrides_quiet: true,
      max_important_per_day: 3,
      muted_topics: null,
    },
    calendars: {
      roles: [{ name: 'Home', role: 'personal' }, { name: 'Work', role: 'work_exclude' }],
      busy_only: null,
      reminder_lists: { mode: 'hub', lists: [] },
      health_display_title: 'Appointment',
    },
    email: { accounts: null, skip_senders: null, trusted_senders: null },
    routines: { recurring_commitments: null, routines: null },
    household: { members: null },
    notes: null,
  };
}

/** Each question becomes a single null; sections keep their shape. */
function blank(v: unknown): unknown {
  return isObj(v) ? Object.fromEntries(Object.keys(v).map((q) => [q, null])) : null;
}

/** The file you fill in: every answer is null (= skip) and a worked example sits beside it. Loading it unedited changes nothing. */
export function onboardingTemplate(): Record<string, unknown> {
  const ex = onboardingExample();
  const out: Record<string, unknown> = {
    _help: 'Replace null with your answer to set it; leave null to skip (the Hub then uses its defaults). Times are 24-hour like "06:45"; days are lowercase like "sunday". See "_example" for the shape of each answer. Nothing here is permanent.',
  };
  for (const [k, v] of Object.entries(ex)) if (!k.startsWith('_')) out[k] = blank(v);
  out._example = ex;
  return out;
}

/** Remove nulls (meaning "skip") from answers, except where null is a real value. */
function prune(v: Json, keepNull: boolean): Json {
  if (Array.isArray(v)) return v.map((x) => prune(x, false)).filter((x) => x !== undefined);
  if (isObj(v)) {
    const out: Record<string, Json> = {};
    for (const [k, x] of Object.entries(v)) {
      if (x === null && !keepNull) continue;
      const p = prune(x, k === 'briefing_times' || keepNull);
      if (p === undefined) continue;
      if (isObj(p) && Object.keys(p).length === 0 && !keepNull) continue;
      out[k] = p;
    }
    return out;
  }
  return v;
}

export interface OnboardingPlan {
  items: { namespace: string; key: string; value: unknown }[];
  skipped: string[];
}

/** Turn the answers file into validated items. Throws one message listing every problem; nothing is applied if any item is wrong. */
export function planOnboarding(ctx: ContextService, answers: unknown): OnboardingPlan {
  if (!isObj(answers)) throw new Error('The answers file must be a JSON object.');
  const items: OnboardingPlan['items'] = [];
  const skipped: string[] = [];
  const problems: string[] = [];
  const add = (namespace: string, key: string, raw: Json, label: string): void => {
    if (raw === null || raw === undefined) { skipped.push(label); return; }
    const value = prune(raw, label.endsWith('briefing_times'));
    if (value === undefined || (isObj(value) && Object.keys(value).length === 0) || (Array.isArray(value) && value.length === 0 && label !== 'calendars.reminder_lists')) { skipped.push(label); return; }
    try {
      ctx.validate(namespace, key, value);
      items.push({ namespace, key, value });
    } catch (e) {
      const m = (e as Error).message;
      problems.push(m.startsWith(`${namespace}.${key}`) ? m : `${label}: ${m}`);
    }
  };
  for (const [section, body] of Object.entries(answers)) {
    if (section.startsWith('_')) continue;
    if (section === 'notes') { add('scheduling', 'notes', body, 'notes'); continue; }
    const map = MAP[section];
    if (!map) { problems.push(`Unknown section "${section}".`); continue; }
    if (!isObj(body)) { problems.push(`${section}: must be an object.`); continue; }
    for (const [k, v] of Object.entries(body)) {
      const target = map[k];
      if (!target) { problems.push(`${section}.${k}: unknown question.`); continue; }
      add(target[0], target[1], v, `${section}.${k}`);
    }
  }
  if (problems.length) throw new Error(`The answers file has problems:\n - ${problems.join('\n - ')}`);
  return { items, skipped };
}

export function applyOnboarding(ctx: ContextService, plan: OnboardingPlan): number {
  for (const i of plan.items) ctx.setActive({ namespace: i.namespace, key: i.key, value: i.value, decidedBy: 'onboarding', reason: 'onboarding answers' });
  return plan.items.length;
}
