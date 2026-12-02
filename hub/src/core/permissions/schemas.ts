/** JSON Schemas describing each tool's arguments, for the model and for the MCP connection. */
export type Schema = Record<string, unknown>;

export const str = (description: string, extra: Schema = {}): Schema => ({ type: 'string', description, ...extra });
export const int = (description: string, min?: number, max?: number): Schema => ({ type: 'integer', description, ...(min !== undefined ? { minimum: min } : {}), ...(max !== undefined ? { maximum: max } : {}) });
export const num = (description: string, min?: number, max?: number): Schema => ({ type: 'number', description, ...(min !== undefined ? { minimum: min } : {}), ...(max !== undefined ? { maximum: max } : {}) });
export const bool = (description: string): Schema => ({ type: 'boolean', description });
export const obj = (properties: Record<string, Schema>, required: string[] = []): Schema => ({ type: 'object', properties, required, additionalProperties: false });
export const arr = (items: Schema, description = ''): Schema => ({ type: 'array', items, ...(description ? { description } : {}) });
export const any = (description: string): Schema => ({ description });

export const WHEN = 'Local time like "2026-10-09T19:00" (read in `timezone`, default your home timezone), or an exact instant with Z / +hh:mm.';
export const TZ = str('IANA timezone such as America/New_York. Defaults to your home timezone.');
export const KEY = str('Optional. Reusing the same key makes a retry create nothing twice.');
export const none = obj({});

export const TOOL_SCHEMAS: Record<string, Schema> = {
  hub_status: none,
  permissions_list: none,
  permissions_grant: obj({
    description: str('Plain-English description of what is allowed'), agent: str('Agent name, e.g. schedule'), tool: str('Tool name'),
    scope: arr(obj({ field: str('Fact to check'), op: { type: 'string', enum: ['eq', 'in', 'absent'] }, value: any('Value to compare') }, ['field', 'op']), 'At least one condition'),
    maxPerDay: int('Optional cap per 24 hours', 1), expiresAt: str('Optional ISO expiry time'),
  }, ['description', 'agent', 'tool', 'scope']),
  permissions_revoke: obj({ grantId: str('Standing permission id') }, ['grantId']),

  context_get: obj({ namespace: str('e.g. scheduling, notifications, profile'), key: str('Key within the namespace') }),
  context_search: obj({ query: str('Word or phrase') }, ['query']),
  context_propose_update: obj({
    namespace: str('scheduling or notifications'), key: str('Key, e.g. buffer_minutes'), value: any('The proposed value'),
    reason: str('Why you are proposing it'), source: { type: 'string', enum: ['user', 'observed', 'inferred'], description: 'How you learned it' },
    confidence: { type: 'number', minimum: 0, maximum: 1 }, statedAsLasting: bool('The user said this is lasting'), triviallyRederivable: bool('Easily worked out again, so not worth storing'),
  }, ['namespace', 'key', 'value']),
  context_apply_update: obj({ proposalId: str('Id of the proposal') }, ['proposalId']),
  context_reject_update: obj({ proposalId: str('Id of the proposal') }, ['proposalId']),
  memory_list: obj({ status: { type: 'string', enum: ['active', 'proposed'] } }),
  memory_search: obj({ query: str('Word or phrase') }, ['query']),
  memory_correct: obj({ id: str('Id of the fact or memory'), value: any('The new value') }, ['id', 'value']),
  memory_delete: obj({ id: str('Id of the fact or memory') }, ['id']),
  data_export: obj({ folder: str('Absolute folder path outside the Hub data folder') }, ['folder']),

  calendar_list_calendars: none,
  calendar_get_events: obj({ from: str(WHEN), to: str(WHEN), timezone: TZ }, ['from', 'to']),
  calendar_free_busy: obj({ from: str(WHEN), to: str(WHEN), timezone: TZ }, ['from', 'to']),
  calendar_create_event: obj({
    title: str('Event title', { maxLength: 200 }), start: str(WHEN), end: str(WHEN), timezone: TZ, allDay: bool('All-day event'), location: str('Place'), idempotencyKey: KEY,
  }, ['title', 'start', 'end']),
  calendar_create_event_with_attendees_listed: obj({
    title: str('Event title', { maxLength: 200 }), start: str(WHEN), end: str(WHEN), timezone: TZ, location: str('Place'),
    attendeesText: arr(str('Name'), 'Who is attending, as text only; nobody is invited'), idempotencyKey: KEY,
  }, ['title', 'start', 'end', 'attendeesText']),
  calendar_update_event: obj({
    eventId: str('eventId from calendar_get_events'), title: str('New title'), start: str(WHEN), end: str(WHEN), timezone: TZ, location: str('New place'),
    span: { type: 'string', enum: ['this'], description: 'Required for repeating events: change only this occurrence' },
  }, ['eventId']),
  calendar_update_series: obj({
    eventId: str('eventId of an occurrence'), title: str('New title'), start: str(WHEN), end: str(WHEN), timezone: TZ, location: str('New place'),
    span: { type: 'string', enum: ['future'], description: 'Must be "future": this and all future events' },
  }, ['eventId', 'span']),
  calendar_delete_event: obj({ eventId: str('eventId'), span: { type: 'string', enum: ['this', 'future'], description: 'Required for repeating events' } }, ['eventId']),
  calendar_set_event_privacy: obj({
    eventId: str('eventId'), hide: { type: 'string', enum: ['busy_only', 'protected-health', 'protected-finance', 'protected-identity'] }, displayTitle: str('Generic title to show', { maxLength: 40 }),
  }, ['eventId', 'hide']),
  calendar_find_slots: obj({
    from: str(WHEN), to: str(WHEN), durationMinutes: int('Length needed', 5, 600), count: int('How many options', 1, 8), timezone: TZ,
    energy: { type: 'string', enum: ['demanding', 'light'] }, bufferMinutes: int('Override the usual buffer', 0, 120),
  }, ['durationMinutes']),

  tasks_list: obj({ status: { type: 'string', enum: ['open', 'scheduled', 'waiting', 'done', 'dropped'] }, dueBefore: str(WHEN), includeDone: bool('Include done/dropped'), timezone: TZ }),
  tasks_get: obj({ taskId: str('taskId') }, ['taskId']),
  tasks_create: obj({
    title: str('Task title', { maxLength: 200 }), due: str(WHEN), dueAllDay: bool('Due date only, no time'), timezone: TZ,
    deadlineType: { type: 'string', enum: ['none', 'soft', 'hard'], description: 'hard = a real consequence if missed' }, priority: int('1 (highest) to 4', 1, 4),
    effortMinutes: int('Estimated effort', 1, 1440), energy: { type: 'string', enum: ['low', 'med', 'high'] }, area: str('home, errands, admin...'),
    context: { type: 'string', enum: ['home', 'errand', 'phone', 'online', 'anywhere'] }, list: { type: 'string', enum: ['inbox', 'scheduled'] }, idempotencyKey: KEY,
  }, ['title']),
  tasks_update: obj({
    taskId: str('taskId'), title: str('New title'), due: { type: ['string', 'null'], description: `${WHEN} null removes the due date.` }, dueAllDay: bool('Date only'), timezone: TZ,
    deadlineType: { type: 'string', enum: ['none', 'soft', 'hard'] }, priority: int('1-4', 1, 4), effortMinutes: int('Minutes', 1, 1440), energy: { type: 'string', enum: ['low', 'med', 'high'] },
    area: str('Area'), context: { type: 'string', enum: ['home', 'errand', 'phone', 'online', 'anywhere'] }, status: { type: 'string', enum: ['open', 'scheduled', 'waiting'] },
  }, ['taskId']),
  tasks_complete: obj({ taskId: str('taskId') }, ['taskId']),
  tasks_delete: obj({ taskId: str('taskId') }, ['taskId']),

  timeblock_propose: obj({
    taskId: str('One task'), taskIds: arr(str('taskId'), 'Several tasks: checked against the time available'), durationMinutes: int('Length (default: the task\'s effort)', 5, 600),
    purpose: { type: 'string', enum: ['hold'], description: 'A hold with no task' }, title: str('Title for a hold'), from: str(WHEN), to: str(WHEN), count: int('Options per task', 1, 5), timezone: TZ,
  }),
  timeblock_create: obj({
    purpose: { type: 'string', enum: ['focus', 'task', 'routine', 'buffer', 'planning', 'hold'] }, taskId: str('Required when purpose is task'), title: str('Block title', { maxLength: 120 }),
    start: str(WHEN), end: str(WHEN), timezone: TZ, idempotencyKey: KEY,
  }, ['purpose', 'start', 'end']),
  timeblock_adjust: obj({ blockId: str('blockId'), start: str(WHEN), end: str(WHEN), timezone: TZ }, ['blockId']),
  conflicts_scan: obj({ days: int('How many days ahead (default 14)', 1, 31) }),
  conflicts_resolve_safe: obj({ conflictId: str('Id from conflicts_scan') }, ['conflictId']),
  routines_list: none,
  orchestrator_handoff: obj({
    type: { type: 'string', enum: ['FYI', 'REQUEST', 'PROPOSAL', 'CONFLICT'] }, subject: str('Short subject', { maxLength: 160 }), payload: any('Structured details'), to: arr(str('Agent name')),
  }, ['type', 'subject', 'payload']),
  agent_context: obj({ days: int('Days of events to include (default 7)', 1, 31) }),

  plan_daily: obj({ date: str('YYYY-MM-DD, default today') }),
  plan_weekly: obj({ days: int('Days ahead (default 10)', 3, 21) }),
  briefings_latest: obj({ type: { type: 'string', enum: ['daily', 'evening', 'weekly'] } }),
  plan_apply: obj({
    blocks: arr(obj({ taskId: str('Task to work on'), purpose: { type: 'string', enum: ['task', 'focus', 'hold'] }, title: str('Block title'), start: str(WHEN), end: str(WHEN) }, ['start', 'end']), '1-12 blocks you proposed and the owner agreed to'),
    timezone: TZ,
  }, ['blocks']),
  notify: obj({
    level: { type: 'string', enum: ['critical', 'important', 'routine', 'background'] }, eventType: str('Kind of event, e.g. conflict, deadline_risk, rollover, info'),
    title: str('Short title', { maxLength: 120 }), body: str('Details', { maxLength: 600 }), relatedRef: str('Related item id'), dedupeKey: str('Same key = same notification'),
  }, ['level', 'eventType', 'title', 'body']),
  notifications_list: obj({ limit: int('How many recent ones', 1, 50) }),
  notification_mute: obj({ eventType: str('Kind of notification to stop'), reason: str('Why') }, ['eventType']),
  notification_unmute: obj({ muteId: str('Id of the mute rule') }, ['muteId']),

  email_search: obj({ query: str('Words to look for'), from: str('Sender address or name'), sinceDays: int('Only the last N days', 1, 365), account: { type: 'string', enum: ['gmail', 'yahoo'] } }),
  email_read_transient: obj({ account: { type: 'string', enum: ['gmail', 'yahoo'] }, messageId: str('messageId from email_search') }, ['account', 'messageId']),
  email_list_attachments: obj({ account: { type: 'string', enum: ['gmail', 'yahoo'] }, messageId: str('messageId from email_search') }, ['account', 'messageId']),
  email_extract_signals: obj({ account: { type: 'string', enum: ['gmail', 'yahoo'] }, messageId: str('messageId from email_search') }, ['account', 'messageId']),
  review_queue_list: obj({ state: { type: 'string', enum: ['open', 'accepted', 'dismissed', 'handed_off', 'all'], description: 'Default open. Use all to include dismissed and accepted ones.' }, query: str('Find items by a word in the title, place or evidence, e.g. United') }),
  review_queue_decide: obj({
    id: str('Review Queue item id'), action: { type: 'string', enum: ['accept', 'edit', 'dismiss', 'hold'] },
    edits: obj({ title: str('Title', { maxLength: 120 }), date: { type: ['string', 'null'], description: 'YYYY-MM-DD' }, time: { type: ['string', 'null'], description: 'HH:MM 24h' }, endTime: { type: ['string', 'null'], description: 'HH:MM 24h' }, place: { type: ['string', 'null'] } }),
  }, ['id', 'action']),
  email_draft_reply: obj({ account: { type: 'string', enum: ['gmail', 'yahoo'] }, messageId: str('Message being replied to'), body: str('The reply text', { maxLength: 4000 }) }, ['account', 'messageId', 'body']),

  routines_list: none,
  routines_create: obj({
    name: str('Routine name', { maxLength: 80 }), description: str('Notes'), cadence: str('FREQ=DAILY or FREQ=WEEKLY;BYDAY=MO,WE,SA (INTERVAL optional)'), durationMinutes: int('How long each time', 5, 480),
    preferredWindows: arr(obj({ days: arr(str('weekday name')), start: str('HH:MM'), end: str('HH:MM') }, ['days', 'start', 'end']), 'Preferred times'),
    flexibility: { type: 'string', enum: ['fixed', 'flexible'] }, importance: int('1-3', 1, 3), goalPerWeek: int('Target times per week', 1, 14),
  }, ['name', 'cadence', 'durationMinutes']),
  routines_update: obj({
    routineId: str('Routine id'), name: str('Name'), description: str('Notes'), cadence: str('New cadence'), durationMinutes: int('Minutes', 5, 480), preferredWindows: arr(obj({ days: arr(str('day')), start: str('HH:MM'), end: str('HH:MM') }, ['days', 'start', 'end'])),
    flexibility: { type: 'string', enum: ['fixed', 'flexible'] }, importance: int('1-3', 1, 3), goalPerWeek: int('Per week', 1, 14), active: bool('Switch on/off'), pausedUntil: { type: ['string', 'null'], description: 'YYYY-MM-DD or null to resume' },
  }, ['routineId']),
  routines_delete: obj({ routineId: str('Routine id'), removeFutureEvents: bool('Also remove its upcoming booked times from the Hub calendar') }, ['routineId']),
  routines_log_outcome: obj({ routineId: str('Routine id'), outcome: { type: 'string', enum: ['done', 'skipped', 'moved', 'missed'] }, instanceId: str('A specific occurrence'), reason: str('Why (optional)', { maxLength: 200 }) }, ['routineId', 'outcome']),
  routines_plan: obj({ routineId: str('Routine id'), weekOf: str('Any date in the week, YYYY-MM-DD') }, ['routineId']),
  commitments_list: none,
  commitments_change: obj({
    action: { type: 'string', enum: ['create', 'update', 'pause', 'end'] }, id: str('Commitment id'), name: str('Name'), description: str('Notes'), cadence: str('FREQ=WEEKLY;BYDAY=TU'), durationMinutes: int('Minutes', 5, 480), pausedUntil: str('YYYY-MM-DD'),
  }, ['action']),
  away_state_set: obj({ action: { type: 'string', enum: ['set', 'clear'] }, from: str('First away day, YYYY-MM-DD'), to: str('Last away day, YYYY-MM-DD'), label: str('For example Lisbon', { maxLength: 80 }), id: str('Away period id (to clear)') }, ['action']),
  audit_summary: obj({ date: str('YYYY-MM-DD, default today') }),
  audit_query: obj({ tool: str('Tool name'), result: { type: 'string', enum: ['success', 'failed', 'partial', 'canceled', 'pending', 'denied', 'prepared'] }, sinceHours: int('Only the last N hours', 1, 8760), limit: int('How many', 1, 100) }),
  audit_explain: obj({ ref: str('Id of an event, task, time block, confirmation or audit entry') }, ['ref']),
  undo_last: none,
  health_check: none,
};
