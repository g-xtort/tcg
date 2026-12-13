ALTER TABLE events ADD COLUMN locked_rounds INTEGER NOT NULL DEFAULT 0;
-- 既存の進行中大会は初回割当人数から回戦数を固定する。
UPDATE events SET locked_rounds = CASE
 WHEN planned_rounds > 0 THEN planned_rounds
 ELSE (SELECT CASE WHEN COUNT(*) <= 1 THEN 0 WHEN COUNT(*) = 2 THEN 1 WHEN COUNT(*) <= 4 THEN 2 WHEN COUNT(*) <= 8 THEN 3 WHEN COUNT(*) <= 16 THEN 4 WHEN COUNT(*) <= 32 THEN 5 ELSE 6 END FROM match_seats s JOIN rounds r ON r.id = s.round_id WHERE r.event_id = events.id AND r.number = 1) END
WHERE current_round > 0;
CREATE TABLE event_timers (
 event_id TEXT PRIMARY KEY REFERENCES events(id),
 version INTEGER NOT NULL DEFAULT 1,
 duration_seconds INTEGER NOT NULL DEFAULT 1800 CHECK(duration_seconds BETWEEN 1 AND 14400),
 extension_seconds INTEGER NOT NULL DEFAULT 600 CHECK(extension_seconds BETWEEN 0 AND 3600),
 elapsed_ms INTEGER NOT NULL DEFAULT 0 CHECK(elapsed_ms >= 0),
 started_at TEXT,
 updated_at TEXT NOT NULL
);
CREATE TABLE competitors (
 id TEXT PRIMARY KEY,
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 50),
 created_at TEXT NOT NULL
);
ALTER TABLE players ADD COLUMN competitor_id TEXT REFERENCES competitors(id);
CREATE UNIQUE INDEX idx_players_competitor ON players(event_id, competitor_id);
CREATE TABLE ranking_series (
 id TEXT PRIMARY KEY,
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
 points_json TEXT NOT NULL,
 created_at TEXT NOT NULL
);
CREATE TABLE series_events (
 series_id TEXT NOT NULL REFERENCES ranking_series(id),
 event_id TEXT NOT NULL REFERENCES events(id),
 PRIMARY KEY(series_id, event_id)
);
