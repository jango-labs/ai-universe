-- M5: connected accounts, email progress markers, Review Queue. Email BODIES are never stored anywhere.
CREATE TABLE accounts (
  id             TEXT PRIMARY KEY,
  type           TEXT NOT NULL CHECK (type IN ('gmail','yahoo','apple_calendar','apple_reminders')),
  label          TEXT NOT NULL,
  address        TEXT,
  scopes_granted TEXT,
  secret_ref     TEXT,                         -- name of the Keychain item, never the secret
  status         TEXT NOT NULL CHECK (status IN ('ok','needs_attention','not_set_up','disabled')),
  last_sync_at   TEXT,
  last_error     TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  UNIQUE (type, label)
);

CREATE TABLE email_cursors (
  account    TEXT NOT NULL,
  folder     TEXT NOT NULL,
  cursor     TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (account, folder)
);

-- Which messages have been looked at (ids only; no subject, sender or text).
CREATE TABLE email_seen (
  account    TEXT NOT NULL,
  message_id TEXT NOT NULL,
  seen_at    TEXT NOT NULL,
  outcome    TEXT NOT NULL CHECK (outcome IN ('processed','skipped','suspicious','error')),
  signals    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account, message_id)
);

CREATE TABLE review_queue (
  id                TEXT PRIMARY KEY,
  kind              TEXT NOT NULL CHECK (kind IN ('appointment','deadline','action_item','bill_renewal','confirmation','other')),
  subtype           TEXT,                       -- e.g. travel / reservation for confirmations
  account           TEXT NOT NULL CHECK (account IN ('gmail','yahoo')),
  message_refs      TEXT NOT NULL,              -- JSON [{account, message_id, link}] (more than one when duplicates merged)
  snippet           TEXT,                       -- <= 300 chars, redacted, purged after 14 days
  snippet_expires_at TEXT,
  extracted_fields  TEXT NOT NULL,              -- JSON {title, date, time, endTime, place, evidence}
  confidence        REAL NOT NULL,
  suggested_action  TEXT NOT NULL,
  state             TEXT NOT NULL CHECK (state IN ('new','accepted','edited','dismissed','handed_off')),
  handed_to_agent   TEXT,
  suspicious        INTEGER NOT NULL DEFAULT 0 CHECK (suspicious IN (0,1)),
  flags             TEXT NOT NULL DEFAULT '[]',
  fingerprint       TEXT NOT NULL,
  trusted_sender    INTEGER NOT NULL DEFAULT 0,
  sensitivity       TEXT NOT NULL DEFAULT 'general',
  created_item_ref  TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  decided_at        TEXT
);
CREATE INDEX idx_rq_state ON review_queue(state, created_at);
CREATE INDEX idx_rq_fp ON review_queue(fingerprint);
