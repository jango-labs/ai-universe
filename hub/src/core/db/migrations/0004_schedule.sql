-- M3: Agent 1 core — time blocks, conflicts, routines (read side), projects, cross-agent messages.
CREATE TABLE projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','done','dropped')),
  target_date TEXT, notes_summary TEXT, area TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE routines (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, cadence TEXT NOT NULL, preferred_windows TEXT,
  duration_min INTEGER NOT NULL, flexibility TEXT NOT NULL DEFAULT 'flexible' CHECK (flexibility IN ('fixed','flexible')),
  importance INTEGER NOT NULL DEFAULT 2 CHECK (importance BETWEEN 1 AND 3), min_frequency_goal TEXT,
  active INTEGER NOT NULL DEFAULT 1, paused_until TEXT, owner_domain TEXT NOT NULL DEFAULT 'schedule',
  sensitivity TEXT NOT NULL DEFAULT 'general', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE routine_instances (
  id TEXT PRIMARY KEY, routine_id TEXT NOT NULL REFERENCES routines(id), planned_start TEXT NOT NULL, planned_end TEXT NOT NULL,
  event_id TEXT, outcome TEXT CHECK (outcome IN ('done','skipped','moved','missed') OR outcome IS NULL), reason TEXT, ts TEXT NOT NULL
);

CREATE TABLE time_blocks (
  id               TEXT PRIMARY KEY,
  event_id         TEXT NOT NULL,                -- events_index.id of the Hub-calendar event
  apple_event_id   TEXT NOT NULL,
  purpose          TEXT NOT NULL CHECK (purpose IN ('focus','task','routine','buffer','planning','hold')),
  linked_task_id   TEXT,
  linked_routine_id TEXT,
  created_by       TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('proposed','active','released','completed')),
  auto_adjustable  INTEGER NOT NULL DEFAULT 1 CHECK (auto_adjustable IN (0,1)),
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX idx_blocks_status ON time_blocks(status);

CREATE TABLE conflicts (
  id               TEXT PRIMARY KEY,
  dedupe_key       TEXT NOT NULL,
  type             TEXT NOT NULL CHECK (type IN ('overlap','overload','deadline_risk','away_conflict','routine_collision','protected_window')),
  items_involved   TEXT NOT NULL,                -- JSON
  severity         TEXT NOT NULL CHECK (severity IN ('low','medium','high','critical')),
  summary          TEXT NOT NULL,
  detected_at      TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('open','resolved','ignored')),
  resolution_taken TEXT,
  options_offered  TEXT,                         -- JSON
  resolved_at      TEXT
);
CREATE UNIQUE INDEX idx_conflicts_open_key ON conflicts(dedupe_key) WHERE status = 'open';

CREATE TABLE agent_messages (
  id TEXT PRIMARY KEY, from_agent TEXT NOT NULL, to_agents TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('FYI','REQUEST','PROPOSAL','CONFLICT')),
  subject TEXT NOT NULL, payload TEXT NOT NULL, privacy_tags TEXT NOT NULL DEFAULT '[]', related_state_id TEXT, expires_at TEXT, created_at TEXT NOT NULL
);
