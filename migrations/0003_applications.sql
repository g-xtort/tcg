CREATE TABLE event_registrations (
  event_id TEXT PRIMARY KEY REFERENCES events(id),
  is_open INTEGER NOT NULL DEFAULT 0 CHECK (is_open IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE applications (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 50),
  receipt_hash TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'rejected')),
  player_id TEXT REFERENCES players(id),
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  note TEXT,
  CHECK ((state = 'approved') = (player_id IS NOT NULL)),
  UNIQUE(event_id, receipt_hash)
);
CREATE INDEX idx_applications_event ON applications(event_id, created_at);
