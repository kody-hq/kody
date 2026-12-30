-- Log lake rows name people and orgs by `log_id` only. Deleting a link makes
-- every log row about that person or org permanently unattributable, because
-- the lake itself cannot delete single rows. See decision 0114.
CREATE TABLE log_subject_links (
	subject_id TEXT PRIMARY KEY NOT NULL,
	log_id TEXT NOT NULL UNIQUE,
	created_at TEXT NOT NULL
);
