-- Long-term monthly recap rollups (yearly Wrapped). One compact row per
-- subject per UTC month (user_id is a person's stable id or an org billing
-- id, like usage_rollups), kept until account
-- deletion. Separate from billing usage_rollups (24 months). Counts are NULL
-- when the month predates the signal (never invented). top_json holds small
-- top-N lists: the subject's own package names and integration slugs with
-- counts. See docs/contributing/architecture/usage-metering.md#recap-rollups.
CREATE TABLE IF NOT EXISTS recap_monthly_rollups (
	user_id TEXT NOT NULL,
	subject_kind TEXT NOT NULL CHECK (subject_kind IN ('user', 'org')),
	month TEXT NOT NULL,
	source TEXT NOT NULL CHECK (source IN ('events', 'usage_rollups')),
	executes INTEGER,
	package_runs INTEGER,
	job_runs INTEGER,
	workflow_runs INTEGER,
	searches INTEGER,
	publishes INTEGER,
	app_opens INTEGER,
	credentials_connected INTEGER,
	git_pushes INTEGER,
	emails_sent INTEGER,
	active_days INTEGER,
	busiest_day TEXT,
	busiest_day_events INTEGER,
	longest_streak_days INTEGER,
	top_json TEXT,
	updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
	PRIMARY KEY (user_id, subject_kind, month)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_recap_monthly_rollups_month
ON recap_monthly_rollups(month);
