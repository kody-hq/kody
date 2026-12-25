-- Operator-only request settings for confidential platform OAuth clients.
-- Existing clients keep their current exchange and local disconnect behavior.
ALTER TABLE platform_oauth_apps ADD COLUMN token_options_json TEXT
	CHECK (token_options_json IS NULL OR json_valid(token_options_json));
