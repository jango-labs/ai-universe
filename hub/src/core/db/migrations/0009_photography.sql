-- Agent 5 (Photography): planned shoots. A shoot is an outing you want to photograph something at, in a kind of light, for about so long.
CREATE TABLE shoots (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  subject          TEXT,                      -- what you want to photograph, free text
  location_name    TEXT,                      -- free text; empty means "near home"
  lat              REAL,                      -- set when the shoot is somewhere other than home
  lon              REAL,
  light            TEXT NOT NULL DEFAULT 'golden_any' CHECK (light IN ('golden_morning','golden_evening','golden_any','blue_morning','blue_evening','blue_any','night','daylight','any')),
  duration_min     INTEGER NOT NULL DEFAULT 90 CHECK (duration_min BETWEEN 15 AND 720),
  travel_min       INTEGER,                   -- getting there; falls back to the preference
  status           TEXT NOT NULL DEFAULT 'idea' CHECK (status IN ('idea','planned','scheduled','done','skipped')),
  earliest_date    TEXT,                      -- YYYY-MM-DD, optional search window
  latest_date      TEXT,
  gear             TEXT NOT NULL DEFAULT '[]',-- JSON list of short items
  notes            TEXT,
  scheduled_start  TEXT,                      -- UTC, set when put on the Hub calendar
  scheduled_end    TEXT,
  event_ref        TEXT,                      -- the Hub-calendar event
  created_by       TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX idx_shoots_status ON shoots(status, scheduled_start);
