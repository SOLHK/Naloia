CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);

ALTER TABLE feedback_items ADD COLUMN user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE feedback_items ADD COLUMN author_name TEXT NOT NULL DEFAULT '';
ALTER TABLE feedback_items ADD COLUMN tracking_code TEXT NOT NULL DEFAULT '';
ALTER TABLE feedback_items ADD COLUMN dev_updated_at TEXT NOT NULL DEFAULT '';
ALTER TABLE feedback_items ADD COLUMN user_seen_at TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_feedback_user_id ON feedback_items(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_tracking_code ON feedback_items(tracking_code);
