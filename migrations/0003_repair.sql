CREATE TABLE ai_settings (
  id INTEGER PRIMARY KEY CHECK (id=1),
  enabled INTEGER NOT NULL DEFAULT 0,
  plugins TEXT NOT NULL DEFAULT '[]',
  minutes INTEGER NOT NULL DEFAULT 60,
  daily INTEGER NOT NULL DEFAULT 5,
  last_scan INTEGER NOT NULL DEFAULT 0,
  last_dot INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL DEFAULT 0
);
INSERT INTO ai_settings(id) VALUES(1);
CREATE TABLE ai_jobs (
  id TEXT PRIMARY KEY,
  ticket TEXT NOT NULL UNIQUE,
  plugin TEXT NOT NULL,
  source TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued',
  rev INTEGER NOT NULL DEFAULT 1,
  runs INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  lease TEXT NOT NULL DEFAULT '',
  expires INTEGER NOT NULL DEFAULT 0,
  media INTEGER NOT NULL DEFAULT 0,
  sha TEXT NOT NULL DEFAULT '',
  base TEXT NOT NULL DEFAULT '',
  branch TEXT NOT NULL DEFAULT '',
  report TEXT NOT NULL DEFAULT '{}',
  decision TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL DEFAULT 'worker',
  updated INTEGER NOT NULL DEFAULT (unixepoch()),
  notified INTEGER NOT NULL DEFAULT 0,
  sends INTEGER NOT NULL DEFAULT 0,
  check_errors INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX ai_queue ON ai_jobs(state, updated);
CREATE TABLE ai_audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, job TEXT NOT NULL,
  rev INTEGER NOT NULL, actor TEXT NOT NULL, state TEXT NOT NULL,
  sha TEXT NOT NULL, note TEXT NOT NULL, report TEXT NOT NULL, at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX ai_events ON ai_audit(job,seq);
CREATE INDEX ai_usage ON ai_audit(state,at);
CREATE TRIGGER ai_created AFTER INSERT ON ai_jobs BEGIN
  INSERT INTO ai_audit(job,rev,actor,state,sha,note,report)
  VALUES(NEW.id,NEW.rev,NEW.actor,NEW.state,NEW.sha,NEW.note,NEW.report);
END;
CREATE TRIGGER ai_changed AFTER UPDATE OF rev ON ai_jobs BEGIN
  INSERT INTO ai_audit(job,rev,actor,state,sha,note,report)
  VALUES(NEW.id,NEW.rev,NEW.actor,NEW.state,NEW.sha,NEW.note,NEW.report);
END;
CREATE TRIGGER ai_settings_changed AFTER UPDATE OF rev ON ai_settings BEGIN
  INSERT INTO ai_audit(job,rev,actor,state,sha,note,report)
  VALUES('settings',NEW.rev,'admin','settings','',NEW.plugins,json_object('enabled',NEW.enabled,'minutes',NEW.minutes,'daily',NEW.daily));
END;
