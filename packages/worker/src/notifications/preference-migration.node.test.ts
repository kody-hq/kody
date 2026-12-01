import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'

const migrations = new URL('../../migrations/', import.meta.url)

test('0322 moves tips opt-outs and newsletter choices into notification preferences and drops the old storage', () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrations, {
		before: '0322-notification-preferences.sql',
	})
	sqlite.exec(`
		INSERT INTO users (username, email, password_hash, stable_user_id, marketing_email_opt_in, marketing_email_opt_in_updated_at, marketing_email_opt_in_source) VALUES
			('tips', 'tips@example.com', 'x', 'user-tips', 0, NULL, NULL),
			('chose', 'chose@example.com', 'x', 'user-chose', 1, '2026-11-01T00:00:00.000Z', 'signup'),
			('left', 'left@example.com', 'x', 'user-left', 0, '2026-11-02T00:00:00.000Z', 'email_link'),
			('page', 'page@example.com', 'x', 'user-page', 0, NULL, NULL),
			('none', 'none@example.com', 'x', 'user-none', 0, NULL, NULL);
		UPDATE users SET email_verified_at = '2026-10-01T00:00:00.000Z';
		INSERT INTO user_tips_email_opt_outs (user_id, opted_out_at) VALUES ('user-tips', '2026-10-01T00:00:00.000Z');
		INSERT INTO newsletter_signups (stable_id, email, status, requested_at, confirmed_at, updated_at) VALUES
			('1111111111111111111111111111111111111111111111111111111111111111', 'page@example.com', 'confirmed', '2026-10-01T00:00:00.000Z', '2026-10-02T00:00:00.000Z', '2026-10-02T00:00:00.000Z'),
			('2222222222222222222222222222222222222222222222222222222222222222', 'left@example.com', 'confirmed', '2026-10-01T00:00:00.000Z', '2026-10-02T00:00:00.000Z', '2026-10-02T00:00:00.000Z'),
			('3333333333333333333333333333333333333333333333333333333333333333', 'none@example.com', 'pending', '2026-10-01T00:00:00.000Z', NULL, '2026-10-01T00:00:00.000Z');
	`)
	sqlite.exec(
		readFileSync(
			new URL('0322-notification-preferences.sql', migrations),
			'utf8',
		),
	)
	expect(
		sqlite
			.prepare(
				`SELECT user_id, kind, channel, enabled, source FROM notification_preferences ORDER BY user_id, kind`,
			)
			.all(),
	).toEqual([
		{
			user_id: 'user-chose',
			kind: 'newsletter',
			channel: 'email',
			enabled: 1,
			source: 'signup',
		},
		{
			user_id: 'user-left',
			kind: 'newsletter',
			channel: 'email',
			enabled: 0,
			source: 'email_link',
		},
		{
			user_id: 'user-page',
			kind: 'newsletter',
			channel: 'email',
			enabled: 1,
			source: 'newsletter_page',
		},
		...[
			'advocate_referral',
			'connect_agent',
			'cooling_home',
			'keep_package',
			'second_agent',
		].map((kind) => ({
			user_id: 'user-tips',
			kind,
			channel: 'email',
			enabled: 0,
			source: 'email_link',
		})),
	])
	expect(
		sqlite
			.prepare(
				`SELECT name FROM sqlite_master WHERE name = 'user_tips_email_opt_outs'`,
			)
			.all(),
	).toEqual([])
	const userColumns = (
		sqlite.prepare(`PRAGMA table_info(users)`).all() as Array<{ name: string }>
	).map((column) => column.name)
	expect(userColumns.filter((name) => name.startsWith('marketing_'))).toEqual(
		[],
	)
})

test('the full migration set has no legacy preference storage left', () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrations)
	expect(
		sqlite
			.prepare(
				`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('user_tips_email_opt_outs', 'notification_preferences', 'browser_push_subscriptions') ORDER BY name`,
			)
			.all(),
	).toEqual([
		{ name: 'browser_push_subscriptions' },
		{ name: 'notification_preferences' },
	])
})
