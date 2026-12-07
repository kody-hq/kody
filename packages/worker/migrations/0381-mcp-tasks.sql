CREATE TABLE mcp_tasks (
	task_id TEXT PRIMARY KEY NOT NULL,
	grant_id TEXT NOT NULL,
	user_id TEXT NOT NULL,
	client_id TEXT NOT NULL,
	org_id TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	expires_at INTEGER NOT NULL,
	cancel_acknowledged INTEGER NOT NULL DEFAULT 0,
	cancelled_at INTEGER,
	activated_at INTEGER,
	dispatched_at INTEGER,
	workflow_owner_id TEXT,
	worker_day_id TEXT,
	terminal_result TEXT,
	terminal_error TEXT
);
CREATE INDEX mcp_tasks_grant ON mcp_tasks(user_id, grant_id);
CREATE INDEX mcp_tasks_expiry ON mcp_tasks(expires_at);

CREATE TABLE mcp_tasks_revoked_grants (
	user_id TEXT NOT NULL,
	grant_id TEXT NOT NULL,
	expires_at INTEGER NOT NULL,
	PRIMARY KEY (user_id, grant_id)
);
CREATE INDEX mcp_tasks_revoked_grants_expiry ON mcp_tasks_revoked_grants(expires_at);
