CREATE TABLE mcp_cli_execute_nudge_claims (
	person_id TEXT NOT NULL,
	conversation_id TEXT NOT NULL,
	PRIMARY KEY (person_id, conversation_id)
) WITHOUT ROWID;
