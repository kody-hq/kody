CREATE TABLE package_merge_requests (
	id TEXT PRIMARY KEY NOT NULL,
	package_id TEXT NOT NULL,
	owner_user_id TEXT NOT NULL,
	branch TEXT NOT NULL,
	base_commit TEXT NOT NULL,
	head_commit TEXT NOT NULL,
	title TEXT NOT NULL,
	description TEXT NOT NULL DEFAULT '',
	requested_by_user_id TEXT NOT NULL,
	codemod_id TEXT,
	status TEXT NOT NULL DEFAULT 'open'
		CHECK (status IN ('open', 'merged', 'rejected', 'closed')),
	reject_reason TEXT,
	resolved_by_user_id TEXT,
	merged_commit TEXT,
	created_at TEXT NOT NULL,
	resolved_at TEXT,
	FOREIGN KEY (package_id) REFERENCES saved_packages(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX package_merge_requests_one_open_branch_idx
	ON package_merge_requests (package_id, branch)
	WHERE status = 'open';

CREATE INDEX package_merge_requests_owner_status_created_idx
	ON package_merge_requests (owner_user_id, status, created_at);
