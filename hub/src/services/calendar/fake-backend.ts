import crypto from 'node:crypto';
import {
  HUB_URL_PREFIX,
  type AuthStatus, type BackendCalendar, type BackendEvent, type BackendReminder, type CalendarBackend,
  type EventCreateInput, type EventUpdateInput, type ReminderCreateInput, type ReminderUpdateInput, type Span,
} from './backend.ts';

/** In-memory stand-in for Apple Calendar/Reminders. Also lets tests play "the iPhone". */
export class FakeBackend implements CalendarBackend {
  calendars: BackendCalendar[] = [];
  lists: BackendCalendar[] = [];
  events: BackendEvent[] = [];
  reminders: BackendReminder[] = [];
  unreachable = false;
  auth: AuthStatus = { events: 'fullAccess', reminders: 'fullAccess' };
  calls: string[] = [];
  /** Every set of calendar ids the Hub ever asked for events from. */
  listEventsRequests: string[][] = [];
  private n = 0;

  private id(prefix: string): string {
    return `${prefix}-${++this.n}-${crypto.randomBytes(2).toString('hex')}`;
  }
  private guard(name: string): void {
    this.calls.push(name);
    if (this.unreachable) throw new Error('Calendar is unreachable (simulated).');
  }

  addCalendar(title: string, account = 'iCloud', allowsModify = true): BackendCalendar {
    const c: BackendCalendar = { id: this.id('cal'), title, account, type: 'calDAV', allowsModify };
    this.calendars.push(c);
    return c;
  }
  addList(title: string, account = 'iCloud'): BackendCalendar {
    const c: BackendCalendar = { id: this.id('list'), title, account, type: 'calDAV', allowsModify: true };
    this.lists.push(c);
    return c;
  }
  /** Simulates something created on the phone. */
  phoneAddEvent(e: Partial<BackendEvent> & { calendarId: string; title: string; startUtc: string; endUtc: string }): BackendEvent {
    const ev: BackendEvent = {
      id: this.id('ev'), timezone: 'America/New_York', allDay: false, location: null, hasAttendees: false, attendeesCount: 0,
      isRecurring: false, recurrenceSummary: null, url: null, ...e,
    };
    this.events.push(ev);
    return ev;
  }
  phoneCompleteReminder(id: string, atUtc: string = new Date().toISOString()): void {
    const r = this.reminders.find((x) => x.id === id);
    if (!r) throw new Error('no such reminder');
    r.completed = true;
    r.completedAtUtc = atUtc;
  }
  phoneAddReminder(listId: string, title: string, dueUtc: string | null = null): BackendReminder {
    const r: BackendReminder = { id: this.id('rem'), listId, title, dueUtc, dueAllDay: false, completed: false, completedAtUtc: null, url: null };
    this.reminders.push(r);
    return r;
  }

  async authStatus(): Promise<AuthStatus> { this.guard('authStatus'); return { ...this.auth }; }
  async requestAccess(): Promise<AuthStatus> { return this.authStatus(); }
  async listEventCalendars(): Promise<BackendCalendar[]> { this.guard('listEventCalendars'); return structuredClone(this.calendars); }
  async listReminderLists(): Promise<BackendCalendar[]> { this.guard('listReminderLists'); return structuredClone(this.lists); }

  async ensureEventCalendar(name: string): Promise<BackendCalendar> {
    this.guard('ensureEventCalendar');
    return this.calendars.find((c) => c.title === name && c.account === 'iCloud') ?? this.addCalendar(name, 'iCloud');
  }
  async ensureReminderList(name: string): Promise<BackendCalendar> {
    this.guard('ensureReminderList');
    return this.lists.find((c) => c.title === name && c.account === 'iCloud') ?? this.addList(name, 'iCloud');
  }

  async listEvents(calendarIds: string[], startUtc: string, endUtc: string): Promise<BackendEvent[]> {
    this.guard('listEvents');
    this.listEventsRequests.push([...calendarIds]);
    // Mirrors EventKit: it only returns what it is asked for. Tests assert excluded IDs are never requested.
    return structuredClone(this.events.filter((e) => calendarIds.includes(e.calendarId) && e.startUtc < endUtc && e.endUtc > startUtc));
  }
  async getEvent(id: string, occurrenceStartUtc: string): Promise<BackendEvent | null> {
    this.guard('getEvent');
    const e = this.events.find((x) => x.id === id && (!x.isRecurring || x.startUtc === occurrenceStartUtc)) ?? null;
    return e ? structuredClone(e) : null;
  }
  async createEvent(input: EventCreateInput): Promise<BackendEvent> {
    this.guard('createEvent');
    const url = HUB_URL_PREFIX + input.idempotencyKey;
    const existing = this.events.find((e) => e.url === url && e.calendarId === input.calendarId);
    if (existing) return structuredClone(existing);
    const ev: BackendEvent = {
      id: this.id('ev'), calendarId: input.calendarId, title: input.title, startUtc: input.startUtc, endUtc: input.endUtc,
      timezone: input.timezone, allDay: input.allDay, location: input.location ?? null, hasAttendees: false, attendeesCount: 0,
      isRecurring: false, recurrenceSummary: null, url,
    };
    this.events.push(ev);
    return structuredClone(ev);
  }
  async updateEvent(input: EventUpdateInput): Promise<BackendEvent> {
    this.guard('updateEvent');
    const e = this.events.find((x) => x.id === input.id && (!x.isRecurring || x.startUtc === input.occurrenceStartUtc));
    if (!e) throw new Error('Event not found.');
    if (input.title !== undefined) e.title = input.title;
    if (input.startUtc !== undefined) e.startUtc = input.startUtc;
    if (input.endUtc !== undefined) e.endUtc = input.endUtc;
    if (input.location !== undefined) e.location = input.location;
    return structuredClone(e);
  }
  async deleteEvent(id: string, occurrenceStartUtc: string, _span: Span): Promise<void> {
    this.guard('deleteEvent');
    const i = this.events.findIndex((x) => x.id === id && (!x.isRecurring || x.startUtc === occurrenceStartUtc));
    if (i < 0) throw new Error('Event not found.');
    this.events.splice(i, 1);
  }

  async listReminders(listIds: string[], completedSinceUtc: string): Promise<BackendReminder[]> {
    this.guard('listReminders');
    return structuredClone(this.reminders.filter((r) => listIds.includes(r.listId) && (!r.completed || (r.completedAtUtc ?? '') >= completedSinceUtc)));
  }
  async getReminder(id: string): Promise<BackendReminder | null> {
    this.guard('getReminder');
    const r = this.reminders.find((x) => x.id === id);
    return r ? structuredClone(r) : null;
  }
  async createReminder(input: ReminderCreateInput): Promise<BackendReminder> {
    this.guard('createReminder');
    const url = HUB_URL_PREFIX + input.idempotencyKey;
    const existing = this.reminders.find((r) => r.url === url && r.listId === input.listId);
    if (existing) return structuredClone(existing);
    const r: BackendReminder = {
      id: this.id('rem'), listId: input.listId, title: input.title, dueUtc: input.dueUtc ?? null, dueAllDay: input.dueAllDay ?? false,
      completed: false, completedAtUtc: null, url,
    };
    this.reminders.push(r);
    return structuredClone(r);
  }
  async updateReminder(input: ReminderUpdateInput): Promise<BackendReminder> {
    this.guard('updateReminder');
    const r = this.reminders.find((x) => x.id === input.id);
    if (!r) throw new Error('Reminder not found.');
    if (input.title !== undefined) r.title = input.title;
    if (input.dueUtc !== undefined) r.dueUtc = input.dueUtc;
    if (input.dueAllDay !== undefined) r.dueAllDay = input.dueAllDay;
    return structuredClone(r);
  }
  async setReminderCompleted(id: string, completed: boolean): Promise<BackendReminder> {
    this.guard('setReminderCompleted');
    const r = this.reminders.find((x) => x.id === id);
    if (!r) throw new Error('Reminder not found.');
    r.completed = completed;
    r.completedAtUtc = completed ? new Date().toISOString() : null;
    return structuredClone(r);
  }
  async deleteReminder(id: string): Promise<void> {
    this.guard('deleteReminder');
    const i = this.reminders.findIndex((x) => x.id === id);
    if (i < 0) throw new Error('Reminder not found.');
    this.reminders.splice(i, 1);
  }
}
