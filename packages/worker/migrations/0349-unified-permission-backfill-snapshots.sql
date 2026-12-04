CREATE TABLE unified_permission_backfill_snapshots (
	org_id TEXT NOT NULL,
	after_grant TEXT NOT NULL,
	plan_json TEXT NOT NULL,
	PRIMARY KEY (org_id, after_grant)
);
