CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL CHECK(format IN ('online','offline')),
  starts_at TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  join_url TEXT NOT NULL DEFAULT '',
  published INTEGER NOT NULL DEFAULT 0 CHECK(published IN (0,1)),
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_public_schedule ON events(published,starts_at,id);
