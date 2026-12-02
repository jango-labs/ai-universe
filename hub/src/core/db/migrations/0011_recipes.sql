-- Meals: a recipe collection. Recipes come from web pages, YouTube descriptions, pasted text or typing; a planned meal can point at one so its
-- ingredients fill the shopping list on their own.
CREATE TABLE recipes (
  id           TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  source_url   TEXT,                          -- where it came from, so you can go back to it
  source_kind  TEXT NOT NULL DEFAULT 'manual' CHECK (source_kind IN ('web','youtube','pasted','manual')),
  servings     INTEGER,
  minutes      INTEGER,                       -- total time
  ingredients  TEXT NOT NULL DEFAULT '[]',    -- JSON list of {name, quantity, category}
  steps        TEXT NOT NULL DEFAULT '[]',    -- JSON list of short strings
  notes        TEXT,
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX idx_recipes_title ON recipes(title);
CREATE INDEX idx_recipes_source ON recipes(source_url);
ALTER TABLE meals ADD COLUMN recipe_id TEXT REFERENCES recipes(id) ON DELETE SET NULL;

-- Copies of things a change replaced or removed, so "undo that" can put them back exactly. They live here (not in the activity log) because the log
-- shortens long text and long lists to keep it small, which would quietly damage a restored recipe or meal.
CREATE TABLE undo_snapshots (
  id          TEXT PRIMARY KEY,
  payload     TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
