-- Log lake rows name people and orgs by `log_id` only. Deleting a link makes
-- every log row about that person or org permanently unattributable, because
-- the lake itself cannot delete single rows. Account deletion replaces the
-- link with a marker: `subject_id` is a hash and `log_id` is null, so a late
-- event cannot link the person again. See decision 0114.
CREATE TABLE log_subject_links (
	subject_id TEXT PRIMARY KEY NOT NULL,
	log_id TEXT UNIQUE,
	created_at TEXT NOT NULL
);
