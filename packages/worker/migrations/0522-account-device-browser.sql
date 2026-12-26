-- All codes requested by a browser can be canceled together. The first
-- request's ID is also the group ID for codes issued before this migration.
ALTER TABLE oauth_device_authorizations ADD COLUMN account_browser_id TEXT;
CREATE INDEX oauth_device_authorizations_account_browser_idx
	ON oauth_device_authorizations (COALESCE(account_browser_id, id))
	WHERE kind = 'account';
