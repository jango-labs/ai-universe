-- M6: standing commitments, learned-pattern proposals, routine bookkeeping.
CREATE TABLE recurring_commitments (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  description       TEXT,
  cadence           TEXT NOT NULL,
  preferred_windows TEXT,
  duration_min      INTEGER,
  significance      INTEGER NOT NULL DEFAULT 1 CHECK (significance IN (0,1)),
  active            INTEGER NOT NULL DEFAULT 1,
  paused_until      TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE TABLE scheduling_patterns (
  id               TEXT PRIMARY KEY,
  pattern_key      TEXT NOT NULL UNIQUE,
  description      TEXT NOT NULL,
  evidence_count   INTEGER NOT NULL,
  details          TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('proposed','approved','rejected')),
  proposal_fact_id TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

ALTER TABLE routine_instances ADD COLUMN source TEXT NOT NULL DEFAULT 'plan';
