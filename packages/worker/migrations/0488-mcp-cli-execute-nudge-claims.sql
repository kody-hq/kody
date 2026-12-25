CREATE TABLE mcp_cli_execute_nudge_claims (
	person_id TEXT NOT NULL,
	conversation_id TEXT NOT NULL,
	no_conversation_day TEXT,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	PRIMARY KEY (person_id, conversation_id)
) WITHOUT ROWID;

CREATE UNIQUE INDEX mcp_cli_execute_nudge_claims_no_conversation_day
	ON mcp_cli_execute_nudge_claims (person_id, no_conversation_day)
	WHERE no_conversation_day IS NOT NULL;

CREATE INDEX mcp_cli_execute_nudge_claims_created_at
	ON mcp_cli_execute_nudge_claims (created_at);
