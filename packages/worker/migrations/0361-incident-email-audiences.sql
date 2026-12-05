CREATE TABLE incident_email_audiences (
	id TEXT PRIMARY KEY NOT NULL,
	incident_key TEXT NOT NULL,
	mode TEXT NOT NULL CHECK (mode IN ('affected', 'all_active_users')),
	window_start TEXT NOT NULL,
	window_end TEXT NOT NULL,
	self_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
	expires_at TEXT NOT NULL
);

CREATE INDEX idx_incident_email_audiences_expires_at
	ON incident_email_audiences (expires_at);

CREATE TABLE incident_email_audience_recipients (
	audience_id TEXT NOT NULL REFERENCES incident_email_audiences(id) ON DELETE CASCADE,
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	PRIMARY KEY (audience_id, user_id)
);

CREATE INDEX idx_incident_email_audience_recipients_user_id
	ON incident_email_audience_recipients (user_id);

CREATE TABLE incident_email_deliveries (
	incident_key TEXT NOT NULL,
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed', 'unknown')),
	updated_at TEXT NOT NULL,
	PRIMARY KEY (incident_key, user_id)
);

CREATE INDEX idx_incident_email_deliveries_user_id
	ON incident_email_deliveries (user_id);
