CREATE TABLE package_preview_runs (
	preview_id TEXT NOT NULL REFERENCES package_previews(id) ON DELETE CASCADE,
	sequence INTEGER NOT NULL,
	artifact_digest TEXT NOT NULL,
	run_id TEXT NOT NULL,
	surface TEXT NOT NULL,
	status TEXT NOT NULL CHECK (status IN ('success', 'error')),
	finished_at TEXT NOT NULL,
	logs TEXT NOT NULL,
	PRIMARY KEY (preview_id, sequence),
	UNIQUE (preview_id, run_id)
);
