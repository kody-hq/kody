import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { getCachedUserPlan } from '#worker/entitlements/service.ts'
import {
	consumeSearchRateLimit,
	isSearchRateLimitError,
	searchBurstRateLimitKey,
	searchDailyRateLimitKey,
	searchRateLimitByPlan,
	SearchRateLimitError,
} from './search-rate-limit.ts'

vi.mock('#worker/entitlements/service.ts', () => ({
	getCachedUserPlan: vi.fn(() => Effect.succeed('free')),
}))

function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	const db = createD1FromSqlite(sqlite)
	return { sqlite, db }
}

test('consumeSearchRateLimit returns the resolved plan so search does not look it up again', async () => {
	const { db } = createDb()
	vi.mocked(getCachedUserPlan).mockClear()
	vi.mocked(getCachedUserPlan).mockReturnValueOnce(Effect.succeed('pro'))
	expect(
		await runEdge(
			consumeSearchRateLimit({
				db,
				userId: ownerIdFromStored('user-search-plan'),
				email: 'plan@example.com',
			}),
		),
	).toBe('pro')
	expect(getCachedUserPlan).toHaveBeenCalledTimes(1)
})

test('consumeSearchRateLimit no-ops without a userId', async () => {
	const { sqlite, db } = createDb()
	expect(
		await runEdge(
			consumeSearchRateLimit({
				db,
				userId: null,
				email: null,
			}),
		),
	).toBe('free')
	expect(
		sqlite
			.prepare(`SELECT name FROM sqlite_master WHERE name = '_rate_limits'`)
			.get(),
	).toBeUndefined()
})

test('consumeSearchRateLimit allows searches under the free burst ceiling', async () => {
	const { db } = createDb()
	const limit = searchRateLimitByPlan.free.burst.maxRequests
	for (let index = 0; index < limit; index++) {
		await runEdge(
			consumeSearchRateLimit({
				db,
				userId: ownerIdFromStored('user-search-1'),
				email: 'user@example.com',
			}),
		)
	}
})

test('consumeSearchRateLimit rejects over the free burst ceiling', async () => {
	const { db } = createDb()
	const limit = searchRateLimitByPlan.free.burst.maxRequests
	for (let index = 0; index < limit; index++) {
		await runEdge(
			consumeSearchRateLimit({
				db,
				userId: ownerIdFromStored('user-search-2'),
				email: 'user@example.com',
			}),
		)
	}
	const error = await runEdge(
		consumeSearchRateLimit({
			db,
			userId: ownerIdFromStored('user-search-2'),
			email: 'user@example.com',
		}),
	).then(
		() => null,
		(cause: unknown) => cause,
	)
	expect(isSearchRateLimitError(error)).toBe(true)
	expect(error).toBeInstanceOf(SearchRateLimitError)
	if (!(error instanceof SearchRateLimitError)) {
		throw new Error('expected SearchRateLimitError')
	}
	expect(error.code).toBe('rate_limited')
	expect(error.window).toBe('burst')
	expect(error.limit).toBe(limit)
	expect(error.retryAfterSeconds).toBe(
		searchRateLimitByPlan.free.burst.windowSeconds,
	)
})

test('consumeSearchRateLimit rejects over the daily ceiling and refunds the burst slot', async () => {
	vi.useFakeTimers()
	vi.setSystemTime(new Date('2026-07-31T04:00:00.000Z'))
	const { sqlite, db } = createDb()
	const dailyLimit = searchRateLimitByPlan.free.daily.maxRequests
	const dailyKey = searchDailyRateLimitKey('user-search-3')
	const burstKey = searchBurstRateLimitKey('user-search-3')
	const now = Math.floor(Date.now() / 1000)

	await runEdge(
		consumeSearchRateLimit({
			db,
			userId: ownerIdFromStored('user-search-3'),
			email: 'user@example.com',
		}),
	)
	sqlite.prepare(`DELETE FROM _rate_limits WHERE key = ?`).run(burstKey)
	sqlite.prepare(`DELETE FROM _rate_limits WHERE key = ?`).run(dailyKey)
	const insert = sqlite.prepare(
		`INSERT INTO _rate_limits (key, ts) VALUES (?, ?)`,
	)
	for (let index = 0; index < dailyLimit; index++) {
		insert.run(dailyKey, now)
	}

	const error = await runEdge(
		consumeSearchRateLimit({
			db,
			userId: ownerIdFromStored('user-search-3'),
			email: 'user@example.com',
		}),
	).then(
		() => null,
		(cause: unknown) => cause,
	)
	expect(isSearchRateLimitError(error)).toBe(true)
	expect(error).toBeInstanceOf(SearchRateLimitError)
	if (!(error instanceof SearchRateLimitError)) {
		throw new Error('expected SearchRateLimitError')
	}
	expect(error.window).toBe('day')
	expect(error.limit).toBe(dailyLimit)
	expect(
		sqlite
			.prepare(`SELECT COUNT(*) AS n FROM _rate_limits WHERE key = ?`)
			.get(burstKey),
	).toEqual({ n: 0 })

	vi.useRealTimers()
})
