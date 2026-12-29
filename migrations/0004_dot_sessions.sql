CREATE TABLE IF NOT EXISTS dot_sessions (
  fingerprint TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('approved','active')),
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS dot_session_expiry ON dot_sessions(expires);
