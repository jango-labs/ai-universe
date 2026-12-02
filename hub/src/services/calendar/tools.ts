import crypto from 'node:crypto';
import { assertTimezone, formatLocal, formatRange, parseWhen } from '../../core/time.ts';
import type { ToolEnv, ToolRegistry, ToolContext } from '../../core/permissions/registry.ts';
import type { CalendarRow, CalendarService, EventRow } from './service.ts';

const MAX_WINDOW_DAYS = 62;

function svc(env: ToolEnv): CalendarService {
  const s = env.calendar as CalendarService | undefined;
  if (!s) throw new Error('Calendar service is not available.');
  return s;
}

function digest(v: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 24);
}

export function presentEvent(e: EventRow, cal: CalendarRow | undefined, tz: string): Record<string, unknown> {
  return {
    eventId: e.id,
    title: e.title_display,
    start: e.start_utc,
    end: e.end_utc,
    when: e.all_day ? formatLocal(e.start_utc, e.timezone ?? tz, { allDay: true }) : formatRange(e.start_utc, e.end_utc, e.timezone ?? tz),
    allDay: Boolean(e.all_day),
    location: e.location_text,
    calendar: cal?.name ?? null,
    createdByHub: e.created_by === 'hub',
    hasAttendees: Boolean(e.has_attendees),
    attendeesCount: e.attendees_count,
    recurring: Boolean(e.is_recurring),
    sensitivity: e.sensitivity,
  };
}

function checkWindow(from: unknown, to: unknown, tz: string): { startUtc: string; endUtc: string } {
  if (typeof from !== 'string' || typeof to !== 'string') throw new Error('"from" and "to" are required.');
  const s = parseWhen(from, tz);
  const e = parseWhen(to, tz);
  if (!(e > s)) throw new Error('"to" must be after "from".');
  if (Date.parse(e) - Date.parse(s) > MAX_WINDOW_DAYS * 86400_000) throw new Error(`Ask for at most ${MAX_WINDOW_DAYS} days at a time.`);
  return { startUtc: s, endUtc: e };
}

interface CreateArgs {
  title: string;
  start: string;
  end: string;
  timezone?: string;
  allDay?: boolean;
  location?: string | null;
  attendeesText?: string[];
  idempotencyKey?: string;
  [k: string]: unknown;
}

function validateCreate(a: CreateArgs, env: ToolEnv, allowAttendeeText: boolean): string | null {
  const known = new Set(['title', 'start', 'end', 'timezone', 'allDay', 'location', 'idempotencyKey', ...(allowAttendeeText ? ['attendeesText'] : [])]);
  for (const k of Object.keys(a)) {
    if (!known.has(k)) {
      if (k === 'attendees' || k === 'calendar' || k === 'calendarId') return `"${k}" is not accepted: events are always created on the Hub calendar and the Hub never invites anyone.`;
      return `Unknown field "${k}".`;
    }
  }
  if (typeof a.title !== 'string' || !a.title.trim() || a.title.length > 200) return 'A title (1-200 characters) is required.';
  const tz = a.timezone ?? env.config.timezone;
  try {
    assertTimezone(tz);
    const s = parseWhen(a.start, tz);
    const e = parseWhen(a.end, tz);
    if (!(e > s)) return 'The end must be after the start.';
    if (Date.parse(e) - Date.parse(s) > 14 * 86400_000) return 'Events longer than 14 days are not supported.';
  } catch (err) {
    return (err as Error).message;
  }
  if (allowAttendeeText && (!Array.isArray(a.attendeesText) || a.attendeesText.length === 0 || a.attendeesText.some((x) => typeof x !== 'string' || !x.trim()))) return 'attendeesText must list the names.';
  svc(env).hubCalendar();
  return null;
}

async function conflictFingerprint(a: CreateArgs, env: ToolEnv): Promise<string> {
  const tz = a.timezone ?? env.config.timezone;
  const s = parseWhen(a.start, tz);
  const e = parseWhen(a.end, tz);
  const fresh = await svc(env).eventsFresh(s, e);
  if (fresh.stale) throw new Error(`Calendar could not be reached (${fresh.error ?? 'unknown error'}).`);
  return digest(fresh.events.map((x) => [x.id, x.start_utc, x.end_utc, x.title_display]));
}

async function describeCreate(a: CreateArgs, env: ToolEnv, people: string[]): Promise<{ human: string; affectedParties: string[]; undoable: boolean }> {
  const tz = a.timezone ?? env.config.timezone;
  const s = parseWhen(a.start, tz);
  const e = parseWhen(a.end, tz);
  await svc(env).eventsFresh(s, e); // look at the calendar as it is now, not as it was last cached
  const over = svc(env).conflictsFor(s, e);
  const clash = over.length ? ` WARNING: overlaps ${over.map((x) => `"${x.title_display}" (${formatRange(x.start_utc, x.end_utc, tz)})`).join('; ')}.` : ' No overlaps found.';
  const who = people.length ? ` Listed as text only: ${people.join(', ')}. No one is invited or notified.` : ' No one else is affected.';
  return { human: `Add "${a.title}" on ${formatRange(s, e, tz)} to your Hub calendar.${clash}${who} Undo: delete it from the Hub calendar.`, affectedParties: [], undoable: true };
}

async function doCreate(a: CreateArgs, ctx: ToolContext, env: ToolEnv, notes: string | null) {
  const tz = a.timezone ?? env.config.timezone;
  const key = a.idempotencyKey ?? ctx.confirmationId ?? digest([a.title, a.start, a.end, tz]);
  const row = await svc(env).createEvent({
    title: a.title.trim(), startUtc: parseWhen(a.start, tz), endUtc: parseWhen(a.end, tz), timezone: tz, allDay: Boolean(a.allDay), location: a.location ?? null, notes, key,
  });
  return { result: { eventId: row.id, title: row.title_display, start: row.start_utc, end: row.end_utc, calendar: 'Hub' }, target: [row.id], undoInfo: { deleteEvent: row.id } };
}

interface UpdateArgs {
  eventId: string;
  title?: string;
  start?: string;
  end?: string;
  timezone?: string;
  location?: string | null;
  span?: 'this' | 'future';
}

function loadForWrite(a: { eventId: string }, env: ToolEnv): { row: EventRow; cal: CalendarRow } {
  const s = svc(env);
  const row = typeof a.eventId === 'string' ? s.eventById(a.eventId) : null;
  if (!row) throw new Error('That event is not known (it may be on a calendar the Hub cannot see, or it no longer exists).');
  const cal = s.calendarById(row.calendar_id);
  if (cal.access !== 'write') throw new Error(`The calendar "${cal.name}" is read-only for the Hub. Only you can allow changes to it.`);
  return { row, cal };
}

function patchOf(a: UpdateArgs, row: EventRow, env: ToolEnv): { title?: string; startUtc?: string; endUtc?: string; location?: string | null } {
  const tz = a.timezone ?? row.timezone ?? env.config.timezone;
  assertTimezone(tz);
  const p: { title?: string; startUtc?: string; endUtc?: string; location?: string | null } = {};
  if (a.title !== undefined) {
    if (typeof a.title !== 'string' || !a.title.trim() || a.title.length > 200) throw new Error('Title must be 1-200 characters.');
    p.title = a.title.trim();
  }
  if (a.start !== undefined) p.startUtc = parseWhen(a.start, tz);
  if (a.end !== undefined) p.endUtc = parseWhen(a.end, tz);
  if (a.location !== undefined) p.location = a.location;
  const s = p.startUtc ?? row.start_utc;
  // Moving only the start keeps the same length.
  if (p.startUtc && !p.endUtc) p.endUtc = new Date(Date.parse(p.startUtc) + (Date.parse(row.end_utc) - Date.parse(row.start_utc))).toISOString();
  if (!((p.endUtc ?? row.end_utc) > s)) throw new Error('The end must be after the start.');
  if (Object.keys(p).length === 0) throw new Error('Nothing to change.');
  return p;
}

function validateUpdate(a: UpdateArgs, env: ToolEnv, mode: 'event' | 'series'): string | null {
  try {
    const { row } = loadForWrite(a, env);
    patchOf(a, row, env);
    if (mode === 'event') {
      if (row.is_recurring && a.span !== 'this') return 'This event is part of a repeating series. Say whether to change only this one (span: "this") or this and all future ones (use calendar_update_series).';
      if (!row.is_recurring && a.span && a.span !== 'this') return 'This event does not repeat.';
    } else {
      if (!row.is_recurring) return 'This event does not repeat; use calendar_update_event.';
      if (a.span !== 'future') return 'A series change must say span: "future" (this and all future events).';
    }
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

async function liveFingerprint(a: { eventId: string }, env: ToolEnv): Promise<string> {
  const s = svc(env);
  const row = s.eventById(a.eventId);
  if (!row) throw new Error('Event no longer exists.');
  const live = await s.backend.getEvent(row.apple_event_id, row.start_utc);
  if (!live) throw new Error('The event no longer exists in Calendar.');
  return digest([live.title, live.startUtc, live.endUtc, live.calendarId, live.hasAttendees, live.location]);
}

function describeUpdate(a: UpdateArgs, env: ToolEnv, series: boolean): { human: string; affectedParties: string[]; undoable: boolean } {
  const { row, cal } = loadForWrite(a, env);
  const tz = a.timezone ?? row.timezone ?? env.config.timezone;
  const p = patchOf(a, row, env);
  const before = `"${row.title_display}" ${formatRange(row.start_utc, row.end_utc, tz)}`;
  const after = `"${p.title ?? row.title_display}" ${formatRange(p.startUtc ?? row.start_utc, p.endUtc ?? row.end_utc, tz)}`;
  const parties: string[] = row.has_attendees ? [`${row.attendees_count} other attendee(s)`] : [];
  const warn = row.has_attendees
    ? ' This event has other attendees. The Hub does not message them, but if you are the organizer Apple Calendar may send them an update.'
    : '';
  const scope = series ? ' This and ALL FUTURE events in the series will change.' : row.is_recurring ? ' Only this one occurrence will change.' : '';
  const where = cal.is_hub_calendar && row.created_by === 'hub' ? 'on your Hub calendar' : `on your calendar "${cal.name}" (not created by the Hub)`;
  return { human: `Change ${before} → ${after} ${where}.${scope}${warn}`, affectedParties: parties, undoable: true };
}

export function registerCalendarTools(registry: ToolRegistry): void {
  registry.register<{ eventId: string; hide: 'busy_only' | 'protected-health' | 'protected-finance' | 'protected-identity'; displayTitle?: string }>({
    name: 'calendar_set_event_privacy',
    description: 'Hide an event\'s details from the assistant (shows as busy / a generic title). Can only add privacy; only you can undo it, in the terminal.',
    permClass: 'CONFIRM',
    validate: (a, env) => {
      if (!['busy_only', 'protected-health', 'protected-finance', 'protected-identity'].includes(a.hide)) return 'hide must be busy_only, protected-health, protected-finance or protected-identity.';
      if (a.displayTitle !== undefined && (typeof a.displayTitle !== 'string' || !a.displayTitle.trim() || a.displayTitle.length > 40)) return 'displayTitle must be 1-40 characters.';
      return svc(env).eventById(a.eventId) ? null : 'That event is not known.';
    },
    describe: (a, env) => {
      const e = svc(env).eventById(a.eventId)!;
      return { human: `Hide the details of "${e.title_display}" (all occurrences) from the assistant. It will show as "${a.displayTitle ?? (a.hide === 'busy_only' ? 'Busy' : 'Appointment')}". The real title and place will not be kept by the Hub. Only you can reverse this, from the terminal.`, affectedParties: [], undoable: false };
    },
    handler: (a, _c, env) => {
      const e = svc(env).eventById(a.eventId)!;
      svc(env).setEventPrivacy(e.apple_event_id, a.hide === 'busy_only' ? { busyOnly: true, displayTitle: a.displayTitle } : { sensitivity: a.hide, displayTitle: a.displayTitle }, 'assistant (approved)', 'tighten');
      return { result: { hidden: true }, target: [e.id] };
    },
  });

  registry.register<Record<string, never>>({
    name: 'calendar_list_calendars',
    description: 'Calendars the Hub is allowed to see, with their flags.',
    permClass: 'READ',
    handler: (_a, _c, env) => {
      const rows = svc(env).visibleCalendars();
      return {
        result: rows.map((c) => ({ id: c.id, name: c.name, access: c.access, isHubCalendar: Boolean(c.is_hub_calendar), includeInPlanning: Boolean(c.include_in_planning), busyOnly: Boolean(c.busy_only) })),
        accessed: [{ source: 'calendars', count: rows.length }],
      };
    },
  });

  registry.register<{ from: string; to: string; timezone?: string }>({
    name: 'calendar_get_events',
    description: 'Events in a date range from the calendars the Hub may see.',
    permClass: 'READ',
    handler: async (a, _c, env) => {
      const tz = a.timezone ?? env.config.timezone;
      const w = checkWindow(a.from, a.to, tz);
      const s = svc(env);
      const r = await s.eventsFresh(w.startUtc, w.endUtc);
      const cals = new Map(s.visibleCalendars().map((c) => [c.id, c]));
      return {
        result: { events: r.events.map((e) => presentEvent(e, cals.get(e.calendar_id), tz)), stale: r.stale, staleSince: r.staleSince, ...(r.error ? { problem: `Calendar could not be reached; showing what was last known. ${r.error}` } : {}) },
        accessed: [{ source: 'calendar', count: r.events.length }],
      };
    },
  });

  registry.register<{ from: string; to: string; timezone?: string }>({
    name: 'calendar_free_busy',
    description: 'Busy intervals across planning calendars.',
    permClass: 'READ',
    handler: async (a, _c, env) => {
      const tz = a.timezone ?? env.config.timezone;
      const w = checkWindow(a.from, a.to, tz);
      const r = await svc(env).freeBusy(w.startUtc, w.endUtc);
      return { result: r, accessed: [{ source: 'calendar', count: r.busy.length }] };
    },
  });

  registry.register<CreateArgs>({
    name: 'calendar_create_event',
    description: 'Create an event on the Hub calendar (no attendees).',
    permClass: 'CONFIRM',
    standingEligible: true,
    validate: (a, env) => validateCreate(a, env, false),
    describe: (a, env) => describeCreate(a, env, []),
    fingerprint: (a, env) => conflictFingerprint(a, env),
    scopeFacts: (a) => ({ calendar: 'Hub', hasAttendees: false, allDay: Boolean(a.allDay) }),
    handler: (a, ctx, env) => doCreate(a, ctx, env, null),
  });

  registry.register<CreateArgs>({
    name: 'calendar_create_event_with_attendees_listed',
    description: 'Create a Hub-calendar event and note who is attending, as text only. The Hub never invites anyone.',
    permClass: 'CONFIRM',
    validate: (a, env) => validateCreate(a, env, true),
    describe: (a, env) => describeCreate(a, env, a.attendeesText ?? []),
    fingerprint: (a, env) => conflictFingerprint(a, env),
    handler: (a, ctx, env) => doCreate(a, ctx, env, `With: ${(a.attendeesText ?? []).join(', ')}`),
  });

  registry.register<UpdateArgs>({
    name: 'calendar_update_event',
    description: 'Change one event. Events the Hub made on its own calendar ask once; anything else always asks.',
    permClass: 'CONFIRM',
    validate: (a, env) => validateUpdate(a, env, 'event'),
    classify: (a, env) => {
      const { row, cal } = loadForWrite(a, env);
      const hubMade = cal.is_hub_calendar === 1 && row.created_by === 'hub' && !row.has_attendees && !row.is_recurring;
      return hubMade ? 'CONFIRM' : 'CONFIRM_ALWAYS';
    },
    describe: (a, env) => describeUpdate(a, env, false),
    fingerprint: (a, env) => liveFingerprint(a, env),
    handler: async (a, _c, env) => {
      const s = svc(env);
      const { row } = loadForWrite(a, env);
      const out = await s.updateEvent(row, patchOf(a, row, env), 'this');
      return { result: { eventId: out.id, title: out.title_display, start: out.start_utc, end: out.end_utc }, target: [out.id], undoInfo: { restoreEvent: { eventId: out.id, title: row.title_display, start: row.start_utc, end: row.end_utc } } };
    },
  });

  registry.register<UpdateArgs>({
    name: 'calendar_update_series',
    description: 'Change this and all future events of a repeating series. Always asks.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, env) => validateUpdate(a, env, 'series'),
    describe: (a, env) => describeUpdate(a, env, true),
    fingerprint: (a, env) => liveFingerprint(a, env),
    handler: async (a, _c, env) => {
      const s = svc(env);
      const { row } = loadForWrite(a, env);
      const out = await s.updateEvent(row, patchOf(a, row, env), 'future');
      return { result: { eventId: out.id, title: out.title_display }, target: [out.id], undoInfo: { restoreEvent: { eventId: out.id, title: row.title_display, start: row.start_utc, end: row.end_utc, span: 'future' } } };
    },
  });

  registry.register<{ eventId: string; span?: 'this' | 'future' }>({
    name: 'calendar_delete_event',
    description: 'Delete an event. Always asks.',
    permClass: 'CONFIRM_ALWAYS',
    validate: (a, env) => {
      try {
        const { row } = loadForWrite(a, env);
        if (row.is_recurring && !a.span) return 'This event repeats. Say whether to delete only this one (span: "this") or this and all future ones (span: "future").';
        return null;
      } catch (e) {
        return (e as Error).message;
      }
    },
    describe: (a, env) => {
      const { row, cal } = loadForWrite(a, env);
      const tz = row.timezone ?? env.config.timezone;
      const span = row.is_recurring ? (a.span === 'future' ? ' This and ALL FUTURE events in the series will be deleted.' : ' Only this one occurrence will be deleted.') : '';
      const att = row.has_attendees ? ` It has ${row.attendees_count} other attendee(s); Apple Calendar may notify them if you are the organizer.` : '';
      return { human: `DELETE "${row.title_display}" ${formatRange(row.start_utc, row.end_utc, tz)} from "${cal.name}".${span}${att} A record of it is kept for 30 days, but it cannot be fully restored (attendees/invitations are lost).`, affectedParties: row.has_attendees ? [`${row.attendees_count} other attendee(s)`] : [], undoable: false };
    },
    fingerprint: (a, env) => liveFingerprint(a, env),
    handler: async (a, _c, env) => {
      const s = svc(env);
      const { row } = loadForWrite(a, env);
      const snap = await s.deleteEvent(row, a.span ?? 'this');
      return { result: { deleted: row.title_display, snapshotId: snap }, target: [row.id], undoInfo: { deletedSnapshot: snap } };
    },
  });
}
