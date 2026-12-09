-- モンコレTCG大会運営 初期スキーマ（D1 / SQLite）
-- 日時は全て UTC の ISO8601 文字列で保存する。

-- batch() 内で条件不一致時にバッチ全体を失敗（ロールバック）させるためのガード表。
-- INSERT INTO _guard(ok) SELECT CASE WHEN <条件> THEN 1 ELSE 0 END → 条件不成立なら CHECK 違反。
CREATE TABLE _guard (
  id INTEGER PRIMARY KEY,
  ok INTEGER NOT NULL CONSTRAINT guard_ok CHECK (ok = 1)
);

CREATE TABLE admin_accounts (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE CHECK (length(username) BETWEEN 1 AND 64),
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_iterations INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  disabled_at TEXT
);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  rule_version TEXT NOT NULL,
  planned_rounds INTEGER NOT NULL DEFAULT 0 CHECK (planned_rounds BETWEEN 0 AND 20),
  current_round INTEGER NOT NULL DEFAULT 0 CHECK (current_round >= 0),
  table_count INTEGER NOT NULL DEFAULT 32 CHECK (table_count BETWEEN 1 AND 64),
  tiebreak_top INTEGER NOT NULL DEFAULT 3 CHECK (tiebreak_top BETWEEN 0 AND 64),
  state TEXT NOT NULL DEFAULT 'preparing' CHECK (state IN ('preparing', 'running', 'finished')),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE players (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  number INTEGER NOT NULL CHECK (number BETWEEN 1 AND 9999),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 50),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn', 'disqualified', 'expelled')),
  status_changed_at TEXT,
  status_round INTEGER,
  created_at TEXT NOT NULL,
  UNIQUE (event_id, number)
);
CREATE INDEX idx_players_event ON players(event_id);

CREATE TABLE participant_credentials (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  player_id TEXT NOT NULL REFERENCES players(id),
  code_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX idx_credentials_player ON participant_credentials(player_id);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('admin', 'player')),
  subject_id TEXT NOT NULL,
  event_id TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX idx_sessions_subject ON sessions(subject_id);

CREATE TABLE login_attempts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start TEXT NOT NULL
);

CREATE TABLE rounds (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  number INTEGER NOT NULL CHECK (number >= 1),
  state TEXT NOT NULL CHECK (state IN ('draft', 'published', 'closed')),
  seed INTEGER,
  source_revision INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  rematch_approved INTEGER NOT NULL DEFAULT 0,
  rematch_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  published_at TEXT,
  closed_at TEXT,
  UNIQUE (event_id, number)
);

CREATE TABLE matches (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  round_id TEXT NOT NULL REFERENCES rounds(id),
  round_number INTEGER NOT NULL,
  table_number INTEGER CHECK (table_number IS NULL OR table_number BETWEEN 1 AND 64),
  player_a TEXT NOT NULL REFERENCES players(id),
  player_b TEXT REFERENCES players(id),
  state TEXT NOT NULL DEFAULT 'unreported' CHECK (state IN ('unreported', 'pending', 'disputed', 'confirmed')),
  pending_report_id TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  CHECK (player_b IS NULL OR player_a <> player_b),
  CHECK ((player_b IS NULL) = (table_number IS NULL)),
  UNIQUE (round_id, table_number)
);
CREATE INDEX idx_matches_event_round ON matches(event_id, round_number);
CREATE INDEX idx_matches_round ON matches(round_id);

-- 1回戦内の選手重複を DB 制約で防止する割当表
CREATE TABLE match_seats (
  match_id TEXT NOT NULL REFERENCES matches(id),
  round_id TEXT NOT NULL REFERENCES rounds(id),
  player_id TEXT NOT NULL REFERENCES players(id),
  seat TEXT NOT NULL CHECK (seat IN ('A', 'B')),
  PRIMARY KEY (match_id, seat),
  UNIQUE (round_id, player_id)
);
CREATE INDEX idx_seats_player ON match_seats(player_id);

CREATE TABLE result_reports (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  match_id TEXT NOT NULL REFERENCES matches(id),
  reporter_player_id TEXT NOT NULL REFERENCES players(id),
  kind TEXT NOT NULL CHECK (kind IN ('report', 'confirm')),
  reason TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('A', 'B', 'draw')),
  target_report_id TEXT,
  match_version INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_reports_match ON result_reports(match_id);

-- 確定結果（正本）。得点は公式得点表と一致しなければ DB 制約で拒否する。
CREATE TABLE match_results (
  match_id TEXT PRIMARY KEY REFERENCES matches(id),
  event_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  outcome TEXT NOT NULL,
  score_a INTEGER NOT NULL,
  score_b INTEGER,
  forfeit INTEGER NOT NULL DEFAULT 0 CHECK (forfeit IN (0, 1)),
  decided_by TEXT NOT NULL,
  decided_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT score_table CHECK (
    (reason IN ('castle', 'resign') AND forfeit = 0 AND score_b IS NOT NULL AND (
      (outcome = 'A' AND score_a = 10 AND score_b = 1) OR (outcome = 'B' AND score_a = 1 AND score_b = 10))) OR
    (reason = 'foul' AND forfeit = 0 AND score_b IS NOT NULL AND (
      (outcome = 'A' AND score_a = 10 AND score_b = 0) OR (outcome = 'B' AND score_a = 0 AND score_b = 10))) OR
    (reason = 'forfeit' AND forfeit = 1 AND score_b IS NOT NULL AND (
      (outcome = 'A' AND score_a = 10 AND score_b = 0) OR (outcome = 'B' AND score_a = 0 AND score_b = 10))) OR
    (reason IN ('deckout', 'repetition') AND forfeit = 0 AND score_b IS NOT NULL AND (
      (outcome = 'A' AND score_a = 7 AND score_b = 1) OR (outcome = 'B' AND score_a = 1 AND score_b = 7) OR
      (outcome = 'draw' AND score_a = 4 AND score_b = 4))) OR
    (reason = 'timeout' AND forfeit = 0 AND score_b IS NOT NULL AND (
      (outcome = 'A' AND score_a = 6 AND score_b = 0) OR (outcome = 'B' AND score_a = 0 AND score_b = 6) OR
      (outcome = 'draw' AND score_a = 3 AND score_b = 3))) OR
    (reason = 'bye' AND outcome = 'A' AND score_a = 10 AND score_b IS NULL AND forfeit = 1)
  )
);
CREATE INDEX idx_results_event ON match_results(event_id);

CREATE TABLE penalties (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  player_id TEXT NOT NULL REFERENCES players(id),
  round_number INTEGER,
  type TEXT NOT NULL CHECK (type IN ('caution', 'warning', 'disqualified', 'expelled')),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  judge TEXT NOT NULL,
  created_at TEXT NOT NULL,
  voided_at TEXT,
  void_reason TEXT
);
CREATE INDEX idx_penalties_event ON penalties(event_id);

CREATE TABLE ranking_snapshots (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  round_number INTEGER NOT NULL,
  source_revision INTEGER NOT NULL,
  rule_version TEXT NOT NULL,
  is_final INTEGER NOT NULL DEFAULT 0 CHECK (is_final IN (0, 1)),
  published_at TEXT NOT NULL,
  invalidated_at TEXT
);
CREATE INDEX idx_snapshots_event ON ranking_snapshots(event_id, published_at);

CREATE TABLE ranking_entries (
  snapshot_id TEXT NOT NULL REFERENCES ranking_snapshots(id),
  player_id TEXT NOT NULL REFERENCES players(id),
  rank INTEGER NOT NULL CHECK (rank >= 1),
  points INTEGER NOT NULL,
  mwp_pct TEXT,
  opp_pct TEXT,
  detail TEXT NOT NULL,
  PRIMARY KEY (snapshot_id, player_id)
);

CREATE TABLE ranking_decisions (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  player_ids TEXT NOT NULL,
  final_order TEXT NOT NULL,
  rolls TEXT,
  reason TEXT NOT NULL,
  decided_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  voided_at TEXT
);

CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT,
  actor_kind TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  target TEXT,
  before_json TEXT,
  after_json TEXT,
  reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_event ON audit_logs(event_id, id);

CREATE TABLE idempotency_keys (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  response TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (scope, key)
);
