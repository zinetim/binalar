CREATE TABLE IF NOT EXISTS listings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT,
  deal TEXT,
  price REAL,
  currency TEXT,
  period TEXT,
  rooms INTEGER,
  area_m2 REAL,
  location TEXT,
  card_text TEXT,
  first_seen TEXT NOT NULL,
  UNIQUE(source, external_id)
);
CREATE INDEX IF NOT EXISTS idx_first_seen ON listings(first_seen);
