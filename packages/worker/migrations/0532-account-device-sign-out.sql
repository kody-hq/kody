-- A start that was in progress when sign-out committed must not add a new
-- code to the retired browser. Times here are Unix seconds, like device codes.
CREATE TABLE revoked_account_device_browsers (
	browser_id TEXT PRIMARY KEY NOT NULL,
	expires_at INTEGER NOT NULL
);
CREATE INDEX revoked_account_device_browsers_expiry
	ON revoked_account_device_browsers (expires_at);

-- Keep only the revocation keys after the device request itself is purged.
CREATE TABLE account_device_session_links (
	browser_id TEXT NOT NULL,
	person_id TEXT NOT NULL,
	session_id TEXT PRIMARY KEY NOT NULL,
	expires_at INTEGER NOT NULL
);
CREATE INDEX account_device_session_links_browser
	ON account_device_session_links (browser_id);
CREATE INDEX account_device_session_links_person
	ON account_device_session_links (person_id);
CREATE INDEX account_device_session_links_expiry
	ON account_device_session_links (expires_at);
