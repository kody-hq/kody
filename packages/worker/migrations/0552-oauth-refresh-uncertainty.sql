-- A rejected renewal can leave a live successor at the provider. Preserve
-- that fact independently of the last auth failure, without saving the token.
ALTER TABLE user_integrations ADD COLUMN refresh_rotation_uncertain INTEGER NOT NULL DEFAULT 0;
