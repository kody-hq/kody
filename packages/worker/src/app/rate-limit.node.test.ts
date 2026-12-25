import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	authRateLimitConfig,
	checkAuthRateLimit,
	checkRateLimit,
	releaseRateLimit,
} from './rate-limit.ts'

test('D1 rate limiting cleans up only the key being checked', async () => {
	vi.useFakeTimers()
	vi.setSystemTime(new Date('2026-07-31T04:00:00.000Z'))
	const sqlite = new DatabaseSync(':memory:')
	const db = createD1FromSqlite(sqlite)

	await checkRateLimit(db, 'auth:ip:current', authRateLimitConfig)
	sqlite
		.prepare(`INSERT INTO _rate_limits (key, ts) VALUES (?, ?)`)
		.run('webhook:user:other', 1)
	sqlite
		.prepare(`INSERT INTO _rate_limits (key, ts) VALUES (?, ?)`)
		.run('auth:ip:current', 1)

	await expect(
		checkRateLimit(db, 'auth:ip:current', authRateLimitConfig),
	).resolves.toEqual({ allowed: true, retryAfterSeconds: null })
	expect(
		sqlite
			.prepare(`SELECT key, ts FROM _rate_limits ORDER BY id`)
			.all()
			.filter((row) => row.ts === 1),
	).toEqual([{ key: 'webhook:user:other', ts: 1 }])

	vi.useRealTimers()
})

test('auth binding stays an outer layer that rejects before D1', async () => {
	const sqlite = new DatabaseSync(':memory:')
	const limit = vi.fn(async ({ key }: RateLimitOptions) => {
		expect(key).toBe('auth:ip:198.51.100.42')
		return { success: false }
	})
	const env = {
		AUTH_RATE_LIMITER: { limit },
		APP_DB: createD1FromSqlite(sqlite),
	}

	await expect(
		checkAuthRateLimit(env, 'auth:ip:198.51.100.42'),
	).resolves.toEqual({
		allowed: false,
		retryAfterSeconds: authRateLimitConfig.windowSeconds,
	})
	expect(limit).toHaveBeenCalledTimes(1)
})

test('auth budget holds globally even when the per-location binding admits every request', async () => {
	const sqlite = new DatabaseSync(':memory:')
	const limit = vi.fn(async (_options: RateLimitOptions) => ({ success: true }))
	const env = {
		AUTH_RATE_LIMITER: { limit },
		APP_DB: createD1FromSqlite(sqlite),
	}

	for (let index = 0; index < authRateLimitConfig.maxRequests; index++) {
		await expect(
			checkAuthRateLimit(env, 'auth:ip:198.51.100.42'),
		).resolves.toEqual({ allowed: true, retryAfterSeconds: null })
	}
	for (let index = 0; index < 10; index++) {
		await expect(
			checkAuthRateLimit(env, 'auth:ip:198.51.100.42'),
		).resolves.toEqual({
			allowed: false,
			retryAfterSeconds: authRateLimitConfig.windowSeconds,
		})
	}
	await expect(
		checkAuthRateLimit(env, 'auth:ip:198.51.100.43'),
	).resolves.toEqual({ allowed: true, retryAfterSeconds: null })
})

test('refunding a slot before the table exists creates it, and a refund frees the slot it took', async () => {
	const db = createD1FromSqlite(new DatabaseSync(':memory:'))
	const once = { maxRequests: 1, windowSeconds: 60 }

	await releaseRateLimit(db, 'send:one')
	expect((await checkRateLimit(db, 'send:one', once)).allowed).toBe(true)
	expect((await checkRateLimit(db, 'send:one', once)).allowed).toBe(false)
	await releaseRateLimit(db, 'send:one')
	expect((await checkRateLimit(db, 'send:one', once)).allowed).toBe(true)
})
