-- Health compartment (its own database file; nothing else in the Hub opens it).
CREATE TABLE imports (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,                 -- apple_export | apple_export_zip | fhir | hub_json | health_auto_export | push
  file_name    TEXT,
  fingerprint  TEXT,                          -- identity of the file (size + time + name, or content hash)
  started_at   TEXT NOT NULL,
  finished_at  TEXT,
  status       TEXT NOT NULL CHECK (status IN ('running','done','failed','partial')),
  counts       TEXT NOT NULL DEFAULT '{}',    -- JSON counts by kind
  note         TEXT                           -- plain-language outcome or problem; never contains health values
);
CREATE UNIQUE INDEX idx_imports_fp ON imports(fingerprint) WHERE fingerprint IS NOT NULL AND status = 'done';

-- One row per day and measure (heart rate, steps ...). Replaced by a later import only when it is at least as complete.
CREATE TABLE metric_daily (
  date    TEXT NOT NULL,                      -- local date the reading was taken
  metric  TEXT NOT NULL,
  unit    TEXT NOT NULL,
  n       INTEGER NOT NULL,
  sum     REAL NOT NULL,
  min     REAL NOT NULL,
  max     REAL NOT NULL,
  source  TEXT,                               -- the source chosen for cumulative measures
  PRIMARY KEY (date, metric)
);

-- Infrequent readings kept one by one (weight, blood pressure, glucose, temperature ...).
CREATE TABLE metric_points (
  metric     TEXT NOT NULL,
  ts_utc     TEXT NOT NULL,
  local_date TEXT NOT NULL,
  value      REAL NOT NULL,
  unit       TEXT NOT NULL,
  source     TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (metric, ts_utc, source)
);
CREATE INDEX idx_points_date ON metric_points(metric, local_date);

CREATE TABLE sleep_nights (
  date        TEXT PRIMARY KEY,               -- the morning the night ends, local
  bed_start   TEXT,
  wake_end    TEXT,
  in_bed_min  INTEGER NOT NULL,
  asleep_min  INTEGER NOT NULL,
  core_min    INTEGER NOT NULL DEFAULT 0,
  deep_min    INTEGER NOT NULL DEFAULT 0,
  rem_min     INTEGER NOT NULL DEFAULT 0,
  awake_min   INTEGER NOT NULL DEFAULT 0,
  nap_min     INTEGER NOT NULL DEFAULT 0,
  segments    INTEGER NOT NULL,
  staged      INTEGER NOT NULL DEFAULT 0      -- 1 when core/deep/REM stages were available
);

CREATE TABLE workouts (
  id          TEXT PRIMARY KEY,               -- hash of type, start, end and source
  activity    TEXT NOT NULL,
  start_utc   TEXT NOT NULL,
  end_utc     TEXT NOT NULL,
  local_date  TEXT NOT NULL,
  duration_min REAL NOT NULL,
  distance_m  REAL,
  energy_kcal REAL,
  avg_hr      REAL,
  max_hr      REAL,
  source      TEXT
);
CREATE INDEX idx_workouts_date ON workouts(local_date);

-- Medical records (FHIR). Names and details are encrypted; kind, date, status and numbers stay plain so lists and charts work.
CREATE TABLE records (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('immunization','lab','vital','condition','medication','allergy','procedure','report','document','observation','other')),
  date       TEXT,                            -- YYYY-MM-DD
  status     TEXT,
  name_key   TEXT,                            -- keyed hash of the normalised name, so the same test can be charted over time
  value_num  REAL,
  flag       TEXT,                            -- high | low | abnormal | normal | null (from the record's own interpretation or printed range)
  display    BLOB NOT NULL,                   -- encrypted name
  payload    BLOB NOT NULL,                   -- encrypted details (JSON)
  imported_at TEXT NOT NULL
);
CREATE INDEX idx_records_kind ON records(kind, date);
CREATE INDEX idx_records_name ON records(name_key, date);

CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
