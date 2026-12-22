-- One row per phone running the Kody app that allowed notifications for a
-- signed-in person. The token identifies the app install to Apple or Google.
-- `environment` picks Apple's host: development builds only get sandbox pushes.
-- `app` is the app ID, which Apple requires on every push.
CREATE TABLE app_push_devices (
	id TEXT PRIMARY KEY NOT NULL,
	person_id TEXT NOT NULL,
	app TEXT NOT NULL,
	platform TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
	environment TEXT NOT NULL CHECK (environment IN ('production', 'sandbox')),
	token TEXT NOT NULL UNIQUE,
	label TEXT NOT NULL,
	enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	last_used_at TEXT
);

CREATE INDEX idx_app_push_devices_user ON app_push_devices (person_id);
