-- Agent 6 (Meals): the meal plan and the grocery list. Plans and suggestions only: nothing is bought, ordered or booked.
CREATE TABLE meals (
  id          TEXT PRIMARY KEY,
  date        TEXT NOT NULL,                  -- YYYY-MM-DD, your local day
  slot        TEXT NOT NULL DEFAULT 'dinner' CHECK (slot IN ('breakfast','lunch','dinner','snack')),
  title       TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'cook' CHECK (kind IN ('cook','leftovers','takeout','restaurant','other')),
  minutes     INTEGER,                        -- hands-on cooking time
  servings    INTEGER,
  eaters      TEXT NOT NULL DEFAULT '[]',     -- JSON list of first names, when it matters who is eating
  recipe_ref  TEXT,                           -- a note in your Second Brain
  place       TEXT,                           -- for a restaurant or takeout
  notes       TEXT,
  status      TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','cooked','skipped')),
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_meals_date ON meals(date, slot);

CREATE TABLE grocery_items (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  quantity    TEXT,
  category    TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('produce','meat_fish','dairy_eggs','pantry','frozen','bakery','drinks','household','other')),
  meal_id     TEXT REFERENCES meals(id) ON DELETE CASCADE,   -- the meal it is for; empty for things you added yourself
  checked     INTEGER NOT NULL DEFAULT 0 CHECK (checked IN (0,1)),
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_grocery_meal ON grocery_items(meal_id);
