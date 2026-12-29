import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { utcDayKey, utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { resolveBackgroundMcpUser } from '#worker/identity/background-mcp-user.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createInMemoryRepoSessionIndexEnv } from '#worker/test-support/repo-session-index.ts'
import { createInMemoryRunLogUsageEnv } from '#worker/test-support/run-log-usage.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { usageByPackageGetCapability } from './usage-by-package-get.ts'
import type { CreditAttributionMeter } from '#universal/credit-attribution.ts'

const email = 'usage-by-package-get@example.com'
const username = 'usage-by-pkg'

beforeEach(() => {
	vi.useFakeTimers({
		now: new Date('2026-07-15T12:00:00.000Z'),
		toFake: ['Date'],
	})
})

afterEach(() => {
	vi.useRealTimers()
})

function createAttributionEnv() {
	const stableUserId = testStableUserIdFromEmail(email)
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(
		sqlite,
		new URL('../../../../migrations/', import.meta.url),
	)
	applyAllMigrations(
		sqlite,
		new URL('../../../../../jobs-worker/migrations/', import.meta.url),
	)
	sqlite
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id)
			 VALUES (?, ?, 'hash', ?)`,
		)
		.run(username, email, stableUserId)
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			 VALUES (?, ?, 'free', '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z')`,
		)
		.run(stableUserId, username)
	sqlite
		.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
			 VALUES ('pkg-alpha', ?, 'Alpha Bot', 'alpha-bot', '', 'src-alpha')`,
		)
		.run(stableUserId)
	const db = createD1FromSqlite(sqlite)
	return {
		stableUserId,
		sqlite,
		env: {
			APP_DB: db,
			...createInMemoryUserMeterEnv().env,
			...createInMemoryRunLogUsageEnv().env,
			REPO_SESSION_INDEX:
				createInMemoryRepoSessionIndexEnv(db).REPO_SESSION_INDEX,
			MAILBOX: {
				idFromName: (name: string) => name as unknown as DurableObjectId,
				get: () => ({ countMessages: async () => ({ total: 0 }) }),
			},
		} as unknown as Env,
	}
}

function callerContext(userId: string) {
	return createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://example.com',
		user: {
			userId: personIdFromStored(userId),
			email,
			username,
			displayName: 'Usage By Package',
		},
	})
}

function seedAttributionUnits(input: {
	sqlite: DatabaseSync
	stableUserId: string
	day: string
	packageId: string
	meter: CreditAttributionMeter
	units: number
}) {
	input.sqlite
		.prepare(
			`INSERT INTO usage_attribution_daily (
				user_id, day, package_id, meter, units, updated_at
			) VALUES (?, ?, ?, ?, ?, ?)`,
		)
		.run(
			input.stableUserId,
			input.day,
			input.packageId,
			input.meter,
			input.units,
			new Date().toISOString(),
		)
}

function seedVisitorAttribution(input: {
	sqlite: DatabaseSync
	stableUserId: string
	visitorUserId: string
	meter: 'unique_worker_days' | 'durable_object_rows_read'
	units: number
	day: string
}) {
	input.sqlite
		.prepare(
			`INSERT INTO package_app_visitor_attribution_daily (
				user_id, day, package_id, visitor_user_id, meter, units, updated_at
			) VALUES (?, ?, 'pkg-alpha', ?, ?, ?, ?)`,
		)
		.run(
			input.stableUserId,
			input.day,
			input.visitorUserId,
			input.meter,
			input.units,
			new Date().toISOString(),
		)
}

test('usageByPackageGet attributes past-include Unique worker-days credits by package', async () => {
	const now = new Date()
	const month = utcMonthKey(now)
	const day = `${month}-01`
	const { env, stableUserId, sqlite } = createAttributionEnv()
	await expect(
		usageByPackageGetCapability.handler(
			{},
			{
				env,
				callerContext: createMcpCallerContext({
					source: { kind: 'mcp-oauth' },
					baseUrl: 'https://example.com',
				}),
			},
		),
	).rejects.toThrow(/Authenticated MCP user/)
	// Free include is 2,000 unique worker-days; 2,005 units → 5 past-include.
	seedAttributionUnits({
		sqlite,
		stableUserId,
		day,
		packageId: 'pkg-alpha',
		meter: 'unique_worker_days',
		units: 2_005,
	})

	const result = await usageByPackageGetCapability.handler(
		{},
		{
			env,
			callerContext: callerContext(stableUserId),
		},
	)

	expect(result.month).toBe(month)
	expect(result.totalCreditsMicroUsd).toBeGreaterThan(0)
	const alpha = result.rows.find((row) => row.packageId === 'pkg-alpha')
	expect(alpha).toMatchObject({
		name: 'Alpha Bot',
		href: `/@${username}/alpha-bot`,
		isAdHoc: false,
	})
	expect(alpha?.creditsMicroUsd).toBe(result.totalCreditsMicroUsd)
	expect(alpha?.share).toBe(1)
	expect(
		alpha?.meters.some(
			(meter) =>
				meter.meter === 'unique_worker_days' &&
				meter.label === 'Unique worker-days',
		),
	).toBe(true)
})

test('usageByPackageGet ranks packages and reports all meter units inside the include', async () => {
	const month = utcMonthKey(new Date())
	const { env, stableUserId, sqlite } = createAttributionEnv()
	const day = `${month}-01`
	const seed = (
		packageId: string,
		meter: CreditAttributionMeter,
		units: number,
	) =>
		seedAttributionUnits({ sqlite, stableUserId, day, packageId, meter, units })

	seed('pkg-alpha', 'unique_worker_days', 10)
	seed('pkg-alpha', 'durable_object_rows_read', 300)
	seed('pkg-alpha', 'customer_code_cpu_ms', 250)
	seed('pkg-beta', 'unique_worker_days', 20)
	seed('pkg-beta', 'durable_object_rows_read', 100)
	seed('', 'unique_worker_days', 2)

	const context = { env, callerContext: callerContext(stableUserId) }
	const result = await usageByPackageGetCapability.handler({}, context)
	expect(result.totalCreditsMicroUsd).toBe(0)
	expect(result.rows.map((row) => row.packageId)).toEqual([
		'pkg-beta',
		'pkg-alpha',
		'',
	])
	expect(result.rows[1]).toMatchObject({
		name: 'Alpha Bot',
		creditsMicroUsd: 0,
		share: 0,
		meters: [
			{ meter: 'unique_worker_days', units: 10, creditsMicroUsd: 0 },
			{ meter: 'durable_object_rows_read', units: 300, creditsMicroUsd: 0 },
			{ meter: 'customer_code_cpu_ms', units: 250, creditsMicroUsd: 0 },
		],
	})
	expect(result.rows[2]?.meters).toMatchObject([
		{ meter: 'unique_worker_days', units: 2, creditsMicroUsd: 0 },
	])
	const sliced = await usageByPackageGetCapability.handler(
		{ packageId: 'pkg-alpha' },
		context,
	)
	expect(sliced.rows).toEqual([result.rows[1]])
})

test.each([
	{ meter: 'rows read', betaRows: 400, betaCpu: 100 },
	{ meter: 'CPU time', betaRows: 300, betaCpu: 500 },
])(
	'usageByPackageGet breaks included-usage ties by $meter',
	async ({ betaRows, betaCpu }) => {
		const { env, stableUserId, sqlite } = createAttributionEnv()
		const day = `${utcMonthKey(new Date())}-01`
		for (const { packageId, rows, cpu } of [
			{ packageId: 'pkg-alpha', rows: 300, cpu: 250 },
			{ packageId: 'pkg-beta', rows: betaRows, cpu: betaCpu },
		]) {
			for (const [meter, units] of [
				['unique_worker_days', 10],
				['durable_object_rows_read', rows],
				['customer_code_cpu_ms', cpu],
			] as const) {
				seedAttributionUnits({
					sqlite,
					stableUserId,
					day,
					packageId,
					meter,
					units,
				})
			}
		}

		const result = await usageByPackageGetCapability.handler(
			{},
			{ env, callerContext: callerContext(stableUserId) },
		)
		expect(result.rows).toMatchObject([
			{ packageId: 'pkg-beta', creditsMicroUsd: 0 },
			{ packageId: 'pkg-alpha', creditsMicroUsd: 0 },
		])
	},
)

test('usageByPackageGet includes combined anonymous and named visitor spend', async () => {
	const now = new Date()
	const day = utcDayKey(now)
	const { env, stableUserId, sqlite } = createAttributionEnv()
	const visitorOne = testStableUserIdFromEmail('visitor-one@example.com')
	const visitorTwo = testStableUserIdFromEmail('visitor-two@example.com')
	for (const [visitorId, visitorName] of [
		[visitorOne, 'visitor-one'],
		[visitorTwo, 'visitor-two'],
	] as const) {
		sqlite
			.prepare(
				`INSERT INTO users (username, email, password_hash, stable_user_id)
				 VALUES (?, ?, 'hash', ?)`,
			)
			.run(visitorName, `${visitorName}@example.com`, visitorId)
	}
	seedAttributionUnits({
		sqlite,
		stableUserId,
		day,
		packageId: 'pkg-alpha',
		meter: 'unique_worker_days',
		units: 2_005,
	})
	seedVisitorAttribution({
		sqlite,
		stableUserId,
		visitorUserId: visitorOne,
		meter: 'unique_worker_days',
		units: 30,
		day,
	})
	seedVisitorAttribution({
		sqlite,
		stableUserId,
		visitorUserId: visitorTwo,
		meter: 'unique_worker_days',
		units: 20,
		day,
	})
	seedVisitorAttribution({
		sqlite,
		stableUserId,
		visitorUserId: '',
		meter: 'unique_worker_days',
		units: 5,
		day,
	})
	seedVisitorAttribution({
		sqlite,
		stableUserId,
		visitorUserId: '',
		meter: 'durable_object_rows_read',
		units: 100,
		day: `${utcMonthKey(now)}-02`,
	})
	const result = await usageByPackageGetCapability.handler(
		{ packageId: 'pkg-alpha' },
		{ env, callerContext: callerContext(stableUserId) },
	)
	const alpha = result.rows[0]
	expect(alpha?.visitors?.map((visitor) => visitor.displayName)).toEqual([
		'visitor-one',
		'visitor-two',
		'Anonymous visitor',
	])
	expect(alpha?.visitorCount).toBe(3)
	expect(
		alpha?.visitors?.find(
			(visitor) => visitor.displayName === 'Anonymous visitor',
		)?.meters,
	).toHaveLength(2)
	expect(
		alpha?.visitors?.every((visitor) => visitor.creditsMicroUsd >= 0),
	).toBe(true)
})

test('usageByPackageGet packageId returns that package slice of the period', async () => {
	const now = new Date()
	const day = utcDayKey(now)
	const { env, stableUserId, sqlite } = createAttributionEnv()
	seedAttributionUnits({
		sqlite,
		stableUserId,
		day,
		packageId: 'pkg-alpha',
		meter: 'unique_worker_days',
		units: 2_005,
	})
	seedAttributionUnits({
		sqlite,
		stableUserId,
		day,
		packageId: 'pkg-other',
		meter: 'unique_worker_days',
		units: 10,
	})

	const full = await usageByPackageGetCapability.handler(
		{},
		{
			env,
			callerContext: callerContext(stableUserId),
		},
	)
	const filtered = await usageByPackageGetCapability.handler(
		{ packageId: 'pkg-alpha' },
		{
			env,
			callerContext: callerContext(stableUserId),
		},
	)
	const missing = await usageByPackageGetCapability.handler(
		{ packageId: 'pkg-missing' },
		{
			env,
			callerContext: callerContext(stableUserId),
		},
	)

	expect(filtered.month).toBe(full.month)
	expect(filtered.totalCreditsMicroUsd).toBe(full.totalCreditsMicroUsd)
	expect(filtered.rows).toHaveLength(1)
	expect(filtered.rows[0]?.packageId).toBe('pkg-alpha')
	expect(filtered.rows[0]?.name).toBe('Alpha Bot')
	expect(missing.rows).toHaveLength(1)
	expect(missing.rows[0]).toMatchObject({
		packageId: 'pkg-missing',
		creditsMicroUsd: 0,
		share: 0,
		isAdHoc: false,
	})

	const unspentOwned = await usageByPackageGetCapability.handler(
		{ packageId: 'pkg-alpha' },
		{
			env: createAttributionEnv().env,
			callerContext: callerContext(testStableUserIdFromEmail(email)),
		},
	)
	expect(unspentOwned.rows).toHaveLength(1)
	expect(unspentOwned.rows[0]).toEqual({
		packageId: 'pkg-alpha',
		name: 'Alpha Bot',
		href: `/@${username}/alpha-bot`,
		creditsMicroUsd: 0,
		share: 0,
		meters: [],
		cumulative: [],
		isAdHoc: false,
	})
})

test('usageByPackageGet on a team-bound connection attributes the team org packages', async () => {
	const { env, stableUserId, sqlite } = createAttributionEnv()
	const teamOrgId = 'c'.repeat(64)
	const teamSlug = 'usage-by-pkg-team'
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			 VALUES (?, ?, 'free', '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z')`,
		)
		.run(teamOrgId, teamSlug)
	sqlite
		.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
			 VALUES ('pkg-team', ?, 'Team Bot', 'team-bot', '', 'src-team')`,
		)
		.run(teamOrgId)
	seedAttributionUnits({
		sqlite,
		stableUserId: teamOrgId,
		day: utcDayKey(new Date()),
		packageId: 'pkg-team',
		meter: 'unique_worker_days',
		units: 2_005,
	})

	const result = await usageByPackageGetCapability.handler(
		{},
		{
			env,
			callerContext: createMcpCallerContext({
				source: { kind: 'mcp-oauth' },
				baseUrl: 'https://example.com',
				user: {
					userId: personIdFromStored(stableUserId),
					email,
					username,
					displayName: 'Usage By Package',
				},
				orgBinding: {
					org: { id: ownerIdFromStored(teamOrgId), slug: teamSlug },
					role: 'owner',
				},
			}),
		},
	)
	expect(result.totalCreditsMicroUsd).toBeGreaterThan(0)
	expect(result.rows.find((row) => row.packageId === 'pkg-team')).toMatchObject(
		{ name: 'Team Bot', href: `/@${teamSlug}/team-bot`, share: 1 },
	)
	expect(result.rows.some((row) => row.packageId === 'pkg-alpha')).toBe(false)
	const team = await resolveBackgroundMcpUser(env.APP_DB, teamOrgId)
	const background = createMcpCallerContext({
		baseUrl: 'https://example.com',
		executionOrigin: 'background',
		user: team,
		source: {
			kind: 'schedule',
			jobId: 'job-1',
			enablement: {
				id: 'enablement-1',
				enabler: { userId: personIdFromStored(stableUserId), username },
				role: 'owner',
			},
		},
	})
	const key = Symbol.for('kody.blankPersonalOrgIdFallback')
	const store = globalThis as Record<symbol, unknown>
	const previous = store[key]
	store[key] = false
	try {
		await expect(
			usageByPackageGetCapability.handler(
				{},
				{ env, callerContext: background },
			),
		).resolves.toEqual(result)
	} finally {
		store[key] = previous
	}
})
