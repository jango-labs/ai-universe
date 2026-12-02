-- M2: Context Store, Memory Service, preference log, per-event privacy.
CREATE TABLE context_facts (
  id             TEXT PRIMARY KEY,
  zone           TEXT NOT NULL CHECK (zone IN ('profile','household','preference','state')),
  namespace      TEXT NOT NULL,
  key            TEXT NOT NULL,
  value          TEXT NOT NULL,                 -- JSON
  sensitivity    TEXT NOT NULL DEFAULT 'general' CHECK (sensitivity IN ('general','personal','protected-health','protected-finance','protected-identity')),
  source         TEXT NOT NULL CHECK (source IN ('user','observed','inferred')),
  confidence     REAL NOT NULL DEFAULT 1.0,
  status         TEXT NOT NULL CHECK (status IN ('active','proposed','rejected','superseded')),
  valid_from     TEXT,
  valid_to       TEXT,
  owner_agent    TEXT NOT NULL DEFAULT 'hub',
  reason         TEXT,
  supersedes_id  TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  decided_at     TEXT,
  decided_by     TEXT
);
-- Exactly one active fact per key (state entries are keyed individually, e.g. one per away period).
CREATE UNIQUE INDEX idx_facts_one_active ON context_facts(zone, namespace, key) WHERE status = 'active';
CREATE INDEX idx_facts_status ON context_facts(status, created_at);

CREATE TABLE memory_items (
  id               TEXT PRIMARY KEY,
  type             TEXT NOT NULL CHECK (type IN ('profile','historical','agent')),
  content          TEXT NOT NULL,
  summary          TEXT NOT NULL,
  sensitivity      TEXT NOT NULL DEFAULT 'general' CHECK (sensitivity IN ('general','personal','protected-health','protected-finance','protected-identity')),
  owner_agent      TEXT NOT NULL,
  readable_by      TEXT NOT NULL DEFAULT '[]',   -- JSON list of agent names (owner always may read)
  retention_policy TEXT NOT NULL CHECK (retention_policy IN ('routine','decision','agent_review')),
  expires_at       TEXT,
  status           TEXT NOT NULL CHECK (status IN ('active','proposed','archived','deleted')),
  links            TEXT NOT NULL DEFAULT '[]',
  last_used_at     TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX idx_memory_status ON memory_items(status, type);

CREATE TABLE scheduling_preferences_log (
  id          TEXT PRIMARY KEY,
  fact_id     TEXT,
  namespace   TEXT NOT NULL,
  key         TEXT NOT NULL,
  old_value   TEXT,
  new_value   TEXT,
  reason      TEXT,
  source      TEXT NOT NULL,
  changed_at  TEXT NOT NULL
);

-- Owner-set privacy for one event (all occurrences). Real titles of such events are never stored.
CREATE TABLE event_overrides (
  apple_event_id TEXT PRIMARY KEY,
  sensitivity    TEXT,
  busy_only      INTEGER NOT NULL DEFAULT 0 CHECK (busy_only IN (0,1)),
  display_title  TEXT,
  set_by         TEXT NOT NULL,
  set_at         TEXT NOT NULL
);

-- Allow memory/context deletions to be snapshotted too.
CREATE TABLE deleted_snapshots_new (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('event','task','memory','context')),
  apple_id    TEXT,
  payload     TEXT NOT NULL,
  deleted_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  audit_id    TEXT
);
INSERT INTO deleted_snapshots_new SELECT id, kind, apple_id, payload, deleted_at, expires_at, audit_id FROM deleted_snapshots;
DROP TABLE deleted_snapshots;
ALTER TABLE deleted_snapshots_new RENAME TO deleted_snapshots;
