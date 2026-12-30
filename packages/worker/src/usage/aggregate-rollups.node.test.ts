import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, onTestFinished, test, vi, type Mock } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	aggregateUsageRollups,
	analyticsEngineSqlRetryMaxAttempts,
	buildMonthToDateAggregateQuery,
} from './aggregate-rollups.ts'

type BoundStatement = { sql: string; params: Array<unknown> }

type RollupKeyRow = { user_id: string; metric: string; month: string }
type EmailUsageRow = {
	user_id: string
	metric: string
	month: string
	event_count: number
	error_count: number
	caught_count?: number
	total_duration_ms: number
	total_cpu_ms: number
	total_bytes: number
}

function createFakeDb(
	input: {
		existingRollups?: Array<RollupKeyRow>
		emailUsageRows?: Array<EmailUsageRow>
		systemEmailUsageRows?: Array<EmailUsageRow>
		liveUserIds?: Array<string>
		liveOrgIds?: Array<string>
	} = {},
) {
	const rollups = input.existingRollups?.map((row) => ({ ...row })) ?? []
	const rowids = new Map(rollups.map((row, i) => [row, i + 1]))
	const batches: Array<Array<BoundStatement>> = []
	const deletes: Array<BoundStatement> = []
	const selects: Array<BoundStatement> = []
	const removeRollups = (matches: (row: RollupKeyRow) => boolean) => {
		const before = rollups.length
		rollups.splice(0, rollups.length, ...rollups.filter((row) => !matches(row)))
		return { meta: { changes: before - rollups.length } }
	}
	const db = {
		prepare(sql: string) {
			return {
				async first() {
					if (sql.includes('FROM system_email_graph_authority')) {
						return {
							authority: 'dedicated',
							graph_mismatch_count: 0,
							provider_link_count: 0,
						}
					}
					if (sql.includes('AS unsupported')) return { unsupported: 0 }
					throw new Error(`Unsupported first query: ${sql}`)
				},
				bind(...params: Array<unknown>) {
					return {
						sql,
						params,
						async all() {
							if (sql.includes('FROM credit_debit_progress'))
								return { results: [] }
							if (sql.includes('GROUP BY metric')) return { results: [] }
							if (sql.includes('SELECT stable_user_id FROM users')) {
								const allowed = new Set(input.liveUserIds ?? params.map(String))
								return {
									results: params
										.map(String)
										.filter((userId) => allowed.has(userId))
										.map((stable_user_id) => ({ stable_user_id })),
								}
							}
							if (sql.includes('SELECT id FROM orgs')) {
								const allowed = new Set(input.liveOrgIds ?? [])
								return {
									results: params
										.map(String)
										.filter((orgId) => allowed.has(orgId))
										.map((id) => ({ id })),
								}
							}
							if (sql.includes('FROM email_delivery_events event')) {
								selects.push({ sql, params })
								return { results: input.emailUsageRows ?? [] }
							}
							if (sql.includes('FROM system_email_delivery_events')) {
								selects.push({ sql, params })
								return { results: input.systemEmailUsageRows ?? [] }
							}
							if (
								!sql.includes(
									'SELECT rowid,user_id,metric,event_count,total_cpu_ms FROM usage_rollups',
								)
							) {
								throw new Error(`Unsupported all query: ${sql}`)
							}
							return {
								results: rollups
									.filter(
										(row) =>
											row.month === params[0] &&
											rowids.get(row)! > Number(params[1]),
									)
									.slice(0, Number(params[2]))
									.map((row) => ({
										...row,
										rowid: rowids.get(row),
									})),
							}
						},
						async run() {
							if (sql.startsWith('UPDATE email_delivery_events')) {
								return { meta: { changes: 0 } }
							}
							if (!sql.startsWith('DELETE FROM usage_rollups')) {
								throw new Error(`Unsupported run query: ${sql}`)
							}
							deletes.push({ sql, params })
							if (sql.includes('NOT EXISTS')) {
								const months = new Set(params.slice(0, 2))
								const liveUsers = input.liveUserIds
								const liveOrgs = input.liveOrgIds
								return removeRollups(
									(row) =>
										months.has(row.month) &&
										row.user_id !== 'system:email' &&
										(liveUsers != null || liveOrgs != null) &&
										!liveUsers?.includes(row.user_id) &&
										!liveOrgs?.includes(row.user_id),
								)
							}
							const pairs = new Set<string>()
							for (let index = 1; index < params.length; index += 2) {
								pairs.add(`${params[index]}:${params[index + 1]}`)
							}
							return removeRollups(
								(row) =>
									row.month === params[0] &&
									pairs.has(`${row.user_id}:${row.metric}`),
							)
						},
					}
				},
			}
		},
		async batch(statements: Array<BoundStatement>) {
			batches.push(statements)
			return []
		},
	} as unknown as D1Database
	return { db, batches, deletes, selects, rollups }
}

const staleDeletes = (deletes: Array<BoundStatement>) =>
	deletes.filter(
		(statement) => !statement.sql.includes(`user_id != 'system:email'`),
	)

function createAggregationEnv(db: D1Database) {
	return {
		USAGE_EVENTS: { writeDataPoint() {} },
		APP_DB: db,
		CLOUDFLARE_ACCOUNT_ID: 'account-1',
		CLOUDFLARE_API_TOKEN: 'token-1',
	}
}

const midJuly = new Date('2026-07-15T10:00:00.000Z')

async function expectSkip(run: () => Promise<unknown>, reason: string) {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	try {
		await expect(run()).resolves.toEqual({ skipped: true, reason })
		expect(warn).toHaveBeenCalledWith(
			'usage-rollup-aggregation-skipped',
			expect.stringContaining(JSON.stringify(reason)),
		)
	} finally {
		warn.mockRestore()
	}
}

function aggregate(db: D1Database, now = midJuly) {
	return aggregateUsageRollups(createAggregationEnv(db), now)
}

function stubFetch<T extends Mock>(fetchMock: T) {
	vi.stubGlobal('fetch', fetchMock)
	return Object.assign(fetchMock, {
		[Symbol.dispose]: () => vi.unstubAllGlobals(),
	})
}

/** Replies in order and repeats the last reply for any extra calls. */
function fetchReplying(...replies: Array<{ status?: number; body: unknown }>) {
	let index = 0
	return stubFetch(
		vi.fn(async (_url: string, _init?: RequestInit) => {
			const { status = 200, body } =
				replies[Math.min(index++, replies.length - 1)]!
			return new Response(
				typeof body === 'string' ? body : JSON.stringify(body),
				{ status },
			)
		}),
	)
}

const empty = { body: { data: [] } }
const dataReply = (...data: Array<unknown>) => ({ body: { data } })

function aeRow(
	user_id: string,
	metric = 'execute',
	counts: Partial<EmailUsageRow> = {},
) {
	return {
		user_id,
		metric,
		event_count: 1,
		error_count: 0,
		caught_count: 0,
		total_duration_ms: 0,
		total_cpu_ms: 0,
		total_bytes: 0,
		...counts,
		observed_units:
			metric === 'customer_code_cpu_ms'
				? (counts.total_cpu_ms ?? 0)
				: (counts.event_count ?? 1),
	}
}

const emailRow = (
	user_id: string,
	counts: Partial<EmailUsageRow> = {},
): EmailUsageRow => ({
	...aeRow(user_id, 'email_received', counts),
	month: '2026-07',
})

const missingFrom = (text: string, needles: Array<string>) =>
	needles.filter((needle) => !text.includes(needle))

test('aggregateUsageRollups merges current and previous Analytics months with durable inbound usage', async () => {
	using fetchMock = fetchReplying(
		dataReply(
			aeRow('user-a', 'execute', {
				event_count: 12,
				error_count: 2,
				total_duration_ms: 3456.7,
				total_bytes: 1024,
			}),
			aeRow('user-a', 'package_static_call', {
				event_count: 20,
				error_count: 1,
				caught_count: 9,
				total_duration_ms: 40,
			}),
			// The SQL API may serialize aggregates as strings.
			{
				user_id: ownerIdFromStored('user-b'),
				metric: 'email_send',
				event_count: '3',
				error_count: '0',
				caught_count: '0',
				total_duration_ms: '0',
				total_cpu_ms: '0',
				total_bytes: '2048',
			},
			// Rows without an owning user or metric are never upserted.
			aeRow(''),
		),
		dataReply(
			aeRow('user-c', 'email_received', {
				event_count: 5,
				error_count: 2,
				total_duration_ms: 100,
				total_bytes: 1000,
			}),
		),
	)
	const { db, batches, selects } = createFakeDb({
		systemEmailUsageRows: [
			emailRow('system:email', {
				event_count: 2,
				total_duration_ms: 50,
				total_bytes: 4096,
			}),
		],
	})
	const now = new Date('2026-07-01T00:00:30.000Z')

	await expect(aggregate(db, now)).resolves.toEqual({
		budgetUnitsByOrg: new Map(),
		debitUsage: new Map(),
		skipped: false,
		month: '2026-07',
		upsertedRows: 5,
		deletedRows: 0,
		users: 4,
	})

	expect(fetchMock).toHaveBeenCalledTimes(2)
	const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
	expect(url).toBe(
		'https://api.cloudflare.com/client/v4/accounts/account-1/analytics_engine/sql',
	)
	expect(init.method).toBe('POST')
	expect((init.headers as Record<string, string>)['authorization']).toBe(
		'Bearer token-1',
	)
	// A hung SQL API must abort instead of stalling the scheduled lane.
	expect(init.signal).toBeInstanceOf(AbortSignal)
	expect(
		missingFrom(String(init.body), [
			'FROM kody_usage_events',
			// Half-open month bounds: a lower bound alone would let events stamped
			// into a later month (clock skew, backdated writes) inflate this month.
			`timestamp >= toDateTime('2026-07-01 00:00:00')`,
			`timestamp < toDateTime('2026-08-01 00:00:00')`,
			// Sampling-correct aggregates: counts and sums weight by _sample_interval.
			"blob2 IN ('durable_object_gb_seconds', 'durable_object_rows_read', 'durable_object_platform_rows_read', 'durable_object_rows_written')",
			'double3 > 0',
			'AS event_count',
			"blob2 = 'durable_object_rows_written' AND blob3 != 'StorageRunner'",
			'AS platform_writes',
			`blob4 = 'error'`,
			'AS error_count',
			`blob4 = 'caught'`,
			'AS caught_count',
			'sum(double1 * _sample_interval) AS total_duration_ms',
			`if(blob2 = 'dynamic_worker_cpu' AND blob6 IN ('sandbox', 'app_fetch', 'app_realtime'), 'customer_code_cpu_ms', blob2) AS metric`,
			'sum(double2 * _sample_interval) AS total_cpu_ms',
			'GROUP BY blob1, metric',
		]),
	).toEqual([])
	expect(
		missingFrom(String(fetchMock.mock.calls[1]![1]?.body), [
			`timestamp >= toDateTime('2026-06-01 00:00:00')`,
			`timestamp < toDateTime('2026-07-01 00:00:00')`,
		]),
	).toEqual([])

	const inboundSql = selects[0]?.sql ?? ''
	expect(inboundSql).not.toContain('JOIN email_messages')
	expect(inboundSql).not.toContain('json_extract')
	expect(
		missingFrom(inboundSql, [
			'usage_effect_recorded_at IS NOT NULL',
			'usage_month IN (?, ?)',
		]),
	).toEqual([])
	expect(selects[0]?.params).toEqual([
		'system:email',
		'cloudflare-email-routing',
		'2026-07',
		'2026-06',
	])

	expect(batches).toHaveLength(1)
	const statements = batches[0] ?? []
	expect(statements[0]?.sql).toContain('ON CONFLICT (user_id, metric, month)')
	expect(statements[0]?.sql).toContain('event_count = excluded.event_count')
	expect(statements[0]?.sql).not.toContain('event_count + ')
	const stamp = now.toISOString()
	expect(statements.map((statement) => statement.params)).toEqual([
		['user-a', 'execute', '2026-07', 12, 2, 0, 3457, 0, 1024, stamp],
		['user-a', 'package_static_call', '2026-07', 20, 1, 9, 40, 0, 0, stamp],
		['user-b', 'email_send', '2026-07', 3, 0, 0, 0, 0, 2048, stamp],
		['user-c', 'email_received', '2026-06', 5, 2, 0, 100, 0, 1000, stamp],
		['system:email', 'email_received', '2026-07', 2, 0, 0, 50, 0, 4096, stamp],
	])
})

test('hourly aggregation keeps live team org rollups and drops deleted orgs', async () => {
	using _fetch = fetchReplying(
		dataReply(
			aeRow('org-team', 'dynamic_worker_day', { event_count: 351 }),
			aeRow('user-personal', 'dynamic_worker_day', { event_count: 351 }),
			aeRow('org-overlap', 'dynamic_worker_day', { event_count: 351 }),
			aeRow('org-deleted', 'dynamic_worker_day', { event_count: 400 }),
		),
		empty,
	)
	const { db, batches, deletes, rollups } = createFakeDb({
		liveUserIds: ['user-personal', 'org-overlap'],
		liveOrgIds: ['org-team', 'org-overlap'],
		existingRollups: [
			{
				user_id: ownerIdFromStored('org-team'),
				metric: 'dynamic_worker_day',
				month: '2026-07',
			},
			{
				user_id: ownerIdFromStored('org-deleted'),
				metric: 'dynamic_worker_day',
				month: '2026-07',
			},
		],
	})

	await expect(aggregate(db)).resolves.toMatchObject({
		upsertedRows: 3,
		users: 3,
	})
	expect(batches[0]?.map((statement) => statement.params[0]).sort()).toEqual([
		'org-overlap',
		'org-team',
		'user-personal',
	])
	expect(batches[0]?.[0]?.sql).toContain('FROM orgs')
	expect(
		deletes.some(
			(statement) =>
				statement.sql.includes('NOT EXISTS') &&
				statement.sql.includes('FROM orgs'),
		),
	).toBe(true)
	expect(rollups.map((row) => row.user_id)).toEqual(['org-team'])
})

test('hourly aggregation cannot recreate rollups for deleting or deleted users', async () => {
	using _fetch = fetchReplying(
		dataReply(
			...['user-live', 'user-deleting', 'user-deleted'].map((id) => aeRow(id)),
		),
		empty,
	)
	const { db, batches, rollups } = createFakeDb({
		liveUserIds: ['user-live'],
		existingRollups: [
			{
				user_id: ownerIdFromStored('user-deleting'),
				metric: 'execute',
				month: '2026-07',
			},
			{
				user_id: ownerIdFromStored('user-deleted'),
				metric: 'execute',
				month: '2026-07',
			},
		],
		emailUsageRows: [
			emailRow('user-deleting', { total_duration_ms: 1, total_bytes: 10 }),
		],
	})

	await expect(aggregate(db)).resolves.toMatchObject({
		upsertedRows: 1,
		deletedRows: 2,
		users: 1,
	})
	expect(batches[0]?.map((statement) => statement.params[0])).toEqual([
		'user-live',
	])
	expect(rollups).toEqual([])
})

test('aggregateUsageRollups deletes current-month rows absent from the Analytics Engine result', async () => {
	using _fetch = fetchReplying(
		dataReply(aeRow('user-a', 'execute', { event_count: 5 })),
		dataReply(aeRow('user-a')),
	)
	const { db, batches, deletes, rollups } = createFakeDb({
		existingRollups: [
			// Present in the AE result: updated, never deleted.
			{
				user_id: ownerIdFromStored('user-a'),
				metric: 'execute',
				month: '2026-07',
			},
			// Absent from the AE result (for example a straggler from a
			// direct D1 upsert whose AE data point was lost): deleted.
			{
				user_id: ownerIdFromStored('user-a'),
				metric: 'job_run',
				month: '2026-07',
			},
			{
				user_id: ownerIdFromStored('user-b'),
				metric: 'execute',
				month: '2026-07',
			},
			// Other months are never touched, even for stale pairs.
			{
				user_id: ownerIdFromStored('user-a'),
				metric: 'job_run',
				month: '2026-06',
			},
		],
	})

	await expect(aggregate(db)).resolves.toEqual({
		budgetUnitsByOrg: new Map(),
		debitUsage: new Map(),
		skipped: false,
		month: '2026-07',
		upsertedRows: 2,
		deletedRows: 2,
		users: 1,
	})
	// The present pair went through the upsert batch, not the delete.
	expect(batches[0]?.[0]?.params?.slice(0, 3)).toEqual([
		'user-a',
		'execute',
		'2026-07',
	])
	const stale = staleDeletes(deletes)
	expect(stale).toHaveLength(1)
	expect(stale[0]?.sql).toContain('DELETE FROM usage_rollups WHERE month = ?')
	expect(stale[0]?.params).toEqual([
		'2026-07',
		'user-a',
		'job_run',
		'user-b',
		'execute',
	])
	expect(rollups).toEqual([
		{
			user_id: ownerIdFromStored('user-a'),
			metric: 'execute',
			month: '2026-07',
		},
		{
			user_id: ownerIdFromStored('user-a'),
			metric: 'job_run',
			month: '2026-06',
		},
	])
})

test('aggregateUsageRollups chunks stale-row deletes under the bind-parameter cap', async () => {
	const retained = Array.from({ length: 400 }, (_, i) => aeRow('live-' + i))
	using _fetch = fetchReplying(dataReply(...retained), empty)
	const { db, deletes, rollups } = createFakeDb({
		existingRollups: [
			...retained.map((row) => ({ ...row, month: '2026-07' })),
			...Array.from({ length: 120 }, (_, index) => ({
				user_id: `stale-user-${index}`,
				metric: 'execute',
				month: '2026-07',
			})),
		],
	})

	await expect(aggregate(db)).resolves.toMatchObject({
		upsertedRows: 400,
		deletedRows: 120,
	})
	// 49 pairs per statement: 1 month param + 2 per pair = 99 binds max.
	expect(
		staleDeletes(deletes).map((statement) => statement.params.length),
	).toEqual([99, 99, 45])
	expect(rollups).toHaveLength(400)
})

test('aggregateUsageRollups keeps existing rollups when the Analytics Engine result is empty', async () => {
	// An empty result is more likely ingestion lag or dataset
	// misconfiguration than a real event-free month; the stale-row
	// cleanup must not wipe the month's counters.
	using _fetch = fetchReplying(empty)
	const existingRollups = [
		{
			user_id: ownerIdFromStored('user-a'),
			metric: 'execute',
			month: '2026-07',
		},
		{
			user_id: ownerIdFromStored('user-b'),
			metric: 'job_run',
			month: '2026-07',
		},
	]
	const { db, batches, deletes, rollups } = createFakeDb({
		existingRollups,
		emailUsageRows: [
			emailRow('user-a', { total_duration_ms: 10, total_bytes: 128 }),
		],
	})

	await expectSkip(() => aggregate(db), 'empty-sample')
	expect(staleDeletes(deletes)).toHaveLength(0)
	expect(batches).toHaveLength(0)
	expect(rollups).toEqual(existingRollups)
})

test('monthly counters change only for corrections, reconcile both periods and page through stale keys', async () => {
	const sqlite = new DatabaseSync(':memory:')
	onTestFinished(() => sqlite.close())
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite, { maxBindings: 100 })
	const id = 'owner'
	sqlite
		.prepare(
			`INSERT INTO orgs(id,slug,plan,created_at,updated_at) VALUES (?,?,'free',?,?)`,
		)
		.run(id, id, midJuly.toISOString(), midJuly.toISOString())
	const run = async (hour: number, current: number, prior: number) => {
		using _fetch = fetchReplying(
			dataReply(aeRow(id, 'execute', { event_count: current })),
			dataReply(aeRow(id, 'execute', { event_count: prior })),
		)
		return await aggregate(db, new Date(midJuly.getTime() + hour * 3_600_000))
	}
	await run(0, 4, 3)
	const read = () =>
		sqlite
			.prepare(
				'SELECT month,event_count,updated_at FROM usage_rollups WHERE user_id=? ORDER BY month',
			)
			.all(id)
	const initial = read()
	expect(initial.map((r) => r['event_count'])).toEqual([3, 4])
	await run(1, 4, 3)
	expect(read()).toEqual(initial)
	sqlite.exec(`WITH RECURSIVE counter(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM counter WHERE n<501)
 INSERT INTO usage_rollups(user_id,metric,month,event_count,updated_at)
 SELECT 'owner','old-'||n,'2026-07',1,'2026-07-01' FROM counter`)
	await expectSkip(() => run(2, 4, 5), 'row-coverage')
	expect(read()).toHaveLength(503)
	sqlite.exec("DELETE FROM usage_rollups WHERE metric LIKE 'old-%'")
	await run(2, 4, 5)
	expect(read()).toEqual([
		{
			month: '2026-06',
			event_count: 5,
			updated_at: new Date(midJuly.getTime() + 2 * 3_600_000).toISOString(),
		},
		initial[1],
	])
})

test('aggregateUsageRollups batches large result sets and throws on SQL API errors', async () => {
	const { db, batches } = createFakeDb()
	{
		using _fetch = fetchReplying(
			dataReply(
				...Array.from({ length: 120 }, (_, index) => aeRow(`user-${index}`)),
			),
			empty,
		)
		await expect(aggregate(db)).resolves.toMatchObject({
			upsertedRows: 120,
			users: 120,
		})
		expect(batches.map((batch) => batch.length)).toEqual([50, 50, 20])
	}

	using _fetch = fetchReplying(
		{ status: 400, body: 'query error: unknown table' },
		empty,
	)
	await expect(aggregate(db)).rejects.toThrow(
		'Analytics Engine SQL query failed (400)',
	)
})

test('aggregateUsageRollups surfaces a timed-out Analytics Engine fetch as an error', async () => {
	// AbortSignal.timeout rejects the fetch with a TimeoutError DOMException;
	// it must propagate through the same error path as a failed query.
	using _fetch = stubFetch(
		vi.fn(async () => {
			throw new DOMException('The operation timed out.', 'TimeoutError')
		}),
	)
	const { db, batches } = createFakeDb()

	await expect(aggregate(db)).rejects.toThrow('timed out')
	expect(batches).toHaveLength(0)
})

test('aggregateUsageRollups retries transient Analytics Engine SQL failures and fails closed', async () => {
	const serverError = { status: 500, body: 'Internal server error' }
	{
		using retryThenOk = fetchReplying(serverError, empty)
		const { db, batches } = createFakeDb()
		await expect(aggregate(db)).resolves.toMatchObject({
			skipped: false,
			upsertedRows: 0,
		})
		expect(retryThenOk).toHaveBeenCalledTimes(3)
		expect(batches).toHaveLength(0)
	}
	{
		using persistent500 = fetchReplying(serverError)
		const { db, batches } = createFakeDb()
		await expect(aggregate(db)).rejects.toThrow(
			'Analytics Engine SQL query failed (500)',
		)
		expect(persistent500.mock.calls.length).toBeGreaterThanOrEqual(
			analyticsEngineSqlRetryMaxAttempts,
		)
		expect(batches).toHaveLength(0)
	}

	using clientError = fetchReplying({
		status: 400,
		body: 'query error: unknown table',
	})
	const { db, batches } = createFakeDb()
	await expect(aggregate(db)).rejects.toThrow(
		'Analytics Engine SQL query failed (400)',
	)
	// Both month queries may start in parallel, but neither retries a 400.
	expect(clientError.mock.calls.length).toBeLessThanOrEqual(2)
	expect(batches).toHaveLength(0)
})

const septemberBounds = {
	monthStart: '2026-09-01 00:00:00',
	nextMonthStart: '2026-10-01 00:00:00',
}

test('buildMonthToDateAggregateQuery keeps every if() branch a Float so Analytics Engine accepts it', () => {
	const query = buildMonthToDateAggregateQuery(
		'kody_usage_events',
		septemberBounds,
	)
	// Analytics Engine returns HTTP 422 for `if(cond, double3, 1)` (Double vs
	// Integer branches), which fails the whole hourly recompute.
	const integerBranchLines = query
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => /^\d+,?$/.test(line))
	expect(integerBranchLines).toEqual([])
	expect(query).not.toMatch(/,\s*\d+\s*[,)]/)
	expect(
		missingFrom(query, [
			'AND double3 > 0, double3, 1.0)',
			'1.0),\n\t\t\t0.0\n',
			', 0.0, double3)',
		]),
	).toEqual([])
})

test('a forward fix rebuilds both classified CPU months after a legacy-only rollup', async () => {
	const sqlite = new DatabaseSync(':memory:')
	onTestFinished(() => sqlite.close())
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const id = 'cpu-restore'
	sqlite
		.prepare(
			`INSERT INTO orgs(id, slug, plan, created_at, updated_at) VALUES (?, ?, 'pro', ?, ?)`,
		)
		.run(id, id, midJuly.toISOString(), midJuly.toISOString())
	const metric = 'customer_code_cpu_ms'
	const legacy = aeRow(id, 'dynamic_worker_cpu', { total_cpu_ms: 93_000_000 })
	const current = aeRow(id, metric, {
		event_count: 10,
		total_cpu_ms: 51_000_000,
	})
	const prior = aeRow(id, metric, { event_count: 2, total_cpu_ms: 123 })
	const read = () =>
		sqlite
			.prepare(
				`SELECT month, event_count, total_cpu_ms FROM usage_rollups WHERE user_id = ? AND metric = ? ORDER BY month`,
			)
			.all(id, metric)
	{
		using _fetch = fetchReplying(dataReply(current, legacy), empty)
		await aggregate(db)
	}
	expect(read()).toHaveLength(1)
	{
		// The old writer returned only the raw observation. Reproduce its
		// stale-row cleanup, including loss of the current CPU stop.
		using _fetch = fetchReplying(dataReply(legacy), empty)
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
		try {
			await aggregate(db)
			expect(warnSpy).toHaveBeenCalledWith(
				'usage-rollup-credit-sample-decreased',
				expect.stringContaining('"deltaUnits":-51000000'),
			)
		} finally {
			warnSpy.mockRestore()
		}
	}
	expect(read()).toEqual([])
	for (let attempt = 0; attempt < 2; attempt++) {
		using _fetch = fetchReplying(dataReply(current, legacy), dataReply(prior))
		await aggregate(db)
		expect(read()).toEqual([
			{ month: '2026-06', event_count: 2, total_cpu_ms: 123 },
			{ month: '2026-07', event_count: 10, total_cpu_ms: 51_000_000 },
		])
	}
})

test('the debit and member budgets use the same current-month sample, even when packages are shared', async () => {
	const sqlite = new DatabaseSync(':memory:')
	onTestFinished(() => sqlite.close())
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	sqlite
		.prepare(
			"INSERT INTO orgs (id,slug,plan,created_at,updated_at) VALUES ('team','team','pro',?,?)",
		)
		.run(midJuly.toISOString(), midJuly.toISOString())
	sqlite
		.prepare(`INSERT INTO credit_debit_progress(user_id,month,meter,accounted_units,updated_at)
		VALUES ('team','2026-07','customer_code_cpu_ms',1000000,?), ('other','2026-07','durable_object_rows_read',0,?), ('old','2026-06','unique_worker_days',10,?)`)
		.run(midJuly.toISOString(), midJuly.toISOString(), midJuly.toISOString())
	const metric = 'customer_code_cpu_ms'
	const cpu = (actor: string, hour: number, units: number) => ({
		...aeRow('team', metric, { total_cpu_ms: units }),
		actor_user_id: actor,
		budget_day: '3',
		budget_hour: hour,
		first_second: String(hour * 3600 + 1),
		last_second: hour * 3600 + 120,
	})
	using fetchMock = fetchReplying(
		dataReply(
			// Round once for the month. Two sub-ms remainders carry into Bob's bucket.
			cpu('alice', 7, 50_000_000.4),
			cpu('bob', 8, 999_999.4),
			{ ...cpu('alice', 9, 500_000), automation_source: 'schedule' },
			cpu('bob', 10, 0),
			{ ...cpu('ignored', 10, 5_000_000), metric: 'dynamic_worker_cpu' },
			{ ...cpu('ignored', 10, 6_000_000), metric: 'capability_proxy_cpu' },
			{ ...cpu('ignored', 10, 7_000_000), user_id: 'deleted' },
			{
				...aeRow('team', 'dynamic_worker_day', { event_count: 351 }),
				budget_day: 3,
			},
			{
				...aeRow('team', 'durable_object_rows_read', { event_count: 456 }),
				budget_day: 4,
				actor_user_id: 'alice',
			},
		),
		dataReply(cpu('prior', 7, 9_000_000)),
	)
	const result = await aggregate(db)
	if (result.skipped) throw new Error('expected aggregation')
	expect(fetchMock).toHaveBeenCalledTimes(2)
	const query = String(fetchMock.mock.calls[0]![1]?.body)
	expect(query).toContain(
		"AND blob1 IN ('team')), toHour(timestamp), 0) AS budget_hour",
	)
	expect(query).toContain('min(toUnixTimestamp(timestamp)) AS first_second')
	expect(query).toContain('max(toUnixTimestamp(timestamp)) AS last_second')
	expect(query).not.toContain("'old'")
	expect(query).not.toContain("'other'")
	expect(query).toContain(
		'GROUP BY blob1, metric, budget_day, budget_hour, actor_user_id, automation_source',
	)
	expect(String(fetchMock.mock.calls[1]![1]?.body)).not.toContain('budget_day')
	const day = '2026-07-03'
	expect([...result.budgetUnitsByOrg.keys()]).toEqual(['team'])
	expect(result.budgetUnitsByOrg.get('team')).toEqual([
		{
			day,
			hour: 7,
			firstMs: 25201000,
			lastMs: 25320999,
			meter: metric,
			actorUserId: 'alice',
			automationSource: '',
			units: 50_000_000,
		},
		{
			day,
			hour: 8,
			firstMs: 28801000,
			lastMs: 28920999,
			meter: metric,
			actorUserId: 'bob',
			automationSource: '',
			units: 1_000_000,
		},
		{
			day,
			hour: 9,
			firstMs: 32401000,
			lastMs: 32520999,
			meter: metric,
			actorUserId: '',
			automationSource: 'schedule',
			units: 500_000,
		},
		{
			day,
			hour: 0,
			meter: 'unique_worker_days',
			actorUserId: 'team',
			automationSource: '',
			units: 351,
		},
		{
			day: '2026-07-04',
			hour: 0,
			meter: 'durable_object_rows_read',
			actorUserId: 'alice',
			automationSource: '',
			units: 456,
		},
	])
	expect(
		sqlite
			.prepare(
				'SELECT month, event_count, total_cpu_ms FROM usage_rollups WHERE metric=? ORDER BY month',
			)
			.all(metric),
	).toEqual([
		{ month: '2026-06', event_count: 1, total_cpu_ms: 9_000_000 },
		{ month: '2026-07', event_count: 4, total_cpu_ms: 51_500_000 },
	])
})

test('published overage reserves hours before a concurrent top-up can advance progress', async () => {
	using sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const seed =
		sqlite.prepare(`INSERT INTO usage_rollups(user_id,month,metric,event_count,total_cpu_ms)
		VALUES (?, '2026-07', ?, ?, ?)`)
	seed.run('day-org', 'dynamic_worker_day', 2_001, 0)
	seed.run('read-org', 'durable_object_rows_read', 5_000_000_001, 0)
	seed.run('cpu-org', 'customer_code_cpu_ms', 1, 50_000_001)
	seed.run('exact', 'customer_code_cpu_ms', 55_000_000, 50_000_000)
	seed.run('proxy', 'capability_proxy_cpu', 1, 60_000_000)
	using fetchMock = fetchReplying(dataReply(), dataReply())
	await aggregate(db)
	const query = String(fetchMock.mock.calls[0]![1]?.body)
	for (const id of ['day-org', 'read-org', 'cpu-org'])
		expect(query).toContain(`blob1 IN ('${id}')`)
	expect(query).not.toContain("'exact'")
	expect(query).not.toContain("'proxy'")
})

test('hourly split never interpolates unexpected ids or builds unbounded Analytics SQL', () => {
	const bounds = {
		monthStart: '2026-10-01 00:00:00',
		nextMonthStart: '2026-11-01 00:00:00',
	}
	const meter = 'customer_code_cpu_ms'
	for (const progress of [
		[{ meter, user_id: "bad'quote" }],
		Array.from({ length: 201 }, (_, i) => ({ meter, user_id: 'account-' + i })),
	]) {
		const sql = buildMonthToDateAggregateQuery(
			'kody_usage_events',
			bounds,
			progress,
		)
		expect(sql).toContain('toHour(timestamp), 0) AS budget_hour')
		expect(sql).not.toContain('blob1 IN')
	}
})

test('aggregateUsageRollups logs per-meter credit rollup totals and sample decreases', async () => {
	using sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const orgId = ownerIdFromStored('audit-org')
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			 VALUES (?, 'audit-org', 'pro', '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z')`,
		)
		.run(orgId)
	sqlite
		.prepare(
			`INSERT INTO usage_rollups (user_id, month, metric, event_count, total_cpu_ms)
			 VALUES (?, '2026-07', 'customer_code_cpu_ms', 10, 5000000)`,
		)
		.run(orgId)

	const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
	onTestFinished(() => {
		infoSpy.mockRestore()
	})
	using _fetch = fetchReplying(
		dataReply(
			aeRow(orgId, 'customer_code_cpu_ms', {
				event_count: 8,
				total_duration_ms: 100,
				total_cpu_ms: 4_200_000,
			}),
			aeRow(orgId, 'dynamic_worker_day', {
				event_count: 12,
			}),
		),
		dataReply(),
	)

	const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
	try {
		const result = await aggregate(db)
		expect(result.skipped).toBe(false)
		const aggregationCall = infoSpy.mock.calls.find(
			([tag]) => tag === 'usage-rollup-aggregation',
		)
		expect(aggregationCall).toBeDefined()
		const payload = JSON.parse(String(aggregationCall![1]))
		expect(payload.creditRollups.customer_code_cpu_ms).toEqual({
			orgs: 1,
			totalUnits: 4_200_000,
			previousOrgs: 1,
			previousTotalUnits: 5_000_000,
			deltaUnits: -800_000,
		})
		expect(payload.creditRollups.dynamic_worker_day).toEqual({
			orgs: 1,
			totalUnits: 12,
			previousOrgs: 0,
			previousTotalUnits: 0,
			deltaUnits: 12,
		})
		expect(warnSpy).toHaveBeenCalledWith(
			'usage-rollup-credit-sample-decreased',
			JSON.stringify({
				month: '2026-07',
				meter: 'customer_code_cpu_ms',
				orgs: 1,
				totalUnits: 4_200_000,
				previousOrgs: 1,
				previousTotalUnits: 5_000_000,
				deltaUnits: -800_000,
			}),
		)
	} finally {
		warnSpy.mockRestore()
	}
})

test.each([
	{
		orgs: 25,
		total: 53000,
		missing: 3877,
		counts: [...Array<number>(14).fill(3000), ...Array<number>(11).fill(1000)],
	},
	{
		orgs: 4,
		total: 90000,
		missing: 5600,
		counts: [40000, 20000, 20000, 10000],
	},
])(
	'rejects $orgs orgs and $total worker days before replacing either month',
	async ({ orgs, total, missing, counts }) => {
		const days = (i: number, units: number) =>
			aeRow('org-' + i, 'dynamic_worker_day', { event_count: units })
		const previous = Array.from({ length: 286 }, (_, i) =>
			days(i, i === 0 ? 242 : 155),
		)
		expect(previous.reduce((n, row) => n + row.event_count, 0)).toBe(44417)
		const existingRollups = [
			...previous,
			...Array.from({ length: missing + orgs - 286 }, (_, i) =>
				aeRow('org-' + (i % 286), 'metric-' + i),
			),
		].map((row) => ({ ...row, month: '2026-07' }))
		const { db, batches, deletes, rollups } = createFakeDb({ existingRollups })
		expect(counts.reduce((n, value) => n + value, 0)).toBe(total)
		using _fetch = fetchReplying(
			dataReply(...counts.map((units, i) => days(i, units))),
			dataReply(days(0, 123)),
		)
		await expectSkip(() => aggregate(db), 'org-coverage')
		expect(batches).toEqual([])
		expect(deletes).toEqual([])
		expect(rollups).toEqual(existingRollups)
	},
)

test.each([
	{ counts: [1000, 1000, 1000, 1000], reason: 'rounded-units' },
	{ counts: [3101, 3101, 3101, 3101], reason: 'total-spike' },
	{ counts: [2001, 999, 999, 999], reason: 'unsupported-growth' },
])('rejects $reason with full coverage', async ({ counts, reason }) => {
	const days = (i: number, units: number) =>
		aeRow('org-' + i, 'dynamic_worker_day', { event_count: units })
	const { db, batches, deletes } = createFakeDb({
		existingRollups: counts.map((_, i) => ({
			...days(i, 999),
			month: '2026-07',
		})),
	})
	using _fetch = fetchReplying(
		dataReply(
			...counts.map((units, i) => ({ ...days(i, units), observed_units: 1 })),
		),
		empty,
	)
	await expectSkip(() => aggregate(db), reason)
	expect(batches).toEqual([])
	expect(deletes).toEqual([])
})

test('normal sampling of historical events permits supported growth but coarse sampling blocks both months', async () => {
	const metric = 'dynamic_worker_day'
	const stored = {
		...aeRow('team', metric, { event_count: 2100 }),
		month: '2026-07',
	}
	const { db, batches } = createFakeDb({ existingRollups: [stored] })
	const sample = {
		...aeRow('team', metric, { event_count: 2101 }),
		observed_units: 1500,
		max_interval: 4,
	}
	using _fetch = fetchReplying(
		dataReply(sample),
		dataReply({ ...sample, max_interval: 1000 }),
		dataReply(sample),
		empty,
	)
	await expectSkip(() => aggregate(db), 'coarse-sample')
	expect(batches).toEqual([])
	const accepted = await aggregate(db)
	if (accepted.skipped) throw Error('expected normal growth')
	expect([...accepted.debitUsage.values()]).toEqual([
		{
			unique_worker_days: 2101,
			durable_object_rows_read: 0,
			customer_code_cpu_ms: 0,
		},
	])
})
