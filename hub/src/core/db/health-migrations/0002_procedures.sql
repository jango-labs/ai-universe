-- The owner's own repeat schedule for procedures and screenings (a colonoscopy every 5 years ...). Entered by the owner; never worked out by the Hub.
-- The name and notes are encrypted like every other medical record. Dates and numbers stay plain so the list can be sorted and watched.
CREATE TABLE procedure_plans (
  id               TEXT PRIMARY KEY,
  display          BLOB NOT NULL,               -- encrypted name
  notes            BLOB,                        -- encrypted free text
  interval_months  INTEGER NOT NULL CHECK (interval_months BETWEEN 1 AND 600),
  last_done        TEXT,                        -- YYYY-MM-DD
  next_due         TEXT NOT NULL,               -- YYYY-MM-DD
  remind_months    INTEGER NOT NULL DEFAULT 6 CHECK (remind_months BETWEEN 0 AND 60),
  name_in_reminder INTEGER NOT NULL DEFAULT 0,  -- 0: the reminder says only "health appointment"
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused')),
  task_ref         TEXT,                        -- the reminder in the shared task list (an id only)
  task_for_due     TEXT,                        -- the due date that reminder was made for
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
