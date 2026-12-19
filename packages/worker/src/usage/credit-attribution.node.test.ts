import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, onTestFinished, test, vi } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

const queryAnalyticsEngineSql = vi.fn()

vi.mock('./aggregate-rollups.ts', async (importOriginal) => {
	const original = (await importOriginal()) as Record<string, unknown>
	return {
		...original,
		queryAnalyticsEngineSql: (...args: Array<unknown>) =>
			queryAnalyticsEngineSql(...args),
	}
})

const {
	aggregateCreditAttributionDaily,
	buildCreditAttributionDailyQuery,
	buildPackageAppVisitorAttributionDailyQuery,
	loadPackageAppVisitorAttribution,
	selectPackageAppVisitorIds,
} = await import('./credit-attribution.ts')
const { normalizeCreditAttributionAutomationSource } =
	await import('#universal/credit-attribution.ts')

const migrationsDirectory = new URL('../../migrations/', import.meta.url)
const now = new Date('2026-10-22T12:00:00.000Z')

function createMigratedDb() {
	const sqlite = new DatabaseSync(':memory:')
	onTestFinished(() => sqlite.close())
	applyAllMigrations(sqlite, migrationsDirectory)
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

test('package app visitor limits rank credits and break ties by visitor id', () => {
	expect(
		selectPackageAppVisitorIds(
			[
				{ visitorId: 'visitor-b', creditsMicroUsd: 10 },
				{ visitorId: 'visitor-a', creditsMicroUsd: 10 },
				{ visitorId: 'visitor-c', creditsMicroUsd: 2 },
			],
			2,
		),
	).toEqual(['visitor-a', 'visitor-b'])
})

test('package app visitor name lookups only cover retained rows with bounded concurrency', async () => {
	const attributionRows = Array.from({ length: 501 }, (_, index) => ({
		day: '2026-10-01',
		package_id: 'pkg-1',
		visitor_user_id: `visitor-${String(index).padStart(3, '0')}`,
		meter: 'unique_worker_days',
		units: 1,
	}))
	const nameIds: Array<string> = []
	let activeLookups = 0
	let maxActiveLookups = 0
	const db = {
		prepare(sql: string) {
			return {
				bind(...args: Array<unknown>) {
					return {
						async all() {
							if (sql.includes('FROM package_app_visitor_attribution_daily')) {
								return { results: attributionRows }
							}
							nameIds.push(...(args as Array<string>))
							activeLookups += 1
							maxActiveLookups = Math.max(maxActiveLookups, activeLookups)
							await new Promise((resolve) => setTimeout(resolve, 0))
							activeLookups -= 1
							return { results: [] }
						},
					}
				},
			}
		},
	} as unknown as D1Database

	const result = await loadPackageAppVisitorAttribution({
		db,
		stableUserId: 'owner-1',
		month: '2026-10',
		dailyUnits: [
			{
				packageId: 'pkg-1',
				day: '2026-10-01',
				meter: 'unique_worker_days',
				units: 501,
			},
		],
		includes: [{ meter: 'unique_worker_days', include: 0 }],
	})

	expect(result.get('pkg-1')).toMatchObject({
		total: 501,
		truncated: true,
	})
	expect(result.get('pkg-1')?.rows).toHaveLength(500)
	expect(nameIds).toHaveLength(500)
	expect(nameIds).not.toContain('visitor-500')
	expect(maxActiveLookups).toBeLessThanOrEqual(4)
})

test('normalizeCreditAttributionAutomationSource maps empty and invalid to NULL', () => {
	expect(normalizeCreditAttributionAutomationSource('')).toBeNull()
	expect(normalizeCreditAttributionAutomationSource('   ')).toBeNull()
	expect(normalizeCreditAttributionAutomationSource(null)).toBeNull()
	expect(normalizeCreditAttributionAutomationSource(undefined)).toBeNull()
	expect(normalizeCreditAttributionAutomationSource('cron')).toBeNull()
	expect(normalizeCreditAttributionAutomationSource('webhook')).toBe('webhook')
	expect(normalizeCreditAttributionAutomationSource('schedule')).toBe(
		'schedule',
	)
	expect(normalizeCreditAttributionAutomationSource('email')).toBe('email')
	expect(normalizeCreditAttributionAutomationSource('event')).toBe('event')
})

test('hourly reconciliation seeks by day, pages tied keys, avoids unchanged writes and incorporates late changes', async () => {
	const { sqlite } = createMigratedDb()
	const queries: Array<string> = []
	const db = createD1FromSqlite(sqlite, { queries, maxBindings: 100 })
	const batch = vi.spyOn(db, 'batch')
	const id = 'owner'
	sqlite
		.prepare(
			`INSERT INTO orgs (id,slug,plan,created_at,updated_at) VALUES (?,?,'free',?,?)`,
		)
		.run(id, id, now.toISOString(), now.toISOString())
	const env = {
		APP_DB: db,
		USAGE_EVENTS: {} as AnalyticsEngineDataset,
		CLOUDFLARE_ACCOUNT_ID: 'account',
		CLOUDFLARE_API_TOKEN: 'fixture',
	}
	const rows = Array.from({ length: 502 }, (_, i) => ({
		user_id: id,
		day: '2026-10-01',
		package_id: 'package-' + i,
		visitor_user_id: 'reader',
		visitor_profile_id: 'profile',
		billed_org_id: 'payer',
		event_type: 'dynamic_worker_day',
		units: 3,
	}))
	const run = <T extends (typeof rows)[number]>(
		offset: number,
		feed: Array<T>,
	) => {
		queryAnalyticsEngineSql
			.mockResolvedValueOnce(feed)
			.mockResolvedValueOnce(feed)
		return aggregateCreditAttributionDaily(
			env,
			new Date(now.getTime() + offset * 3_600_000),
		)
	}
	await run(0, rows)
	const tables = [
		'usage_attribution_daily',
		'package_app_visitor_attribution_daily',
	]
	for (const table of tables) {
		expect(sqlite.prepare('SELECT COUNT(*) AS n FROM ' + table).get()).toEqual({
			n: 502,
		})
		const query = queries.find(
			(q) => q.includes('FROM ' + table) && q.includes('ORDER BY'),
		)!
		const plan = sqlite
			.prepare('EXPLAIN QUERY PLAN ' + query)
			.all(...Array(query.match(/\?/g)!.length).fill(''))
			.map((r) => r['detail'])
			.join()
		expect(plan).toContain('USING COVERING INDEX')
		expect(plan).not.toContain('TEMP B-TREE')
	}
	const changes = () =>
		sqlite.prepare('SELECT total_changes() AS n').get()?.['n']
	const first = changes()
	await run(1, rows)
	expect(changes()).toBe(first)
	await run(2, [])
	expect(changes()).toBe(first)
	const latest = [
		{ ...rows[10]!, units: 7, automation_source: 'schedule' },
		rows[350]!,
	]
	await run(3, latest)
	for (const table of tables) {
		const kept = sqlite
			.prepare(
				'SELECT package_id,units,updated_at FROM ' +
					table +
					' ORDER BY package_id',
			)
			.all()
		expect(kept).toEqual([
			{
				package_id: 'package-10',
				units: 7,
				updated_at: new Date(now.getTime() + 3 * 3_600_000).toISOString(),
			},
			{ package_id: 'package-350', units: 3, updated_at: now.toISOString() },
		])
	}
	await run(4, [{ ...latest[0]!, automation_source: 'event' }, latest[1]!])
	expect(
		sqlite
			.prepare(
				'SELECT automation_source FROM usage_attribution_daily WHERE package_id=?',
			)
			.get('package-10'),
	).toEqual({ automation_source: 'event' })
	sqlite
		.prepare('UPDATE orgs SET deleted_at=? WHERE id=?')
		.run(now.toISOString(), id)
	await run(5, rows)
	for (const table of tables)
		expect(sqlite.prepare('SELECT COUNT(*) AS n FROM ' + table).get()).toEqual({
			n: 0,
		})
	expect(Math.max(...batch.mock.calls.map(([items]) => items.length))).toBe(50)
})

test('aggregateCreditAttributionDaily writes a row when AE returns empty automation_source', async () => {
	const { sqlite, db } = createMigratedDb()
	const userId = ownerIdFromStored(
		testStableUserIdFromEmail('attribution-empty-source@example.com'),
	)
	const createdAt = '2026-10-01T00:00:00.000Z'
	sqlite
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id, created_at, updated_at)
			 VALUES ('attruser', 'attribution-empty-source@example.com', 'hash', ?, ?, ?)`,
		)
		.run(userId, createdAt, createdAt)
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			 VALUES (?, 'attruser', 'free', ?, ?)`,
		)
		.run(userId, createdAt, createdAt)

	// Prove the migrated CHECK still rejects empty string (the production bug).
	expect(() =>
		sqlite
			.prepare(
				`INSERT INTO usage_attribution_daily (
					user_id, day, package_id, meter, units, updated_at,
					actor_user_id, automation_source
				) VALUES (?, '2026-10-10', '', 'unique_worker_days', 1, ?, ?, '')`,
			)
			.run(userId, createdAt, userId),
	).toThrow(/CHECK constraint failed/i)

	queryAnalyticsEngineSql
		.mockResolvedValueOnce([
			{
				user_id: userId,
				day: '2026-10-15',
				package_id: 'pkg-1',
				event_type: 'dynamic_worker_day',
				actor_user_id: userId,
				automation_source: '',
				units: 3,
			},
		])
		.mockResolvedValueOnce([])

	const result = await aggregateCreditAttributionDaily(
		{
			APP_DB: db,
			USAGE_EVENTS: {} as AnalyticsEngineDataset,
			CLOUDFLARE_ACCOUNT_ID: 'account',
			CLOUDFLARE_API_TOKEN: 'token',
		},
		now,
	)

	expect(result).toMatchObject({ skipped: false, upserted: 1 })
	const row = sqlite
		.prepare(
			`SELECT user_id, day, package_id, meter, units, actor_user_id, automation_source
			 FROM usage_attribution_daily
			 WHERE user_id = ? AND day = '2026-10-15' AND package_id = 'pkg-1'`,
		)
		.get(userId) as {
		user_id: string
		day: string
		package_id: string
		meter: string
		units: number
		actor_user_id: string
		automation_source: string | null
	}
	expect(row).toMatchObject({
		user_id: userId,
		day: '2026-10-15',
		package_id: 'pkg-1',
		meter: 'unique_worker_days',
		units: 3,
		actor_user_id: userId,
		automation_source: null,
	})
})

test('visitor-only AE results do not delete existing credit attribution', async () => {
	const { sqlite, db } = createMigratedDb()
	const userId = ownerIdFromStored(
		testStableUserIdFromEmail('visitor-attribution@example.com'),
	)
	const createdAt = '2026-10-01T00:00:00.000Z'
	sqlite
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id, created_at, updated_at)
			 VALUES ('attruser', 'visitor-attribution@example.com', 'hash', ?, ?, ?)`,
		)
		.run(userId, createdAt, createdAt)
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			 VALUES (?, 'attruser', 'free', ?, ?)`,
		)
		.run(userId, createdAt, createdAt)
	sqlite
		.prepare(
			`INSERT INTO usage_attribution_daily (user_id, day, package_id, meter, units)
			 VALUES (?, '2026-10-15', 'pkg-1', 'unique_worker_days', 3)`,
		)
		.run(userId)

	queryAnalyticsEngineSql.mockResolvedValueOnce([]).mockResolvedValueOnce([
		{
			user_id: userId,
			day: '2026-10-15',
			package_id: 'pkg-1',
			visitor_user_id: '',
			event_type: 'dynamic_worker_day',
			units: 1,
		},
	])

	await aggregateCreditAttributionDaily(
		{
			APP_DB: db,
			USAGE_EVENTS: {} as AnalyticsEngineDataset,
			CLOUDFLARE_ACCOUNT_ID: 'account',
			CLOUDFLARE_API_TOKEN: 'token',
		},
		now,
	)

	const row = sqlite
		.prepare(
			`SELECT units FROM usage_attribution_daily
			 WHERE user_id = ? AND day = '2026-10-15' AND package_id = 'pkg-1'`,
		)
		.get(userId) as { units: number }
	expect(row.units).toBe(3)
})

test('a cross-org visit stays in the publisher Visitors list with no publisher credits for its metered work', async () => {
	const { sqlite, db } = createMigratedDb()
	const ownerId = ownerIdFromStored(
		testStableUserIdFromEmail('billed-owner@example.com'),
	)
	const visitorOrgId = ownerIdFromStored(
		testStableUserIdFromEmail('billed-visitor@example.com'),
	)
	const createdAt = '2026-10-01T00:00:00.000Z'
	for (const [id, name] of [
		[ownerId, 'billedowner'],
		[visitorOrgId, 'billedvisitor'],
	] as const) {
		sqlite
			.prepare(
				`INSERT INTO users (username, email, password_hash, stable_user_id, created_at, updated_at)
				 VALUES (?, ?, 'hash', ?, ?, ?)`,
			)
			.run(name, `${name}@example.com`, id, createdAt, createdAt)
		sqlite
			.prepare(
				`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
				 VALUES (?, ?, 'free', ?, ?)`,
			)
			.run(id, name, createdAt, createdAt)
	}
	queryAnalyticsEngineSql
		.mockResolvedValueOnce([
			{
				user_id: ownerId,
				day: '2026-10-15',
				package_id: 'pkg-1',
				event_type: 'dynamic_worker_day',
				actor_user_id: visitorOrgId,
				automation_source: '',
				units: 1,
			},
			{
				user_id: visitorOrgId,
				day: '2026-10-15',
				package_id: 'pkg-1',
				event_type: 'durable_object_rows_read',
				actor_user_id: visitorOrgId,
				automation_source: '',
				units: 40,
			},
		])
		.mockResolvedValueOnce([
			{
				user_id: ownerId,
				billed_org_id: '',
				day: '2026-10-15',
				package_id: 'pkg-1',
				visitor_user_id: visitorOrgId,
				event_type: 'dynamic_worker_day',
				units: 1,
			},
			{
				user_id: ownerId,
				billed_org_id: visitorOrgId,
				day: '2026-10-15',
				package_id: 'pkg-1',
				visitor_user_id: visitorOrgId,
				event_type: 'durable_object_rows_read',
				units: 40,
			},
		])
	await aggregateCreditAttributionDaily(
		{
			APP_DB: db,
			USAGE_EVENTS: {} as AnalyticsEngineDataset,
			CLOUDFLARE_ACCOUNT_ID: 'account',
			CLOUDFLARE_API_TOKEN: 'token',
		},
		now,
	)
	// The visiting org is the one charged for the rows it read.
	expect(
		sqlite
			.prepare(
				`SELECT user_id, meter, units FROM usage_attribution_daily
				 WHERE package_id = 'pkg-1' ORDER BY meter`,
			)
			.all(),
	).toEqual([
		{ user_id: visitorOrgId, meter: 'durable_object_rows_read', units: 40 },
		{ user_id: ownerId, meter: 'unique_worker_days', units: 1 },
	])
	// Both visitor rows stay under the publisher, the metered one tagged.
	expect(
		sqlite
			.prepare(
				`SELECT user_id, billed_org_id, meter FROM package_app_visitor_attribution_daily
				 ORDER BY meter`,
			)
			.all(),
	).toEqual([
		{
			user_id: ownerId,
			billed_org_id: visitorOrgId,
			meter: 'durable_object_rows_read',
		},
		{ user_id: ownerId, billed_org_id: '', meter: 'unique_worker_days' },
	])

	const visitors = await loadPackageAppVisitorAttribution({
		db,
		stableUserId: ownerId,
		month: '2026-10',
		dailyUnits: [
			{
				packageId: 'pkg-1',
				day: '2026-10-15',
				meter: 'unique_worker_days',
				units: 1,
			},
		],
		includes: [
			{ meter: 'unique_worker_days', include: 0 },
			{ meter: 'durable_object_rows_read', include: 0 },
		],
	})
	const [visitor] = visitors.get('pkg-1')?.rows ?? []
	expect(visitor).toMatchObject({
		displayName: 'billedvisitor',
		billedToVisitorOrg: true,
	})
	const rowsRead = visitor?.meters.find(
		(meter) => meter.meter === 'durable_object_rows_read',
	)
	expect(rowsRead).toEqual(
		expect.objectContaining({
			units: 40,
			creditsMicroUsd: 0,
			billedToVisitorOrg: true,
		}),
	)
	const workerDays = visitor?.meters.find(
		(meter) => meter.meter === 'unique_worker_days',
	)
	expect(workerDays?.billedToVisitorOrg).toBeUndefined()
	expect(visitor?.creditsMicroUsd).toBe(workerDays?.creditsMicroUsd)
})

test('package labels name own packages and shared apps in one round trip of depth', async () => {
	const { loadPackageAttributionLabels } =
		await import('./credit-attribution.ts')
	const { sqlite, db } = createMigratedDb()
	const createdAt = '2026-10-01T00:00:00.000Z'
	const insertOrg = sqlite.prepare(
		`INSERT INTO orgs (id, slug, plan, created_at, updated_at, deleted_at)
		 VALUES (?, ?, 'free', ?, ?, ?)`,
	)
	insertOrg.run('org-visitor', 'visitor', createdAt, createdAt, null)
	insertOrg.run('org-publisher', 'publisher', createdAt, createdAt, null)
	insertOrg.run('org-gone', 'gone', createdAt, createdAt, createdAt)
	const insertPackage = sqlite.prepare(
		`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, created_at, updated_at, deleted_at)
		 VALUES (?, ?, ?, ?, '', ?, ?, ?, ?)`,
	)
	const ownIds = Array.from(
		{ length: 120 },
		(_, index) => `pkg-own-${String(index).padStart(3, '0')}`,
	)
	for (const id of ownIds) {
		insertPackage.run(
			id,
			'org-visitor',
			`@visitor/${id}`,
			id,
			id,
			createdAt,
			createdAt,
			null,
		)
	}
	insertPackage.run(
		'pkg-shared',
		'org-publisher',
		'@publisher/tracker',
		'tracker',
		'src-shared',
		createdAt,
		createdAt,
		null,
	)
	insertPackage.run(
		'pkg-deleted',
		'org-visitor',
		'@visitor/old',
		'old',
		'src-deleted',
		createdAt,
		createdAt,
		createdAt,
	)
	insertPackage.run(
		'pkg-deleted-owner',
		'org-gone',
		'@gone/app',
		'app',
		'src-gone',
		createdAt,
		createdAt,
		null,
	)
	const started: Array<number> = []
	let inFlight = 0
	const tracked = {
		prepare(sql: string) {
			const statement = db.prepare(sql)
			return {
				bind: (...values: Array<unknown>) => {
					const bound = statement.bind(...values)
					return {
						async all() {
							started.push(inFlight++)
							await new Promise((resolve) => setTimeout(resolve, 1))
							inFlight -= 1
							return bound.all()
						},
					}
				},
			}
		},
	} as unknown as D1Database

	const labels = await loadPackageAttributionLabels({
		db: tracked,
		stableUserId: 'org-visitor',
		username: 'visitor',
		packageIds: [...ownIds, 'pkg-shared', 'pkg-deleted', 'pkg-deleted-owner'],
	})

	// Two chunks of package ids, both in flight at once.
	expect(started).toEqual([0, 1])
	expect(labels.names.get('pkg-own-000')).toBe('@visitor/pkg-own-000')
	expect(labels.names.get('pkg-own-119')).toBe('@visitor/pkg-own-119')
	expect(labels.hrefs.get('pkg-own-119')).toContain('visitor')
	expect(labels.names.get('pkg-shared')).toBe(
		'@publisher/tracker (app shared by @publisher)',
	)
	expect(labels.hrefs.get('pkg-shared')).toContain('publisher')
	expect(labels.names.has('pkg-deleted')).toBe(false)
	expect(labels.names.has('pkg-deleted-owner')).toBe(false)
	expect(labels.names.size).toBe(121)
})

test("an agent profile's visits stay under the person in Visitors and name the profile", async () => {
	const { sqlite, db } = createMigratedDb()
	const ownerId = ownerIdFromStored(
		testStableUserIdFromEmail('profile-owner@example.com'),
	)
	const visitorId = ownerIdFromStored(
		testStableUserIdFromEmail('profile-visitor@example.com'),
	)
	const createdAt = '2026-10-01T00:00:00.000Z'
	for (const [id, name] of [
		[ownerId, 'profileowner'],
		[visitorId, 'profilevisitor'],
	] as const) {
		sqlite
			.prepare(
				`INSERT INTO users (username, email, password_hash, stable_user_id, created_at, updated_at)
				 VALUES (?, ?, 'hash', ?, ?, ?)`,
			)
			.run(name, `${name}@example.com`, id, createdAt, createdAt)
		sqlite
			.prepare(
				`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
				 VALUES (?, ?, 'free', ?, ?)`,
			)
			.run(id, name, createdAt, createdAt)
	}
	// The profile lives in the visitor's org, not the publisher's.
	sqlite
		.prepare(
			`INSERT INTO profiles (
				id, org_id, acting_user_id, name, depth, created_by_user_id,
				created_at, updated_at
			) VALUES ('prf_research', ?, ?, 'Research bot', 1, ?, ?, ?)`,
		)
		.run(visitorId, visitorId, visitorId, createdAt, createdAt)
	const visitorRow = {
		user_id: ownerId,
		billed_org_id: '',
		day: '2026-10-15',
		package_id: 'pkg-1',
		visitor_user_id: visitorId,
		event_type: 'dynamic_worker_day',
	}
	const analytics = (profileUnits: number) => {
		queryAnalyticsEngineSql
			.mockResolvedValueOnce([
				{
					user_id: ownerId,
					day: '2026-10-15',
					package_id: 'pkg-1',
					event_type: 'dynamic_worker_day',
					actor_user_id: visitorId,
					automation_source: '',
					units: 1 + profileUnits,
				},
			])
			.mockResolvedValueOnce([
				{ ...visitorRow, visitor_profile_id: '', units: 1 },
				...(profileUnits
					? [
							{
								...visitorRow,
								visitor_profile_id: 'prf_research',
								units: profileUnits,
							},
							{
								...visitorRow,
								visitor_profile_id: 'prf_gone',
								units: profileUnits,
							},
						]
					: []),
			])
	}
	const env = {
		APP_DB: db,
		USAGE_EVENTS: {} as AnalyticsEngineDataset,
		CLOUDFLARE_ACCOUNT_ID: 'account',
		CLOUDFLARE_API_TOKEN: 'token',
	}
	const storedRows = () =>
		sqlite
			.prepare(
				`SELECT visitor_user_id, visitor_profile_id, units
				 FROM package_app_visitor_attribution_daily
				 ORDER BY visitor_profile_id`,
			)
			.all()
	analytics(2)
	await aggregateCreditAttributionDaily(env, now)
	const query = buildPackageAppVisitorAttributionDailyQuery('usage', {
		monthStart: '2026-10-01 00:00:00',
		nextMonthStart: '2026-11-01 00:00:00',
	})
	expect(query).toContain('blob17 AS visitor_profile_id')
	expect(query).toContain('visitor_user_id, visitor_profile_id, event_type')
	// One row per person and profile, all under the same person.
	expect(storedRows()).toEqual([
		{ visitor_user_id: visitorId, visitor_profile_id: '', units: 1 },
		{ visitor_user_id: visitorId, visitor_profile_id: 'prf_gone', units: 2 },
		{
			visitor_user_id: visitorId,
			visitor_profile_id: 'prf_research',
			units: 2,
		},
	])

	const visitors = await loadPackageAppVisitorAttribution({
		db,
		stableUserId: ownerId,
		month: '2026-10',
		dailyUnits: [
			{
				packageId: 'pkg-1',
				day: '2026-10-15',
				meter: 'unique_worker_days',
				units: 5,
			},
		],
		includes: [
			{ meter: 'unique_worker_days', include: 0 },
			{ meter: 'durable_object_rows_read', include: 0 },
		],
	})
	// Still one visitor: the person, with the profiles that acted for them.
	expect(visitors.get('pkg-1')).toMatchObject({ total: 1 })
	const [visitor] = visitors.get('pkg-1')?.rows ?? []
	expect(visitor).toMatchObject({
		displayName: 'profilevisitor',
		agentProfiles: ['Deleted profile', 'Research bot'],
	})
	expect(visitor?.meters).toEqual([
		expect.objectContaining({ meter: 'unique_worker_days', units: 5 }),
	])

	// A later recompute without the profile's units drops only those rows.
	analytics(0)
	await aggregateCreditAttributionDaily(env, now)
	expect(storedRows()).toEqual([
		{ visitor_user_id: visitorId, visitor_profile_id: '', units: 1 },
	])
})

test('both daily attribution queries select only customer traces and price their weighted CPU time', () => {
	for (const build of [
		buildCreditAttributionDailyQuery,
		buildPackageAppVisitorAttributionDailyQuery,
	]) {
		const query = build('usage', {
			monthStart: '2026-12-01 00:00:00',
			nextMonthStart: '2027-01-01 00:00:00',
		}).replaceAll(/\s+/g, ' ')
		const customer =
			"blob2 = 'dynamic_worker_cpu' AND blob6 IN ('sandbox', 'app_fetch', 'app_realtime')"
		expect(query).toContain(
			`if(${customer}, 'customer_code_cpu_ms', blob2) AS event_type`,
		)
		expect(query).toContain(`OR (${customer})`)
		expect(query).toContain("if(blob2 = 'dynamic_worker_cpu', double2,")
		expect(query).toContain(') * _sample_interval ) AS units')
	}
})

test('one package rollup preserves individual CPU shares for the hourly budget sync', async () => {
	const { sqlite, db } = createMigratedDb()
	sqlite
		.prepare(
			"INSERT INTO orgs (id, slug, plan, created_at, updated_at) VALUES ('team', 'team', 'pro', ?, ?)",
		)
		.run(now.toISOString(), now.toISOString())
	const base = {
		user_id: 'team',
		day: '2026-10-15',
		package_id: 'shared',
		event_type: 'customer_code_cpu_ms',
	}
	queryAnalyticsEngineSql
		.mockResolvedValueOnce([
			{ ...base, actor_user_id: 'alice', units: 90 },
			{ ...base, package_id: 'other', actor_user_id: 'alice', units: 10 },
			{ ...base, actor_user_id: 'bob', units: 50 },
			{ ...base, actor_user_id: '', automation_source: 'event', units: 60 },
		])
		.mockResolvedValueOnce([])
	const result = await aggregateCreditAttributionDaily(
		{
			APP_DB: db,
			USAGE_EVENTS: {} as AnalyticsEngineDataset,
			CLOUDFLARE_ACCOUNT_ID: 'account',
			CLOUDFLARE_API_TOKEN: 'token',
		},
		now,
	)
	expect(
		sqlite
			.prepare(
				'SELECT package_id, units, actor_user_id, automation_source FROM usage_attribution_daily ORDER BY package_id',
			)
			.all(),
	).toEqual([
		{
			package_id: 'other',
			units: 10,
			actor_user_id: 'alice',
			automation_source: null,
		},
		{
			package_id: 'shared',
			units: 200,
			actor_user_id: null,
			automation_source: null,
		},
	])
	if (result.skipped) throw new Error('expected attribution')
	expect(result.budgetUnitsByOrg.get('team')).toEqual([
		{
			day: base.day,
			hour: 0,
			meter: base.event_type,
			actorUserId: 'alice',
			automationSource: '',
			units: 100,
		},
		{
			day: base.day,
			hour: 0,
			meter: base.event_type,
			actorUserId: 'bob',
			automationSource: '',
			units: 50,
		},
		{
			day: base.day,
			hour: 0,
			meter: base.event_type,
			actorUserId: '',
			automationSource: 'event',
			units: 60,
		},
	])
})

test('visitor shares carry microdollar remainders and leave externally billed and non-app CPU alone', async () => {
	const { sqlite, db } = createMigratedDb()
	const meter = 'customer_code_cpu_ms'
	const insert =
		sqlite.prepare(`INSERT INTO package_app_visitor_attribution_daily
		(user_id, day, package_id, visitor_user_id, meter, units, billed_org_id)
		VALUES ('team','2026-10-15','shared',?,?,?,?)`)
	for (const id of ['bob', 'alice']) insert.run(id, meter, 25, '')
	insert.run('outside', meter, 25, 'external')
	const load = async (units: number) => {
		const result = await loadPackageAppVisitorAttribution({
			db,
			stableUserId: 'team',
			month: '2026-10',
			dailyUnits: [{ day: '2026-10-15', packageId: 'shared', meter, units }],
			includes: [{ meter, include: 25 }],
		})
		const visitors = result.get('shared')!.rows
		expect(visitors.find((v) => v.billedToVisitorOrg)?.creditsMicroUsd).toBe(0)
		return visitors.reduce((sum, v) => sum + v.creditsMicroUsd, 0)
	}
	expect(await load(50)).toBe(1)
	// Only half of a 100 ms package total came from owner-billed visitors.
	expect(await load(100)).toBe(1)
})

test('past-include hours stay separate for budget replay and combine into one daily package row', async () => {
	const { sqlite, db } = createMigratedDb()
	sqlite
		.prepare(
			"INSERT INTO orgs (id,slug,plan,created_at,updated_at) VALUES ('team','team','pro',?,?)",
		)
		.run(now.toISOString(), now.toISOString())
	sqlite
		.prepare(`INSERT INTO credit_debit_progress(user_id,month,meter,accounted_units,updated_at)
		VALUES ('team','2026-10','customer_code_cpu_ms',1000000,?), ('other','2026-10','durable_object_rows_read',0,?), ('old','2026-09','unique_worker_days',10,?)`)
		.run(now.toISOString(), now.toISOString(), now.toISOString())
	const base = {
		user_id: 'team',
		day: '2026-10-15',
		package_id: 'shared',
		event_type: 'customer_code_cpu_ms',
		actor_user_id: 'bob',
	}
	queryAnalyticsEngineSql
		.mockClear()
		.mockResolvedValueOnce([
			{ ...base, budget_hour: 7, units: 1_000_000 },
			{ ...base, budget_hour: 9, units: 100 },
			{ ...base, budget_hour: 9, package_id: 'other', units: 50 },
		])
		.mockResolvedValueOnce([])
	const result = await aggregateCreditAttributionDaily(
		{
			APP_DB: db,
			USAGE_EVENTS: {} as AnalyticsEngineDataset,
			CLOUDFLARE_ACCOUNT_ID: 'account',
			CLOUDFLARE_API_TOKEN: 'fixture',
		},
		now,
	)
	if (result.skipped) throw new Error('expected attribution')
	expect(queryAnalyticsEngineSql).toHaveBeenCalledTimes(2)
	const sql = queryAnalyticsEngineSql.mock.calls[0]![0].query
	expect(sql).toContain(
		"if((blob2 = 'dynamic_worker_cpu' AND blob1 IN ('team')), toHour(timestamp), 0) AS budget_hour",
	)
	expect(sql).toContain(
		'GROUP BY user_id, day, package_id, event_type, actor_user_id, automation_source, budget_hour',
	)
	expect(result.budgetUnitsByOrg.get('team')).toMatchObject([
		{ hour: 7, actorUserId: 'bob', units: 1_000_000 },
		{ hour: 9, actorUserId: 'bob', units: 150 },
	])
	expect(
		sqlite
			.prepare(
				"SELECT units,actor_user_id FROM usage_attribution_daily WHERE package_id='shared'",
			)
			.all(),
	).toEqual([{ units: 1_000_100, actor_user_id: 'bob' }])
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
		const sql = buildCreditAttributionDailyQuery(
			'kody_usage_events',
			bounds,
			progress,
		)
		expect(sql).toContain('toHour(timestamp) AS budget_hour')
		expect(sql).not.toContain('blob1 IN')
	}
})
