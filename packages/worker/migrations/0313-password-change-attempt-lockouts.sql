CREATE TABLE password_change_attempt_lockouts (
	user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
	duration_ms INTEGER NOT NULL,
	locked_until_ms INTEGER NOT NULL
);
