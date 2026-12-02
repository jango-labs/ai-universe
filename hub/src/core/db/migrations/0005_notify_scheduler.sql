-- M4: notifications, briefings, planning sessions, scheduler state, event bus.
ALTER TABLE tasks ADD COLUMN last_rollover_date TEXT;

CREATE TABLE notifications (
  id               TEXT PRIMARY KEY,
  agent            TEXT NOT NULL,
  event_type       TEXT NOT NULL,
  requested_level  TEXT NOT NULL CHECK (requested_level IN ('critical','important','routine','background')),
  delivered_level  TEXT NOT NULL CHECK (delivered_level IN ('critical','important','routine','background')),
  title            TEXT NOT NULL,
  body             TEXT NOT NULL,
  related_ref      TEXT,
  dedupe_key       TEXT NOT NULL,
  state_hash       TEXT NOT NULL DEFAULT '',
  state            TEXT NOT NULL CHECK (state IN ('queued','sent','acknowledged','dismissed','expired','queued_brief','included','suppressed','muted','recorded','failed')),
  demoted_reason   TEXT,
  flagged_for_brief INTEGER NOT NULL DEFAULT 0,
  duplicates       INTEGER NOT NULL DEFAULT 0,
  scheduled_for    TEXT,
  sent_at          TEXT,
  channel          TEXT,
  error            TEXT,
  ack_at           TEXT,
  created_at       TEXT NOT NULL
);
CREATE INDEX idx_notif_key ON notifications(dedupe_key, created_at);
CREATE INDEX idx_notif_state ON notifications(state, scheduled_for);

CREATE TABLE notification_rules (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('mute')),
  event_type  TEXT NOT NULL,
  reason      TEXT,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL,
  removed_at  TEXT
);

CREATE TABLE briefings (
  id            TEXT PRIMARY KEY,
  type          TEXT NOT NULL CHECK (type IN ('daily','evening','weekly')),
  for_date      TEXT NOT NULL,
  source        TEXT NOT NULL CHECK (source IN ('ai','fallback')),
  text          TEXT NOT NULL,
  plan_json     TEXT NOT NULL,
  stale         INTEGER NOT NULL DEFAULT 0,
  generated_at  TEXT NOT NULL,
  delivered_at  TEXT,
  opened_at     TEXT
);
CREATE UNIQUE INDEX idx_briefings_once ON briefings(type, for_date);

CREATE TABLE planning_sessions (
  id               TEXT PRIMARY KEY,
  type             TEXT NOT NULL CHECK (type IN ('daily','weekly')),
  range_start      TEXT NOT NULL,
  range_end        TEXT NOT NULL,
  plan_snapshot    TEXT NOT NULL,
  accepted_changes TEXT,
  notes            TEXT,
  created_at       TEXT NOT NULL
);

CREATE TABLE scheduler_state (
  job            TEXT PRIMARY KEY,
  last_run_at    TEXT,
  last_slot      TEXT,
  last_status    TEXT,
  last_error     TEXT,
  attempts       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE events_bus (
  id          TEXT PRIMARY KEY,
  event_type  TEXT NOT NULL,
  payload     TEXT NOT NULL,
  ts          TEXT NOT NULL,
  consumed_by TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX idx_bus_ts ON events_bus(ts);
