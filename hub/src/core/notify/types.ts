export type Level = 'critical' | 'important' | 'routine' | 'background';
export const LEVEL_RANK: Record<Level, number> = { background: 0, routine: 1, important: 2, critical: 3 };
export const lower = (l: Level): Level => (l === 'critical' ? 'important' : l === 'important' ? 'routine' : 'background');
export const minLevel = (a: Level, b: Level): Level => (LEVEL_RANK[a] <= LEVEL_RANK[b] ? a : b);

export interface EventTypeRule {
  /** The highest level this kind of event may ever have. Agents cannot go above it. */
  max: Level;
  /** May break through quiet hours as Critical (if you allow it). Design §7.2 allow-list. */
  criticalAllowListed?: boolean;
  /** Never show details in any notification (health). Delivered with generic wording only. */
  sensitive?: boolean;
  /** Does not use up the Important budget (for example "your brief is ready"). */
  budgetExempt?: boolean;
}

/** Unknown event types are treated as 'routine' so a new kind of message can never interrupt you by accident. */
export const EVENT_TYPES: Record<string, EventTypeRule> = {
  imminent_overlap: { max: 'critical', criticalAllowListed: true },
  hard_deadline_today: { max: 'critical', criticalAllowListed: true },
  confirmation_expiring: { max: 'critical', criticalAllowListed: true },
  conflict: { max: 'important' },
  deadline_risk: { max: 'important' },
  away_conflict: { max: 'important' },
  weekly_planning: { max: 'important' },
  integration_problem: { max: 'important' },
  review_queue_urgent: { max: 'important' },
  brief_ready: { max: 'important', budgetExempt: true },
  trip_checkin: { max: 'important' },
  trip_departure: { max: 'important' },
  trip_problem: { max: 'important' },
  trip_prep: { max: 'routine' },
  document_expiring: { max: 'routine' },
  health_sync_stale: { max: 'routine', sensitive: true },
  health_change: { max: 'routine', sensitive: true },
  health_procedure: { max: 'routine', sensitive: true },
  health_procedure_overdue: { max: 'routine', sensitive: true },
  finance_bill_overdue: { max: 'important', sensitive: true },
  finance_bill_due: { max: 'routine', sensitive: true },
  finance_budget: { max: 'routine', sensitive: true },
  purchases_return: { max: 'important' },
  purchases_target: { max: 'routine' },
  home_overdue: { max: 'important' },
  home_due_soon: { max: 'routine' },
  home_delivery: { max: 'routine' },
  home_delivery_late: { max: 'routine' },
  home_away: { max: 'routine' },
  admin_expired: { max: 'important' },
  admin_week: { max: 'important' },
  admin_new_date: { max: 'important' },
  admin_lead: { max: 'routine' },
  rollover: { max: 'routine' },
  routine_at_risk: { max: 'routine' },
  review_queue: { max: 'routine' },
  digest: { max: 'routine' },
  info: { max: 'routine' },
  activity: { max: 'background' },
};

export function ruleFor(type: string): EventTypeRule {
  return EVENT_TYPES[type] ?? { max: 'routine' };
}

/** Kinds of event an agent may request notifications for. */
export const AGENT_EVENT_TYPES: Record<string, string[]> = {
  schedule: ['imminent_overlap', 'hard_deadline_today', 'confirmation_expiring', 'conflict', 'deadline_risk', 'away_conflict', 'weekly_planning', 'integration_problem', 'review_queue_urgent', 'rollover', 'routine_at_risk', 'review_queue', 'digest', 'info', 'activity'],
  purchases: ['purchases_return', 'purchases_target', 'info', 'activity'],
  finance: ['finance_bill_overdue', 'finance_bill_due', 'finance_budget', 'info', 'activity'],
  home: ['home_overdue', 'home_due_soon', 'home_delivery', 'home_delivery_late', 'home_away', 'info', 'activity'],
  admin: ['admin_expired', 'admin_week', 'admin_new_date', 'admin_lead', 'info', 'activity'],
  health: ['health_sync_stale', 'health_change', 'integration_problem', 'info', 'activity'],
  travel: ['trip_checkin', 'trip_departure', 'trip_problem', 'trip_prep', 'document_expiring', 'integration_problem', 'info', 'activity'],
};

export interface OutMessage {
  title: string;
  body: string;
  level: Level;
}

export interface DeliveryResult {
  ok: boolean;
  error?: string;
  /** The service will try again later when this is true (for example a rate limit or no network). */
  retryable?: boolean;
}

export interface DeliveryAdapter {
  readonly name: string;
  /** Which of your channel settings this adapter serves. */
  readonly channel: 'push' | 'mac';
  /** Whether this channel is set up (keys present, enabled). */
  configured(): boolean;
  send(m: OutMessage): Promise<DeliveryResult>;
}
