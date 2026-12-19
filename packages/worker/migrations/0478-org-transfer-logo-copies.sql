-- A timed-out R2 write can still land after immediate compensation.
-- Cutover removes only the winning attempt's keys in the ownership batch.
CREATE TABLE org_transfer_logo_copies (
	logo_key TEXT PRIMARY KEY NOT NULL,
	transfer_id TEXT NOT NULL REFERENCES org_transfer_staging(transfer_id),
	cleanup_after_ms INTEGER NOT NULL
);
CREATE INDEX org_transfer_logo_copies_due
	ON org_transfer_logo_copies (cleanup_after_ms, logo_key);

-- A legacy logo can still be in use after its owner changes.
CREATE INDEX user_oauth_apps_logo_key
	ON user_oauth_apps (logo_key) WHERE logo_key IS NOT NULL;
CREATE INDEX mcp_server_settings_logo_key
	ON mcp_server_settings (logo_key) WHERE logo_key IS NOT NULL;
