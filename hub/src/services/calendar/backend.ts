/**
 * The only door to Apple Calendar / Reminders. Real implementation = the Swift EventKit helper.
 * Tests use FakeBackend, so no test ever touches a real calendar.
 */

export interface BackendCalendar {
  id: string;
  title: string;
  account: string | null;
  type: string;
  allowsModify: boolean;
}

export interface BackendEvent {
  id: string;
  calendarId: string;
  title: string;
  startUtc: string;
  endUtc: string;
  timezone: string | null;
  allDay: boolean;
  location: string | null;
  hasAttendees: boolean;
  attendeesCount: number;
  isRecurring: boolean;
  recurrenceSummary: string | null;
  /** The Hub tags things it creates with hub://op/<key>. */
  url: string | null;
}

export interface BackendReminder {
  id: string;
  listId: string;
  title: string;
  dueUtc: string | null;
  dueAllDay: boolean;
  completed: boolean;
  completedAtUtc: string | null;
  url: string | null;
}

export type Span = 'this' | 'future';

export interface EventCreateInput {
  calendarId: string;
  title: string;
  startUtc: string;
  endUtc: string;
  timezone: string;
  allDay: boolean;
  location?: string | null;
  notes?: string | null;
  idempotencyKey: string;
}

export interface EventUpdateInput {
  id: string;
  occurrenceStartUtc: string;
  span: Span;
  title?: string;
  startUtc?: string;
  endUtc?: string;
  location?: string | null;
}

export interface ReminderCreateInput {
  listId: string;
  title: string;
  dueUtc?: string | null;
  dueAllDay?: boolean;
  timezone?: string;
  notes?: string | null;
  idempotencyKey: string;
}

export interface ReminderUpdateInput {
  id: string;
  title?: string;
  /** null clears the due date */
  dueUtc?: string | null;
  dueAllDay?: boolean;
  timezone?: string;
}

export interface AuthStatus {
  events: 'notDetermined' | 'restricted' | 'denied' | 'writeOnly' | 'fullAccess';
  reminders: 'notDetermined' | 'restricted' | 'denied' | 'writeOnly' | 'fullAccess';
}

export interface CalendarBackend {
  authStatus(): Promise<AuthStatus>;
  requestAccess(): Promise<AuthStatus>;
  listEventCalendars(): Promise<BackendCalendar[]>;
  listReminderLists(): Promise<BackendCalendar[]>;
  ensureEventCalendar(name: string): Promise<BackendCalendar>;
  ensureReminderList(name: string): Promise<BackendCalendar>;
  listEvents(calendarIds: string[], startUtc: string, endUtc: string): Promise<BackendEvent[]>;
  getEvent(id: string, occurrenceStartUtc: string): Promise<BackendEvent | null>;
  createEvent(input: EventCreateInput): Promise<BackendEvent>;
  updateEvent(input: EventUpdateInput): Promise<BackendEvent>;
  deleteEvent(id: string, occurrenceStartUtc: string, span: Span): Promise<void>;
  listReminders(listIds: string[], completedSinceUtc: string): Promise<BackendReminder[]>;
  getReminder(id: string): Promise<BackendReminder | null>;
  createReminder(input: ReminderCreateInput): Promise<BackendReminder>;
  updateReminder(input: ReminderUpdateInput): Promise<BackendReminder>;
  setReminderCompleted(id: string, completed: boolean): Promise<BackendReminder>;
  deleteReminder(id: string): Promise<void>;
}

export const HUB_URL_PREFIX = 'hub://op/';
