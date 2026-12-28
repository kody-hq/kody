-- Earlier Workers check only the family ID. When one visit ends, keep a
-- record under that ID so an older Worker cannot admit the ended visit.
-- Current Workers can distinguish this from signing out the entire family.
ALTER TABLE revoked_auth_sessions ADD COLUMN requires_visit_check INTEGER NOT NULL DEFAULT 0;
ALTER TABLE revoked_auth_sessions ADD COLUMN replacement_session_id TEXT;
