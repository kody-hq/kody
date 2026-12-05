CREATE TABLE IF NOT EXISTS data_backfill_progress (
	id TEXT PRIMARY KEY NOT NULL,
	phase TEXT NOT NULL CHECK (phase IN ('apply', 'verify', 'complete')),
	cursor TEXT,
	completed_at TEXT,
	CHECK ((phase = 'complete') = (completed_at IS NOT NULL))
);
