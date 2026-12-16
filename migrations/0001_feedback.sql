CREATE TABLE IF NOT EXISTS feedback_items (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('bug', 'feature')),
  plugin_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  plugin_version TEXT NOT NULL DEFAULT '',
  device_env TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'planned', 'in_progress', 'completed', 'declined')),
  dev_note TEXT NOT NULL DEFAULT '',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_feedback_created_at ON feedback_items(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_type_status ON feedback_items(type, status);
