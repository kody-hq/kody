import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, test, vi } from 'vitest'
import {
	allowReplicaReads,
	beginD1ReplicaReads,
	installD1ReplicaReads,
	refreshD1ReplicaReadRollout,
	renderWithReplicaReads,
	settleReplicaReadResponse,
} from '#worker/d1-replica-reads.ts'
import { runWithRequestContext } from '#worker/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	stampFirstExecute,
	stampFirstMcpConnected,
	stampFirstSavedPackage,
	stampFirstSearch,
} from './activation-stamps.ts'
import { recordFirstMcpConnection } from './first-mcp-connection.ts'

const scheduleKitSubscriberSyncMock = vi.fn()

vi.mock('#worker/kit/subscriber-sync.ts', () => ({
	scheduleKitSubscriberSync: (...args: Array<unknown>) =>
		scheduleKitSubscriberSyncMock(...args),
}))

function createMigratedDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	return { sqlite, db }
}

function insertUser(
	sqlite: DatabaseSync,
	input: {
		username: string
		email: string
		stableUserId: string
		deletedAt?: string | null
	},
) {
	sqlite
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id, deleted_at)
			VALUES (?, ?, 'hash', ?, ?)`,
		)
		.run(
			input.username,
			input.email,
			input.stableUserId,
			input.deletedAt ?? null,
		)
}

function readMcpColumns(sqlite: DatabaseSync, stableUserId: string) {
	return sqlite
		.prepare(
			`SELECT first_mcp_connected_at, mcp_client_name, last_active_at, updated_at
			FROM users WHERE stable_user_id = ?`,
		)
		.get(stableUserId) as {
		first_mcp_connected_at: string | null
		mcp_client_name: string | null
		last_active_at: string | null
		updated_at: string
	} | null
}

beforeEach(() => {
	scheduleKitSubscriberSyncMock.mockReset()
})

test('activation stamps are write-once and keep the first client name', async () => {
	const { sqlite, db } = createMigratedDb()
	const stableUserId = ownerIdFromStored('a').repeat(64)
	insertUser(sqlite, {
		username: 'ada',
		email: 'ada@example.com',
		stableUserId,
	})

	const mcpResults: Array<boolean> = []
	for (const day of ['27', '28']) {
		mcpResults.push(
			await stampFirstMcpConnected(db, {
				stableUserId,
				clientName: day === '27' ? 'claude-ai' : 'cursor',
				at: `2026-08-${day}T10:00:00.000Z`,
			}),
		)
		await stampFirstExecute(db, {
			stableUserId,
			at: `2026-08-${day}T11:00:00.000Z`,
		})
		await stampFirstSearch(db, {
			stableUserId,
			at: `2026-08-${day}T11:30:00.000Z`,
		})
		await stampFirstSavedPackage(db, {
			stableUserId,
			at: `2026-08-${day}T12:00:00.000Z`,
		})
	}

	expect(mcpResults).toEqual([true, false])
	expect(
		sqlite
			.prepare(
				`SELECT first_mcp_connected_at, mcp_client_name, first_execute_at,
					first_search_at, first_saved_package_at, first_secret_at,
					first_integration_at, first_job_at, last_active_at
				FROM users WHERE stable_user_id = ?`,
			)
			.get(stableUserId),
	).toEqual({
		first_mcp_connected_at: '2026-08-27T10:00:00.000Z',
		mcp_client_name: 'claude-ai',
		first_execute_at: '2026-08-27T11:00:00.000Z',
		first_search_at: '2026-08-27T11:30:00.000Z',
		first_saved_package_at: '2026-08-27T12:00:00.000Z',
		first_secret_at: null,
		first_integration_at: null,
		first_job_at: null,
		// last_active_at advances once per calendar day, not per stamp.
		last_active_at: '2026-08-28T10:00:00.000Z',
	})
})

test('concurrent interleaved bearer and legacy DO init calls with identical timestamps trigger one Kit sync decision in one round trip each', async () => {
	const { sqlite, db } = createMigratedDb()
	const stableUserId = ownerIdFromStored('b').repeat(64)
	insertUser(sqlite, {
		username: 'grace',
		email: 'grace@example.com',
		stableUserId,
	})

	let batchRoundTrips = 0
	const countedDb = {
		prepare: db.prepare.bind(db),
		exec: db.exec.bind(db),
		batch: (statements: Array<D1PreparedStatement>) => {
			batchRoundTrips += 1
			return db.batch(statements)
		},
	} as unknown as D1Database

	const env = { APP_DB: countedDb } as Pick<
		Env,
		'APP_DB' | 'KIT_API_KEY' | 'KIT_SIGNED_UP_TAG_ID'
	>
	const sameTimestamp = '2026-08-27T10:00:00.000Z'

	// Interleave legacy DO init (no clientName) first and bearer validations (with clientName) concurrently.
	const outcomes = await Promise.all([
		recordFirstMcpConnection({
			env,
			stableUserId,
			email: 'grace@example.com',
			at: sameTimestamp,
		}),
		recordFirstMcpConnection({
			env,
			stableUserId,
			email: 'grace@example.com',
			clientName: 'cursor',
			at: sameTimestamp,
		}),
		recordFirstMcpConnection({
			env,
			stableUserId,
			email: 'grace@example.com',
			clientName: 'claude-ai',
			at: sameTimestamp,
		}),
		recordFirstMcpConnection({
			env,
			stableUserId,
			email: 'grace@example.com',
			at: sameTimestamp,
		}),
	])

	expect(outcomes.filter(Boolean)).toHaveLength(1)
	expect(batchRoundTrips).toBe(4)
	expect(scheduleKitSubscriberSyncMock).toHaveBeenCalledTimes(1)
	expect(scheduleKitSubscriberSyncMock).toHaveBeenCalledWith({
		env,
		stableUserId,
		email: 'grace@example.com',
	})

	// Legacy DO init ran first without clientName; the concurrent bearer call
	// filled in the first nonblank client name without triggering a second sync.
	expect(readMcpColumns(sqlite, stableUserId)).toMatchObject({
		first_mcp_connected_at: sameTimestamp,
		mcp_client_name: 'cursor',
		last_active_at: sameTimestamp,
	})
})

test('later client-name fill, calendar-day rollover, and same-day repeats do not re-trigger sync or churn updated_at', async () => {
	const { sqlite, db } = createMigratedDb()
	const stableUserId = ownerIdFromStored('c').repeat(64)
	insertUser(sqlite, {
		username: 'linus',
		email: 'linus@example.com',
		stableUserId,
	})
	const env = { APP_DB: db } as Pick<
		Env,
		'APP_DB' | 'KIT_API_KEY' | 'KIT_SIGNED_UP_TAG_ID'
	>

	// 1. First connection with blank client name triggers sync.
	expect(
		await recordFirstMcpConnection({
			env,
			stableUserId,
			email: 'linus@example.com',
			clientName: '   ',
			at: '2026-08-27T09:00:00.000Z',
		}),
	).toBe(true)
	expect(scheduleKitSubscriberSyncMock).toHaveBeenCalledTimes(1)
	expect(readMcpColumns(sqlite, stableUserId)).toMatchObject({
		first_mcp_connected_at: '2026-08-27T09:00:00.000Z',
		mcp_client_name: null,
		last_active_at: '2026-08-27T09:00:00.000Z',
	})

	// 2. Same-day repeat with no client name causes zero write churn (updated_at unchanged).
	const sentinelUpdatedAt = '2026-08-27 00:00:01'
	sqlite
		.prepare(`UPDATE users SET updated_at = ? WHERE stable_user_id = ?`)
		.run(sentinelUpdatedAt, stableUserId)
	expect(
		await recordFirstMcpConnection({
			env,
			stableUserId,
			email: 'linus@example.com',
			at: '2026-08-27T11:00:00.000Z',
		}),
	).toBe(false)
	expect(scheduleKitSubscriberSyncMock).toHaveBeenCalledTimes(1)
	expect(readMcpColumns(sqlite, stableUserId)?.updated_at).toBe(
		sentinelUpdatedAt,
	)

	// 3. Later same-day call fills in first nonblank client name without triggering sync.
	expect(
		await recordFirstMcpConnection({
			env,
			stableUserId,
			email: 'linus@example.com',
			clientName: '  claude-ai  ',
			at: '2026-08-27T12:00:00.000Z',
		}),
	).toBe(false)
	expect(scheduleKitSubscriberSyncMock).toHaveBeenCalledTimes(1)
	const afterClientFill = readMcpColumns(sqlite, stableUserId)
	expect(afterClientFill).toMatchObject({
		first_mcp_connected_at: '2026-08-27T09:00:00.000Z',
		mcp_client_name: 'claude-ai',
		last_active_at: '2026-08-27T09:00:00.000Z',
	})
	expect(afterClientFill?.updated_at).not.toBe(sentinelUpdatedAt)

	// 4. Same-day repeat with a different client name preserves first name and avoids write churn.
	sqlite
		.prepare(`UPDATE users SET updated_at = ? WHERE stable_user_id = ?`)
		.run(sentinelUpdatedAt, stableUserId)
	expect(
		await recordFirstMcpConnection({
			env,
			stableUserId,
			email: 'linus@example.com',
			clientName: 'cursor',
			at: '2026-08-27T15:00:00.000Z',
		}),
	).toBe(false)
	expect(scheduleKitSubscriberSyncMock).toHaveBeenCalledTimes(1)
	expect(readMcpColumns(sqlite, stableUserId)).toEqual({
		first_mcp_connected_at: '2026-08-27T09:00:00.000Z',
		mcp_client_name: 'claude-ai',
		last_active_at: '2026-08-27T09:00:00.000Z',
		updated_at: sentinelUpdatedAt,
	})

	// 5. Next calendar day advances last_active_at and updated_at without re-triggering sync.
	expect(
		await recordFirstMcpConnection({
			env,
			stableUserId,
			email: 'linus@example.com',
			clientName: 'cursor',
			at: '2026-08-28T00:05:00.000Z',
		}),
	).toBe(false)
	expect(scheduleKitSubscriberSyncMock).toHaveBeenCalledTimes(1)
	const afterDayRollover = readMcpColumns(sqlite, stableUserId)
	expect(afterDayRollover).toMatchObject({
		first_mcp_connected_at: '2026-08-27T09:00:00.000Z',
		mcp_client_name: 'claude-ai',
		last_active_at: '2026-08-28T00:05:00.000Z',
	})
	expect(afterDayRollover?.updated_at).not.toBe(sentinelUpdatedAt)
})

test('two people are kept separate under interleaved concurrent calls', async () => {
	const { sqlite, db } = createMigratedDb()
	const userA = ownerIdFromStored('1').repeat(64)
	const userB = ownerIdFromStored('2').repeat(64)
	insertUser(sqlite, {
		username: 'alice',
		email: 'alice@example.com',
		stableUserId: userA,
	})
	insertUser(sqlite, {
		username: 'bob',
		email: 'bob@example.com',
		stableUserId: userB,
	})
	const env = { APP_DB: db } as Pick<
		Env,
		'APP_DB' | 'KIT_API_KEY' | 'KIT_SIGNED_UP_TAG_ID'
	>
	const sameTimestamp = '2026-08-27T10:00:00.000Z'

	const [a1, b1, a2, b2] = await Promise.all([
		recordFirstMcpConnection({
			env,
			stableUserId: userA,
			email: 'alice@example.com',
			clientName: 'claude-ai',
			at: sameTimestamp,
		}),
		recordFirstMcpConnection({
			env,
			stableUserId: userB,
			email: 'bob@example.com',
			clientName: 'cursor',
			at: sameTimestamp,
		}),
		recordFirstMcpConnection({
			env,
			stableUserId: userA,
			email: 'alice@example.com',
			at: sameTimestamp,
		}),
		recordFirstMcpConnection({
			env,
			stableUserId: userB,
			email: 'bob@example.com',
			at: sameTimestamp,
		}),
	])

	expect([a1, a2].filter(Boolean)).toHaveLength(1)
	expect([b1, b2].filter(Boolean)).toHaveLength(1)
	expect(scheduleKitSubscriberSyncMock).toHaveBeenCalledTimes(2)
	expect(scheduleKitSubscriberSyncMock).toHaveBeenCalledWith({
		env,
		stableUserId: userA,
		email: 'alice@example.com',
	})
	expect(scheduleKitSubscriberSyncMock).toHaveBeenCalledWith({
		env,
		stableUserId: userB,
		email: 'bob@example.com',
	})
	expect(readMcpColumns(sqlite, userA)).toMatchObject({
		first_mcp_connected_at: sameTimestamp,
		mcp_client_name: 'claude-ai',
	})
	expect(readMcpColumns(sqlite, userB)).toMatchObject({
		first_mcp_connected_at: sameTimestamp,
		mcp_client_name: 'cursor',
	})
})

test('missing and soft-deleted users produce no write and no Kit sync decision', async () => {
	const { sqlite, db } = createMigratedDb()
	const missingUserId = ownerIdFromStored('d').repeat(64)
	const deletedUserId = ownerIdFromStored('e').repeat(64)
	insertUser(sqlite, {
		username: 'deleted',
		email: 'deleted@example.com',
		stableUserId: deletedUserId,
		deletedAt: '2026-08-26T00:00:00.000Z',
	})
	const env = { APP_DB: db } as Pick<
		Env,
		'APP_DB' | 'KIT_API_KEY' | 'KIT_SIGNED_UP_TAG_ID'
	>

	expect(
		await recordFirstMcpConnection({
			env,
			stableUserId: missingUserId,
			email: 'missing@example.com',
			clientName: 'claude-ai',
			at: '2026-08-27T10:00:00.000Z',
		}),
	).toBe(false)
	expect(
		await recordFirstMcpConnection({
			env,
			stableUserId: deletedUserId,
			email: 'deleted@example.com',
			clientName: 'claude-ai',
			at: '2026-08-27T10:00:00.000Z',
		}),
	).toBe(false)

	expect(scheduleKitSubscriberSyncMock).not.toHaveBeenCalled()
	expect(readMcpColumns(sqlite, deletedUserId)).toMatchObject({
		first_mcp_connected_at: null,
		mcp_client_name: null,
		last_active_at: null,
	})
})

test('D1 failures, unsuccessful batch statements, and zero-change updates never schedule Kit sync', async () => {
	const stableUserId = ownerIdFromStored('f').repeat(64)
	const prepare = () => ({
		bind() {
			return this
		},
	})

	const kitEnv = (db: D1Database) =>
		({ APP_DB: db }) as Pick<
			Env,
			'APP_DB' | 'KIT_API_KEY' | 'KIT_SIGNED_UP_TAG_ID'
		>

	// 1. Rejected batch (D1 outage)
	const failingDb = {
		prepare,
		batch: () => Promise.reject(new Error('D1 unavailable')),
	} as unknown as D1Database
	expect(
		await recordFirstMcpConnection({
			env: kitEnv(failingDb),
			stableUserId,
			email: 'fail@example.com',
			clientName: 'cursor',
		}),
	).toBe(false)

	// 2. Unsuccessful batch statement
	const unsuccessfulDb = {
		prepare,
		batch: () =>
			Promise.resolve([
				{
					success: true,
					results: [{ first_mcp_connected_at: null }],
					meta: {},
				},
				{ success: false, results: [], meta: { changes: 1 } },
			]),
	} as unknown as D1Database
	expect(
		await recordFirstMcpConnection({
			env: kitEnv(unsuccessfulDb),
			stableUserId,
			email: 'fail@example.com',
			clientName: 'cursor',
		}),
	).toBe(false)

	// 3. Pre-read saw null, but UPDATE reported 0 changes
	const zeroChangesDb = {
		prepare,
		batch: () =>
			Promise.resolve([
				{
					success: true,
					results: [{ first_mcp_connected_at: null }],
					meta: {},
				},
				{ success: true, results: [], meta: { changes: 0 } },
			]),
	} as unknown as D1Database
	expect(
		await recordFirstMcpConnection({
			env: kitEnv(zeroChangesDb),
			stableUserId,
			email: 'fail@example.com',
			clientName: 'cursor',
		}),
	).toBe(false)

	expect(scheduleKitSubscriberSyncMock).not.toHaveBeenCalled()
})

test('recordFirstMcpConnection routes its atomic batch to D1 primary during a replica-read MCP request without a rerun', async () => {
	const { sqlite, db } = createMigratedDb()
	const stableUserId = ownerIdFromStored('9').repeat(64)
	insertUser(sqlite, {
		username: 'replica-user',
		email: 'replica@example.com',
		stableUserId,
	})
	sqlite.exec(`
		INSERT OR REPLACE INTO feature_flags (key, enabled, rollout_percent)
		VALUES ('d1-replica-reads', 1, NULL);
	`)

	const sessions: Array<string> = []
	const sessionCalls: Array<string> = []
	const env = {
		APP_DB: Object.assign(db, {
			withSession(start: string) {
				sessions.push(start)
				return {
					...db,
					prepare(sql: string) {
						sessionCalls.push(sql)
						return db.prepare(sql)
					},
					batch(statements: Array<D1PreparedStatement>) {
						sessionCalls.push('BATCH')
						return db.batch(statements)
					},
					getBookmark: () => null,
				}
			},
		}),
	} as unknown as Env
	installD1ReplicaReads(env)
	await refreshD1ReplicaReadRollout(env)

	const body = '{"id":1,"method":"tools/list"}'
	const request = new Request('https://kody.codes/mcp', {
		method: 'POST',
		body,
		headers: { 'content-length': String(body.length) },
	})
	let runs = 0
	let firstConnected = false
	await runWithRequestContext(request, async () => {
		beginD1ReplicaReads(request, env, 'mcp')
		await renderWithReplicaReads(request, async (attempt) => {
			runs += 1
			allowReplicaReads(attempt)
			await env.APP_DB.prepare('SELECT stable_user_id FROM users').first()
			firstConnected = await recordFirstMcpConnection({
				env,
				stableUserId,
				email: 'replica@example.com',
				clientName: 'Codex',
				at: '2026-08-27T10:00:00.000Z',
			})
			await env.APP_DB.prepare('SELECT last_active_at FROM users').first()
			return settleReplicaReadResponse(new Response('ok'))
		})
	})

	expect(runs).toBe(1)
	expect(firstConnected).toBe(true)
	expect(sessions).toEqual(['first-primary'])
	expect(sessionCalls).toEqual([
		'SELECT stable_user_id FROM users',
		'SELECT last_active_at FROM users',
	])
	expect(consoleWarn).not.toHaveBeenCalled()
	expect(scheduleKitSubscriberSyncMock).toHaveBeenCalledTimes(1)
	expect(readMcpColumns(sqlite, stableUserId)).toMatchObject({
		first_mcp_connected_at: '2026-08-27T10:00:00.000Z',
		mcp_client_name: 'Codex',
		last_active_at: '2026-08-27T10:00:00.000Z',
	})
})
