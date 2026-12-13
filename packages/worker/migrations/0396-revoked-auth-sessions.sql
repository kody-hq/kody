CREATE TABLE revoked_auth_sessions (
 person_id TEXT NOT NULL,
 session_id TEXT NOT NULL,
 expires_at INTEGER NOT NULL,
 PRIMARY KEY (person_id, session_id)
);
CREATE INDEX revoked_auth_sessions_expiry ON revoked_auth_sessions(expires_at);
