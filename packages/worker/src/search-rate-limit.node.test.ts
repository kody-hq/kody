import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { getCachedUserPlan } from '#worker/entitlements/service.ts'
import {
	allowReplicaReads,
	beginD1ReplicaReads,
	installD1ReplicaReads,
	refreshD1ReplicaReadRollout,
	renderWithReplicaReads,
	runOnD1Primary,
	settleReplicaReadResponse,
} from '#worker/d1-replica-reads.ts'
import { stampFirstMcpConnected } from '#worker/identity/activation-stamps.ts'
import { runWithRequestContext } from '#worker/request-context.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import {
	consumeSearchRateLimit,
	isSearchRateLimitError,
	searchBurstRateLimitKey,
	searchDailyRateLimitKey,
	searchRateLimitByPlan,
	SearchRateLimitError,
} from './search-rate-limit.ts'

vi.mock('#worker/entitlements/service.ts', () => ({
	getCachedUserPlan: vi.fn(async () => 'free'),
}))

function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	const db = createD1FromSqlite(sqlite)
	return { sqlite, db }
}

function search(db: D1Database, userId: string) {
	return consumeSearchRateLimit({
		db,
		userId: ownerIdFromStored(userId),
		email: 'user@example.com',
	})
}

/** The limiter creates its table on first use, so another user searches once. */
async function createDbWithTable() {
	const created = createDb()
	await search(created.db, 'someone-else')
	return created
}

function seedSlots(
	sqlite: DatabaseSync,
	key: string,
	count: number,
	ageSeconds = 0,
) {
	const ts = Math.floor(Date.now() / 1000) - ageSeconds
	const insert = sqlite.prepare(
		`INSERT INTO _rate_limits (key, ts) VALUES (?, ?)`,
	)
	for (let index = 0; index < count; index++) insert.run(key, ts)
}

function countSlots(sqlite: DatabaseSync, key: string) {
	return sqlite
		.prepare(`SELECT COUNT(*) AS n FROM _rate_limits WHERE key = ?`)
		.get(key)?.n
}

test('consumeSearchRateLimit returns the resolved plan so search does not look it up again', async () => {
	const { db } = createDb()
	vi.mocked(getCachedUserPlan).mockClear()
	vi.mocked(getCachedUserPlan).mockResolvedValueOnce('pro')
	expect(
		await consumeSearchRateLimit({
			db,
			userId: ownerIdFromStored('user-search-plan'),
			email: 'plan@example.com',
		}),
	).toBe('pro')
	expect(getCachedUserPlan).toHaveBeenCalledTimes(1)
})

test('consumeSearchRateLimit no-ops without a userId', async () => {
	const { sqlite, db } = createDb()
	expect(
		await consumeSearchRateLimit({
			db,
			userId: null,
			email: null,
		}),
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
		await consumeSearchRateLimit({
			db,
			userId: ownerIdFromStored('user-search-1'),
			email: 'user@example.com',
		})
	}
})

test('consumeSearchRateLimit rejects over the free burst ceiling', async () => {
	const { db } = createDb()
	const limit = searchRateLimitByPlan.free.burst.maxRequests
	for (let index = 0; index < limit; index++) {
		await consumeSearchRateLimit({
			db,
			userId: ownerIdFromStored('user-search-2'),
			email: 'user@example.com',
		})
	}
	const error = await consumeSearchRateLimit({
		db,
		userId: ownerIdFromStored('user-search-2'),
		email: 'user@example.com',
	}).then(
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

test('a daily refusal reports the day window and leaves the burst count unchanged', async () => {
	const { sqlite, db } = await createDbWithTable()
	const burstKey = searchBurstRateLimitKey('user-search-3')
	const dailyKey = searchDailyRateLimitKey('user-search-3')
	const { burst, daily } = searchRateLimitByPlan.free
	seedSlots(sqlite, burstKey, 3)
	seedSlots(sqlite, dailyKey, daily.maxRequests)

	const error = await search(db, 'user-search-3').catch(
		(cause: unknown) => cause,
	)
	expect(error).toBeInstanceOf(SearchRateLimitError)
	expect(error).toMatchObject({
		window: 'day',
		limit: daily.maxRequests,
		plan: 'free',
		retryAfterSeconds: daily.windowSeconds,
	})
	expect(countSlots(sqlite, burstKey)).toBe(3)
	expect(countSlots(sqlite, dailyKey)).toBe(daily.maxRequests)

	seedSlots(sqlite, burstKey, burst.maxRequests - 3)
	await expect(search(db, 'user-search-3')).rejects.toMatchObject({
		window: 'burst',
		limit: burst.maxRequests,
		retryAfterSeconds: burst.windowSeconds,
	})
})

test('concurrent searches admit exactly what is left and record a slot in both windows for each', async () => {
	const { sqlite, db } = await createDbWithTable()
	const { burst, daily } = searchRateLimitByPlan.free
	for (const [userId, seededBurst, seededDaily] of [
		['burst-nearly-full', burst.maxRequests - 3, 10],
		['daily-nearly-full', 10, daily.maxRequests - 3],
	] as const) {
		const burstKey = searchBurstRateLimitKey(userId)
		const dailyKey = searchDailyRateLimitKey(userId)
		seedSlots(sqlite, burstKey, seededBurst)
		seedSlots(sqlite, dailyKey, seededDaily)
		const results = await Promise.allSettled(
			Array.from({ length: 12 }, () => search(db, userId)),
		)
		expect(
			results.filter((result) => result.status === 'fulfilled'),
		).toHaveLength(3)
		expect(countSlots(sqlite, burstKey)).toBe(seededBurst + 3)
		expect(countSlots(sqlite, dailyKey)).toBe(seededDaily + 3)
	}
})

test('expired slots free up both windows and other keys are left alone', async () => {
	const { sqlite, db } = await createDbWithTable()
	const { burst, daily } = searchRateLimitByPlan.free
	const burstKey = searchBurstRateLimitKey('user-search-expired')
	const dailyKey = searchDailyRateLimitKey('user-search-expired')
	seedSlots(sqlite, burstKey, burst.maxRequests, burst.windowSeconds)
	seedSlots(sqlite, dailyKey, daily.maxRequests - 1, daily.windowSeconds)
	// Outside the burst window, still inside the daily one.
	seedSlots(sqlite, dailyKey, 1, burst.windowSeconds)
	seedSlots(sqlite, 'other', 1, daily.windowSeconds)

	await search(db, 'user-search-expired')
	expect(countSlots(sqlite, burstKey)).toBe(1)
	expect(countSlots(sqlite, dailyKey)).toBe(2)
	expect(countSlots(sqlite, 'other')).toBe(1)
})

test('a search makes one database trip, plus table setup only when the table is missing', async () => {
	const { sqlite, db } = createDb()
	let trips = 0
	// API requests wrap the database per request, so each search gets a new object.
	const perRequestDb = () =>
		({
			prepare: (query: string) => db.prepare(query),
			batch: (statements: Array<D1PreparedStatement>) => {
				trips++
				return db.batch(statements)
			},
		}) as unknown as D1Database

	await search(perRequestDb(), 'user-search-trips')
	expect(trips).toBe(3)
	expect(
		sqlite
			.prepare(
				`SELECT name FROM sqlite_master WHERE name LIKE 'idx_rate_limits%'`,
			)
			.all(),
	).toHaveLength(2)

	trips = 0
	await search(perRequestDb(), 'user-search-trips')
	expect(trips).toBe(1)
	expect(countSlots(sqlite, searchBurstRateLimitKey('user-search-trips'))).toBe(
		2,
	)
	expect(countSlots(sqlite, searchDailyRateLimitKey('user-search-trips'))).toBe(
		2,
	)
})

test('a database error fails the search without a retry', async () => {
	const { db } = await createDbWithTable()
	const batch = vi
		.spyOn(db, 'batch')
		.mockRejectedValue(new Error('D1_ERROR: D1 DB is overloaded.'))
	await expect(search(db, 'user-search-error')).rejects.toThrow('overloaded')
	expect(batch).toHaveBeenCalledTimes(1)
})

test('an MCP search reading a replica takes its rate-limit slot and activity stamps on the primary without a rerun', async () => {
	const { sqlite, db } = createDb()
	sqlite.exec(`
		CREATE TABLE feature_flags (key TEXT PRIMARY KEY, enabled INTEGER, rollout_percent INTEGER);
		INSERT INTO feature_flags VALUES ('d1-replica-reads', 1, NULL);
		CREATE TABLE users (
			stable_user_id TEXT PRIMARY KEY, first_mcp_connected_at TEXT,
			mcp_client_name TEXT, last_active_at TEXT, updated_at TEXT, deleted_at TEXT
		);
		INSERT INTO users (stable_user_id, last_active_at)
			VALUES ('user-search-replica', '2026-01-01T00:00:00.000Z');
	`)
	const sessions: Array<string> = []
	const sessionReads: Array<string> = []
	const env = {
		APP_DB: Object.assign(db, {
			withSession(start: string) {
				sessions.push(start)
				return {
					...db,
					prepare(sql: string) {
						sessionReads.push(sql)
						return db.prepare(sql)
					},
					getBookmark: () => null,
				}
			},
		}),
	} as unknown as Env
	installD1ReplicaReads(env)
	await refreshD1ReplicaReadRollout(env)
	const body = '{"id":1,"method":"tools/call","params":{"name":"search"}}'
	const request = new Request('https://kody.codes/mcp', {
		method: 'POST',
		body,
		headers: { 'content-length': String(body.length) },
	})
	let runs = 0
	await runWithRequestContext(request, async () => {
		beginD1ReplicaReads(request, env, 'mcp')
		await renderWithReplicaReads(request, async (attempt) => {
			runs++
			allowReplicaReads(attempt)
			await env.APP_DB.prepare('SELECT stable_user_id FROM users').first()
			// mcp-auth stamps the connection on the primary.
			await runOnD1Primary(() =>
				stampFirstMcpConnected(env.APP_DB, {
					stableUserId: 'user-search-replica',
					clientName: 'Codex',
				}),
			)
			await consumeSearchRateLimit({
				db: env.APP_DB,
				userId: ownerIdFromStored('user-search-replica'),
				email: 'user@example.com',
			})
			await env.APP_DB.prepare('SELECT last_active_at FROM users').first()
			return settleReplicaReadResponse(new Response('ok'))
		})
	})
	expect(runs).toBe(1)
	expect(sessions).toEqual(['first-primary'])
	expect(sessionReads).toEqual([
		'SELECT stable_user_id FROM users',
		'SELECT last_active_at FROM users',
	])
	expect(consoleWarn).not.toHaveBeenCalled()
	expect(
		sqlite.prepare(`SELECT COUNT(*) AS n FROM _rate_limits`).get(),
	).toEqual({ n: 2 })
	const user = sqlite
		.prepare(
			`SELECT first_mcp_connected_at, mcp_client_name, last_active_at FROM users`,
		)
		.get() as Record<string, string | null>
	expect(user.first_mcp_connected_at).not.toBeNull()
	expect(user.mcp_client_name).toBe('Codex')
	expect(user.last_active_at).toBe(user.first_mcp_connected_at)
})
