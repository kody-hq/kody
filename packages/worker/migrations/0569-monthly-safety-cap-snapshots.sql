-- Only overrides changed after month end need a historical row. Keep expired
-- values too, so a renewal cannot retroactively activate a cap.
CREATE TABLE monthly_safety_cap_snapshots (
	month TEXT NOT NULL,
	org_id TEXT NOT NULL,
	limit_key TEXT NOT NULL,
	limit_value INTEGER,
	ceiling INTEGER NOT NULL CHECK (ceiling IN (0, 1)),
	expires_at TEXT,
	PRIMARY KEY (month, org_id, limit_key)
);

CREATE INDEX monthly_safety_cap_snapshots_org_idx
	ON monthly_safety_cap_snapshots (org_id);
