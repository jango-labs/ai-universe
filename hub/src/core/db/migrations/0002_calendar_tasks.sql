-- M1: Calendar & Reminders. Apple is the source of truth; these tables are an index + Hub-only metadata.
ALTER TABLE pending_confirmations ADD COLUMN perm_class TEXT NOT NULL DEFAULT 'CONFIRM';

CREATE TABLE calendars (
  id                   TEXT PRIMARY KEY,
  apple_calendar_id    TEXT NOT NULL UNIQUE,
  name                 TEXT NOT NULL,
  account              TEXT,
  access               TEXT NOT NULL DEFAULT 'none' CHECK (access IN ('none','read','write')),
  is_hub_calendar      INTEGER NOT NULL DEFAULT 0 CHECK (is_hub_calendar IN (0,1)),
  sensitivity_default  TEXT NOT NULL DEFAULT 'general',
  busy_only            INTEGER NOT NULL DEFAULT 0 CHECK (busy_only IN (0,1)),
  display_title        TEXT,
  include_in_planning  INTEGER NOT NULL DEFAULT 0 CHECK (include_in_planning IN (0,1)),
  first_seen_at        TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  missing_since        TEXT
);

CREATE TABLE reminder_lists (
  id             TEXT PRIMARY KEY,
  apple_list_id  TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  account        TEXT,
  included       INTEGER NOT NULL DEFAULT 0 CHECK (included IN (0,1)),
  is_hub_list    INTEGER NOT NULL DEFAULT 0 CHECK (is_hub_list IN (0,1)),
  role           TEXT CHECK (role IN ('inbox','scheduled') OR role IS NULL),
  first_seen_at  TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

-- Notes/body of events are never copied here.
CREATE TABLE events_index (
  id               TEXT PRIMARY KEY,
  calendar_id      TEXT NOT NULL REFERENCES calendars(id),
  apple_event_id   TEXT NOT NULL,
  title_display    TEXT NOT NULL,
  start_utc        TEXT NOT NULL,
  end_utc          TEXT NOT NULL,
  timezone         TEXT,
  all_day          INTEGER NOT NULL DEFAULT 0,
  location_text    TEXT,
  has_attendees    INTEGER NOT NULL DEFAULT 0,
  attendees_count  INTEGER NOT NULL DEFAULT 0,
  is_recurring     INTEGER NOT NULL DEFAULT 0,
  recurrence_summary TEXT,
  created_by       TEXT NOT NULL CHECK (created_by IN ('user','hub')),
  flexibility      TEXT NOT NULL DEFAULT 'fixed' CHECK (flexibility IN ('fixed','flexible')),
  sensitivity      TEXT NOT NULL DEFAULT 'general',
  linked_task_id   TEXT,
  last_seen_at     TEXT NOT NULL,
  deleted_flag     INTEGER NOT NULL DEFAULT 0,
  source           TEXT NOT NULL DEFAULT 'import',
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  UNIQUE (apple_event_id, start_utc)
);
CREATE INDEX idx_events_range ON events_index(start_utc, end_utc);

CREATE TABLE tasks (
  id                       TEXT PRIMARY KEY,
  reminders_item_id        TEXT UNIQUE,
  reminder_list_id         TEXT REFERENCES reminder_lists(id),
  title                    TEXT NOT NULL,
  notes_summary            TEXT,
  status                   TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','scheduled','waiting','done','dropped')),
  priority                 INTEGER CHECK (priority BETWEEN 1 AND 4),
  effort_minutes           INTEGER,
  energy                   TEXT CHECK (energy IN ('low','med','high') OR energy IS NULL),
  due_at                   TEXT,
  due_all_day              INTEGER NOT NULL DEFAULT 0,
  deadline_type            TEXT NOT NULL DEFAULT 'none' CHECK (deadline_type IN ('none','soft','hard')),
  earliest_start           TEXT,
  context                  TEXT CHECK (context IN ('home','errand','phone','online','anywhere') OR context IS NULL),
  project_id               TEXT,
  area                     TEXT,
  recurrence_id            TEXT,
  depends_on_task_id       TEXT,
  scheduled_block_event_id TEXT,
  source                   TEXT NOT NULL DEFAULT 'user',
  origin_ref               TEXT,
  owner_agent_domain       TEXT NOT NULL DEFAULT 'schedule',
  rollover_count           INTEGER NOT NULL DEFAULT 0,
  last_touched_at          TEXT,
  sensitivity              TEXT NOT NULL DEFAULT 'general',
  completed_at             TEXT,
  created_at               TEXT NOT NULL,
  updated_at               TEXT NOT NULL
);
CREATE INDEX idx_tasks_status ON tasks(status, due_at);

-- Details of things deleted through the Hub, kept 30 days (no notes/bodies).
CREATE TABLE deleted_snapshots (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('event','task')),
  apple_id    TEXT,
  payload     TEXT NOT NULL,
  deleted_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  audit_id    TEXT
);

CREATE TABLE sync_state (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
