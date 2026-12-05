ALTER TABLE webhook_endpoints ADD COLUMN legacy_hmac_pin_json TEXT
	CHECK (legacy_hmac_pin_json IS NULL OR json_valid(legacy_hmac_pin_json));
