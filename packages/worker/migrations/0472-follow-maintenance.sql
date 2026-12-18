CREATE INDEX follow_push_pending_due_idx
  ON follow_push_pending (window_started_at, target_kind, target_id);

-- A deleted follow no longer owns a Recent updates list. Limit this to the
-- former owner so an id reused by another organization cannot delete its rows.
CREATE TRIGGER follows_delete_recent_updates AFTER DELETE ON follows
BEGIN
  DELETE FROM follow_recent_updates
  WHERE follow_id = OLD.id AND follower_org_id = OLD.follower_org_id;
END;

-- One bounded repair pass may span several ticks. Keep only positions, no
-- delivery payloads. The high watermark ensures a busy table can wrap.
CREATE TABLE follow_maintenance_progress (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  sweep_after INTEGER NOT NULL DEFAULT 0,
  sweep_through INTEGER NOT NULL DEFAULT 0,
  next_sweep_at TEXT NOT NULL DEFAULT '',
  pending_since TEXT NOT NULL DEFAULT '',
  pending_kind TEXT NOT NULL DEFAULT '',
  pending_id TEXT NOT NULL DEFAULT ''
);

INSERT INTO follow_maintenance_progress (singleton) VALUES (1);
