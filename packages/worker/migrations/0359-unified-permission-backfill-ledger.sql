CREATE TABLE unified_permission_backfill_ledger (
	org_id TEXT PRIMARY KEY NOT NULL,
	workflow_id TEXT NOT NULL,
	phase TEXT NOT NULL CHECK (phase IN ('inventory', 'apply', 'verify', 'complete')),
	cursor_json TEXT CHECK (cursor_json IS NULL OR json_valid(cursor_json)),
	sequence INTEGER NOT NULL DEFAULT 0 CHECK (sequence >= 0),
	planned INTEGER NOT NULL DEFAULT 0 CHECK (planned >= 0),
	applied INTEGER NOT NULL DEFAULT 0 CHECK (applied >= 0),
	failed_at TEXT,
	updated_at TEXT NOT NULL
);

CREATE TABLE unified_permission_backfill_inventory (
	org_id TEXT NOT NULL,
	resource_type TEXT NOT NULL,
	resource_id TEXT NOT NULL,
	source INTEGER NOT NULL,
	family TEXT NOT NULL,
	creator_user_id TEXT,
	created_at TEXT NOT NULL,
	reveal INTEGER NOT NULL CHECK (reveal IN (0, 1)),
	identity_conflict INTEGER NOT NULL DEFAULT 0
		CHECK (identity_conflict IN (0, 1)),
	PRIMARY KEY (org_id, resource_type, resource_id)
);
