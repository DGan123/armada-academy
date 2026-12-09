CREATE TABLE IF NOT EXISTS event_notifications (
  event_id TEXT PRIMARY KEY,
  minutes TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS event_deliveries (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('announcement','reminder')),
  minutes INTEGER NOT NULL,
  starts_at TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','sending','sent','failed','unknown','cancelled','expired')),
  claimed_at INTEGER,
  message_id INTEGER,
  error TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS event_delivery_due ON event_deliveries(status,due_at);
CREATE INDEX IF NOT EXISTS event_delivery_event ON event_deliveries(event_id);
