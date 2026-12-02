-- Agent 2 (Travel): trips, their parts, the prep checklist, and the shared Documents service.
CREATE TABLE trips (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'planning' CHECK (status IN ('idea','planning','booked','active','done','cancelled')),
  start_date   TEXT,                       -- YYYY-MM-DD, local to where you are; null while it is only an idea
  end_date     TEXT,
  destination  TEXT,                       -- free text, e.g. "Lisbon, Portugal"
  international INTEGER NOT NULL DEFAULT 0 CHECK (international IN (0,1)),
  travelers    TEXT NOT NULL DEFAULT '[]', -- JSON list of first names
  notes        TEXT,
  away_key     TEXT,                       -- the away period (state key) this trip owns, if any
  banner_ref   TEXT,                       -- the all-day Hub-calendar event that spans the trip
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX idx_trips_status ON trips(status, start_date);

CREATE TABLE trip_segments (
  id            TEXT PRIMARY KEY,
  trip_id       TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('flight','lodging','ground','activity','other')),
  title         TEXT NOT NULL,
  start_local   TEXT NOT NULL,             -- YYYY-MM-DDTHH:MM in start_tz
  start_tz      TEXT NOT NULL,
  end_local     TEXT,
  end_tz        TEXT,
  start_utc     TEXT NOT NULL,
  end_utc       TEXT,
  from_place    TEXT,
  to_place      TEXT,
  carrier       TEXT,
  number        TEXT,                      -- flight / train number
  confirmation  TEXT,                      -- booking reference. Shown only to you; never put in alerts or logs.
  status        TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','booked','cancelled')),
  notes         TEXT,
  source        TEXT NOT NULL DEFAULT 'owner',   -- owner | assistant | email
  source_ref    TEXT,                      -- e.g. review_queue:<id>
  event_ref     TEXT,                      -- the Hub-calendar event made for this part
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_segments_trip ON trip_segments(trip_id, start_utc);

CREATE TABLE trip_checklist (
  id          TEXT PRIMARY KEY,
  trip_id     TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  category    TEXT NOT NULL DEFAULT 'general',
  due_date    TEXT,
  done        INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0,1)),
  task_ref    TEXT,                        -- the Reminders task made for this item, if you asked for one
  auto_key    TEXT,                        -- set when generated from a template, so it is never added twice
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_checklist_auto ON trip_checklist(trip_id, auto_key) WHERE auto_key IS NOT NULL;

-- Shared Documents service (first needed by Travel; Personal Admin will reuse it). Files are encrypted on disk.
CREATE TABLE documents (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('passport','visa','ticket','confirmation','insurance','id','other')),
  file_name    TEXT NOT NULL,
  mime         TEXT NOT NULL,
  size_bytes   INTEGER NOT NULL,
  sha256       TEXT NOT NULL,
  stored_name  TEXT NOT NULL,
  trip_id      TEXT,
  expires_on   TEXT,
  sensitivity  TEXT NOT NULL DEFAULT 'personal',
  notes        TEXT,
  added_by     TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  deleted_at   TEXT
);
CREATE INDEX idx_documents_trip ON documents(trip_id);
