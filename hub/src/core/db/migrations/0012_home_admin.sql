-- Agent 3 (Home Maintenance & Chore Coordinator) and Agent 8 (Personal Admin & Documents).
-- Both plan, remember and remind. Neither books, buys, pays, contacts anyone or sends anything.

-- ---------- the shared Documents vault learns the kinds of paper Personal Admin keeps, and which record a file belongs to ----------
-- (SQLite cannot widen a CHECK list in place, so the table is rebuilt with every existing row copied across.)
CREATE TABLE documents_new (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('passport','visa','ticket','confirmation','insurance','id','other','warranty','receipt','manual','contract','registration','license','statement')),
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
  deleted_at   TEXT,
  record_id    TEXT                           -- the Personal Admin record this file belongs to, if any
);
INSERT INTO documents_new (id, name, kind, file_name, mime, size_bytes, sha256, stored_name, trip_id, expires_on, sensitivity, notes, added_by, created_at, deleted_at)
  SELECT id, name, kind, file_name, mime, size_bytes, sha256, stored_name, trip_id, expires_on, sensitivity, notes, added_by, created_at, deleted_at FROM documents;
DROP TABLE documents;
ALTER TABLE documents_new RENAME TO documents;
CREATE INDEX idx_documents_trip ON documents(trip_id);
CREATE INDEX idx_documents_record ON documents(record_id);

-- ---------- Agent 3: Home ----------
-- Things in and around the house that need looking after.
CREATE TABLE home_items (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'appliance' CHECK (kind IN ('appliance','system','structure','outdoor','electronics','other')),
  room          TEXT,
  make          TEXT,
  model         TEXT,
  serial        TEXT,
  purchased_on  TEXT,
  installed_on  TEXT,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','retired')),
  knowledge_ref TEXT,                          -- a note about it in the Second Brain
  notes         TEXT,
  created_by    TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

-- A repeating job: "replace the HVAC filter every 3 months", "service the furnace in October".
CREATE TABLE home_maintenance (
  id             TEXT PRIMARY KEY,
  item_id        TEXT REFERENCES home_items(id) ON DELETE SET NULL,
  title          TEXT NOT NULL,
  cadence        TEXT NOT NULL,                -- JSON: {"every":3,"unit":"months"} or {"months":[3,9]}
  last_done_on   TEXT,
  next_due       TEXT,                         -- YYYY-MM-DD
  lead_days      INTEGER NOT NULL DEFAULT 7,   -- start reminding this many days before it is due
  effort_min     INTEGER,
  who            TEXT NOT NULL DEFAULT 'me' CHECK (who IN ('me','contractor','either')),
  contractor_id  TEXT,
  hard           INTEGER NOT NULL DEFAULT 0 CHECK (hard IN (0,1)),   -- a real consequence if it slips (safety, warranty)
  supply         TEXT,                         -- what has to be bought, e.g. "20x25x1 air filter"
  notes          TEXT,
  active         INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  task_ref       TEXT,                         -- the Reminders task made for the current due date
  task_for_due   TEXT,                         -- the due date that task was made for
  created_by     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX idx_home_maint_due ON home_maintenance(next_due);

-- What was done, when, by whom.
CREATE TABLE home_service_records (
  id             TEXT PRIMARY KEY,
  item_id        TEXT REFERENCES home_items(id) ON DELETE SET NULL,
  maintenance_id TEXT REFERENCES home_maintenance(id) ON DELETE SET NULL,
  contractor_id  TEXT,
  done_on        TEXT NOT NULL,
  summary        TEXT NOT NULL,
  cost_cents     INTEGER,
  source         TEXT NOT NULL DEFAULT 'owner',   -- owner | assistant | task
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_home_service_item ON home_service_records(item_id, done_on);

CREATE TABLE home_chores (
  id           TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  room         TEXT,
  cadence      TEXT NOT NULL,                  -- JSON: {"every":1,"unit":"weeks"} or {"weekdays":[1,4]} (0 = Sunday)
  assigned_to  TEXT,                           -- a first name from your household
  minutes      INTEGER,
  last_done_on TEXT,
  next_due     TEXT,
  as_task      INTEGER NOT NULL DEFAULT 0 CHECK (as_task IN (0,1)),  -- also remind through Reminders
  active       INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  notes        TEXT,
  task_ref     TEXT,
  task_for_due TEXT,
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE home_deliveries (
  id            TEXT PRIMARY KEY,
  what          TEXT NOT NULL,
  carrier       TEXT,
  expected_on   TEXT,                          -- YYYY-MM-DD
  expected_to   TEXT,                          -- end of the window, if it is a range
  status        TEXT NOT NULL DEFAULT 'expected' CHECK (status IN ('expected','arrived','missed','cancelled')),
  needs_someone INTEGER NOT NULL DEFAULT 0 CHECK (needs_someone IN (0,1)),   -- a signature or someone at home
  source        TEXT NOT NULL DEFAULT 'owner', -- owner | assistant | email
  source_ref    TEXT,                          -- e.g. review_queue:<id>
  notes         TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_home_deliveries ON home_deliveries(status, expected_on);

CREATE TABLE home_contractors (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  trade      TEXT,
  phone      TEXT,
  email      TEXT,
  rating     INTEGER CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5)),
  notes      TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- ---------- Agent 8: Personal Admin ----------
-- One record per piece of paperwork that can run out, renew or be needed again: a passport, a policy, a warranty, a subscription.
CREATE TABLE admin_records (
  id             TEXT PRIMARY KEY,
  kind           TEXT NOT NULL CHECK (kind IN ('passport','drivers_license','id_card','vehicle_registration','insurance','warranty','subscription','membership','service_contract','license','receipt','manual','other')),
  title          TEXT NOT NULL,
  holder         TEXT,                          -- whose it is: a first name from your household
  issuer         TEXT,                          -- the company or agency
  country        TEXT,                          -- passports
  reference_enc  TEXT,                          -- policy / licence / passport number, sealed with the vault key. Never shown to an assistant.
  reference_hint TEXT,                          -- last four characters only, for you to recognise it
  issued_on      TEXT,
  expires_on     TEXT,                          -- the date it runs out, or the renewal date
  auto_renews    INTEGER NOT NULL DEFAULT 0 CHECK (auto_renews IN (0,1)),
  lead_days      INTEGER,                       -- start reminding this long before; null = the usual for this kind
  amount_cents   INTEGER,                       -- subscriptions and policies: about how much each time
  cycle          TEXT CHECK (cycle IS NULL OR cycle IN ('monthly','quarterly','yearly','once')),
  subject        TEXT,                          -- what it is about, in words: "2019 Subaru", "dishwasher"
  subject_ref    TEXT,                          -- a link to a record in another agent, e.g. home_item:<id>
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled','archived')),
  notes          TEXT,
  source         TEXT NOT NULL DEFAULT 'owner', -- owner | assistant | email
  source_ref     TEXT,                          -- e.g. review_queue:<id>
  task_ref       TEXT,                          -- the Reminders task made for the current expiry
  task_for_expiry TEXT,
  renewed_on     TEXT,
  created_by     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX idx_admin_expires ON admin_records(expires_on);
CREATE INDEX idx_admin_subject ON admin_records(subject_ref);
