-- Agent 9 (Purchase & Product Research): what you are deciding to buy, what you considered and why, and what you bought.
-- It remembers and compares. It never buys, orders, reserves or pays, and it never contacts a shop.

CREATE TABLE purchase_projects (
  id                  TEXT PRIMARY KEY,
  title               TEXT NOT NULL,
  category            TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('electronics','photography','home_tech','audio','appliance','travel','vehicle','other')),
  status              TEXT NOT NULL DEFAULT 'researching' CHECK (status IN ('researching','decided','bought','dropped','someday')),
  budget_cents        INTEGER,
  target_date         TEXT,                     -- YYYY-MM-DD: when you want to have decided or bought by
  notes               TEXT,                     -- what it is for, what matters
  chosen_candidate_id TEXT,
  decision_reason     TEXT,
  decided_on          TEXT,
  created_by          TEXT NOT NULL,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);
CREATE INDEX idx_purchase_projects_status ON purchase_projects(status, target_date);

CREATE TABLE purchase_candidates (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES purchase_projects(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  brand        TEXT,
  model        TEXT,
  price_cents  INTEGER,                         -- the latest price you noted
  price_seen_on TEXT,
  dealer       TEXT,
  url          TEXT,                            -- kept as a link for you; the Hub never opens it
  specs        TEXT NOT NULL DEFAULT '{}',      -- JSON object of short facts, e.g. {"sensor":"45 MP"}
  pros         TEXT NOT NULL DEFAULT '[]',      -- JSON list
  cons         TEXT NOT NULL DEFAULT '[]',      -- JSON list
  reviews      TEXT,                            -- what reviews said, in your words
  status       TEXT NOT NULL DEFAULT 'considering' CHECK (status IN ('considering','preferred','rejected','chosen')),
  reject_reason TEXT,
  notes        TEXT,
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX idx_purchase_candidates_project ON purchase_candidates(project_id, status);

CREATE TABLE purchase_prices (
  id           TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL REFERENCES purchase_candidates(id) ON DELETE CASCADE,
  price_cents  INTEGER NOT NULL,
  dealer       TEXT,
  seen_on      TEXT NOT NULL,
  source       TEXT NOT NULL DEFAULT 'owner'    -- owner | assistant | email
);
CREATE INDEX idx_purchase_prices ON purchase_prices(candidate_id, seen_on);

-- What you bought, with the links that keep the rest of the Hub in step.
CREATE TABLE purchases (
  id              TEXT PRIMARY KEY,
  project_id      TEXT,
  candidate_id    TEXT,
  name            TEXT NOT NULL,
  brand           TEXT,
  model           TEXT,
  price_cents     INTEGER,
  dealer          TEXT,
  bought_on       TEXT NOT NULL,
  warranty_months INTEGER,
  return_by       TEXT,                         -- last day you can send it back
  home_item_id    TEXT,                         -- the thing at home it became (Home agent)
  admin_record_id TEXT,                         -- its warranty record (Personal Admin)
  return_task_ref TEXT,                         -- the reminder for the return window
  source          TEXT NOT NULL DEFAULT 'owner',   -- owner | assistant | email
  source_ref      TEXT,                         -- e.g. review_queue:<id>
  notes           TEXT,
  created_by      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX idx_purchases_date ON purchases(bought_on);
