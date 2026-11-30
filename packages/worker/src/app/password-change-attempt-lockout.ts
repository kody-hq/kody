import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'

const baseDurationMs = 60_000
const maxDurationMs = 24 * 60 * 60_000

export const readPasswordChangeRetryAfter = Effect.fn(
	'password-change-attempt-lockout.readRetryAfter',
)(function* (db: D1Database, userId: number) {
	const lockout = yield* d1('password-change-attempt-lockout.read', () =>
		db
			.prepare(
				`SELECT locked_until_ms FROM password_change_attempt_lockouts WHERE user_id = ?`,
			)
			.bind(userId)
			.first<{ locked_until_ms: number }>(),
	)
	if (lockout === null) return null
	const remainingMs = lockout.locked_until_ms - (yield* Clock.currentTimeMillis)
	return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : null
})

export const recordPasswordChangeFailure = Effect.fn(
	'password-change-attempt-lockout.recordFailure',
)(function* (db: D1Database, userId: number) {
	const now = yield* Clock.currentTimeMillis
	yield* d1('password-change-attempt-lockout.upsert', () =>
		db
			.prepare(
				`INSERT INTO password_change_attempt_lockouts (user_id, duration_ms, locked_until_ms)
				 VALUES (?, ?, ?)
				 ON CONFLICT (user_id) DO UPDATE SET
					duration_ms = MIN(duration_ms * 2, ?),
					locked_until_ms = ? + MIN(duration_ms * 2, ?)
				 WHERE locked_until_ms <= ?`,
			)
			.bind(
				userId,
				baseDurationMs,
				now + baseDurationMs,
				maxDurationMs,
				now,
				maxDurationMs,
				now,
			)
			.run(),
	)
})

export const resetPasswordChangeLockout = Effect.fn(
	'password-change-attempt-lockout.reset',
)(function* (db: D1Database, userId: number) {
	yield* d1('password-change-attempt-lockout.delete', () =>
		db
			.prepare(`DELETE FROM password_change_attempt_lockouts WHERE user_id = ?`)
			.bind(userId)
			.run(),
	)
})
