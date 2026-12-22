/**
 * Notification preference and browser push tables for worker tests that build
 * their own schema instead of applying every migration.
 */
export const notificationTestSchemaSql = `
CREATE TABLE IF NOT EXISTS notification_preferences (
	user_id TEXT NOT NULL,
	kind TEXT NOT NULL,
	channel TEXT NOT NULL,
	enabled INTEGER NOT NULL,
	source TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	PRIMARY KEY (user_id, kind, channel)
);
CREATE TABLE IF NOT EXISTS browser_push_subscriptions (
	id TEXT PRIMARY KEY NOT NULL,
	user_id TEXT NOT NULL,
	endpoint TEXT NOT NULL UNIQUE,
	p256dh TEXT NOT NULL,
	auth TEXT NOT NULL,
	label TEXT NOT NULL,
	enabled INTEGER NOT NULL DEFAULT 1,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	last_used_at TEXT
);
CREATE TABLE IF NOT EXISTS app_push_devices (
	id TEXT PRIMARY KEY NOT NULL,
	person_id TEXT NOT NULL,
	app TEXT NOT NULL,
	platform TEXT NOT NULL,
	environment TEXT NOT NULL,
	token TEXT NOT NULL UNIQUE,
	label TEXT NOT NULL,
	enabled INTEGER NOT NULL DEFAULT 1,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	last_used_at TEXT
);
`

export async function ensureNotificationTestSchema(db: D1Database) {
	for (const statement of notificationTestSchemaSql.split(';')) {
		if (statement.trim()) await db.prepare(statement).run()
	}
}
