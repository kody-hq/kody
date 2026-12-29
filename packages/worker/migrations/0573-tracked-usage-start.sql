-- Never price historical events, including tails arriving during deployment.
CREATE TABLE tracked_usage_start (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  started_at TEXT NOT NULL
);
INSERT INTO tracked_usage_start VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

CREATE TABLE tracked_usage_checkpoints (
  org_id TEXT NOT NULL,
  month TEXT NOT NULL,
  cost_nanos INTEGER NOT NULL,
  covered_nanos INTEGER NOT NULL,
  paid_micro INTEGER NOT NULL,
  PRIMARY KEY (org_id, month)
);
