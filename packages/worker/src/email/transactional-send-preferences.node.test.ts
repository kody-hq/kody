import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { setNotificationPreferences } from '#worker/notifications/preferences.ts'
import {
	sendGatedTransactionalEmail,
	skippedByNotificationPreference,
} from './transactional-send-policy.ts'

const userId = 'user-send-prefs'
const recipient = 'runs@example.com'

function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	sqlite
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id) VALUES ('runs', ?, 'x', ?)`,
		)
		.run(recipient, userId)
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

function sendErrorRateEmail(db: D1Database) {
	return sendGatedTransactionalEmail({
		db,
		config: { accountId: 'account-1', apiToken: 'test-token' },
		category: 'holdable',
		kind: 'error_rate',
		message: {
			from: 'kody@kody.codes',
			to: recipient,
			subject: 'Your runs are erroring',
			text: 'Runs are failing.',
			html: '<p>Runs are failing.</p>',
		},
		fetchImpl: (async () =>
			Response.json({ Status: 0, Answer: [] })) as typeof fetch,
	})
}

test('an optional email turned off is skipped by preference', async () => {
	const { db } = createDb()
	await setNotificationPreferences(db, {
		userId,
		changes: [{ kind: 'error_rate', channel: 'email', enabled: false }],
		source: 'settings',
	})
	const result = await sendErrorRateEmail(db)
	expect(result).toMatchObject({
		ok: false,
		hold: true,
		code: 'notification_preference_off',
	})
	expect(skippedByNotificationPreference(result)).toBe(true)
})

test('an optional email whose preference cannot be read stays retryable', async () => {
	consoleWarn.mockImplementation(() => {})
	const { sqlite, db } = createDb()
	sqlite.exec('DROP TABLE notification_preferences')
	const result = await sendErrorRateEmail(db)
	expect(result).toMatchObject({
		ok: false,
		hold: true,
		code: 'notification_preference_unavailable',
	})
	expect(skippedByNotificationPreference(result)).toBe(false)
	expect(consoleWarn).toHaveBeenCalledWith(
		'notification-preference-read-failed',
		expect.any(Error),
	)
})
