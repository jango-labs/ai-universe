-- Finance compartment (its own database file, opened only by the Finance service). Names, merchants and notes are encrypted field by field.
-- The Hub never moves money. It records what you tell it, watches dates, and adds things up.
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE bills (
  id              TEXT PRIMARY KEY,
  name_enc        BLOB NOT NULL,
  category        TEXT NOT NULL DEFAULT 'other',
  amount_cents    INTEGER,                      -- what it usually is; may be empty for a bill that varies
  cycle           TEXT NOT NULL DEFAULT 'monthly' CHECK (cycle IN ('weekly','monthly','quarterly','yearly','once')),
  next_due        TEXT,                         -- YYYY-MM-DD
  autopay         INTEGER NOT NULL DEFAULT 0 CHECK (autopay IN (0,1)),
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','closed')),
  notes_enc       BLOB,
  admin_record_id TEXT,                         -- the subscription or policy in Personal Admin this bill is for, so it is not counted twice
  last_paid_on    TEXT,
  task_ref        TEXT,
  task_for_due    TEXT,
  created_by      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX idx_bills_due ON bills(next_due);

CREATE TABLE payments (
  id           TEXT PRIMARY KEY,
  bill_id      TEXT NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  paid_on      TEXT NOT NULL,
  amount_cents INTEGER,
  source       TEXT NOT NULL DEFAULT 'owner',   -- owner | task | assistant
  note_enc     BLOB,
  created_at   TEXT NOT NULL
);
CREATE INDEX idx_payments_bill ON payments(bill_id, paid_on);

CREATE TABLE expenses (
  id           TEXT PRIMARY KEY,
  spent_on     TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  category     TEXT NOT NULL DEFAULT 'other',
  merchant_enc BLOB,
  note_enc     BLOB,
  trip_id      TEXT,                            -- a trip in the Travel agent, for trip budgets
  purchase_id  TEXT,                            -- a purchase in the Purchases agent, so it is logged once
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX idx_expenses_date ON expenses(spent_on);
CREATE INDEX idx_expenses_trip ON expenses(trip_id);
CREATE UNIQUE INDEX idx_expenses_purchase ON expenses(purchase_id) WHERE purchase_id IS NOT NULL;

CREATE TABLE budgets (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('category','trip','total')),
  key          TEXT NOT NULL DEFAULT '',         -- a category name, or a trip id; empty for the overall monthly budget
  period       TEXT NOT NULL CHECK (period IN ('month','total')),
  amount_cents INTEGER NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  UNIQUE (kind, key, period)
);

CREATE TABLE commitments (
  id           TEXT PRIMARY KEY,
  name_enc     BLOB NOT NULL,
  amount_cents INTEGER NOT NULL,
  cycle        TEXT NOT NULL CHECK (cycle IN ('weekly','monthly','quarterly','yearly','once')),
  next_due     TEXT,
  ends_on      TEXT,
  notes_enc    BLOB,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended')),
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
