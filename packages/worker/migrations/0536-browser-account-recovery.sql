-- A sign-in can commit before its response reaches the browser. A successful
-- retry retires the visit from that response in the same write as its own.
ALTER TABLE revoked_auth_sessions ADD COLUMN replacement_person_id TEXT;
ALTER TABLE revoked_auth_sessions ADD COLUMN replacement_activation_id TEXT;
ALTER TABLE revoked_auth_sessions ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;
