-- M0: gateway foundation. Later milestones add their own numbered migrations.
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE devices (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE,
  token_hash   TEXT NOT NULL,
  can_approve  INTEGER NOT NULL DEFAULT 0 CHECK (can_approve IN (0,1)),
  created_at   TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at   TEXT
);

CREATE TABLE pending_confirmations (
  id                 TEXT PRIMARY KEY,
  agent              TEXT NOT NULL,
  tool               TEXT NOT NULL,
  proposed_action    TEXT NOT NULL,           -- JSON of the tool arguments
  human_description  TEXT NOT NULL,
  affected_parties   TEXT NOT NULL,           -- JSON array
  undoable           INTEGER NOT NULL CHECK (undoable IN (0,1)),
  data_fingerprint   TEXT NOT NULL,
  origin             TEXT NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','expired','invalidated','failed')),
  created_at         TEXT NOT NULL,
  expires_at         TEXT NOT NULL,
  resolved_at        TEXT,
  resolved_by        TEXT,
  resolved_via_device TEXT,
  created_at_audit_id TEXT
);
CREATE INDEX idx_confirmations_status ON pending_confirmations(status, expires_at);

CREATE TABLE permission_grants (
  id                          TEXT PRIMARY KEY,
  description                 TEXT NOT NULL,
  agent                       TEXT NOT NULL,
  tool                        TEXT NOT NULL,
  scope_conditions            TEXT NOT NULL,   -- JSON array of {field, op, value}
  max_per_day                 INTEGER,
  expires_at                  TEXT,
  created_at                  TEXT NOT NULL,
  created_by_confirmation_id  TEXT NOT NULL REFERENCES pending_confirmations(id),
  last_used_at                TEXT,
  times_used                  INTEGER NOT NULL DEFAULT 0,
  review_due_at               TEXT NOT NULL,
  revoked_at                  TEXT
);

CREATE TABLE drafts (
  id         TEXT PRIMARY KEY,
  agent      TEXT NOT NULL,
  tool       TEXT NOT NULL,
  content    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  audit_id   TEXT
);

CREATE TABLE audit_log (
  seq                    INTEGER PRIMARY KEY AUTOINCREMENT,
  audit_id               TEXT NOT NULL UNIQUE,
  ts_utc                 TEXT NOT NULL,
  tz                     TEXT NOT NULL,
  agent                  TEXT NOT NULL,
  trigger_kind           TEXT NOT NULL,
  trigger_ref            TEXT,
  tool                   TEXT NOT NULL,
  accessed               TEXT,
  proposed_action        TEXT,
  permission_level       TEXT NOT NULL,
  confirmation_required  INTEGER NOT NULL CHECK (confirmation_required IN (0,1)),
  confirmation_id        TEXT,
  standing_permission_id TEXT,
  action_performed       TEXT NOT NULL,
  target                 TEXT,
  result                 TEXT NOT NULL CHECK (result IN ('success','failed','partial','canceled','pending','denied','prepared')),
  error                  TEXT,
  undo_info              TEXT,
  actor_device           TEXT,
  prev_hash              TEXT NOT NULL,
  hash                   TEXT NOT NULL
);
CREATE INDEX idx_audit_ts ON audit_log(ts_utc);
CREATE INDEX idx_audit_grant ON audit_log(standing_permission_id, ts_utc);

-- Append-only: nothing may edit or remove audit rows.
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
