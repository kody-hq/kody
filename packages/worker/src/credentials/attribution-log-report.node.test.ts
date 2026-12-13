import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { readAttributionLogReport } from './attribution-log-report.ts'
import { scheduleUnboundUseRefusal } from './attribution-log.ts'
import { readReportedCaller, type ReportedCaller } from './reported-caller.ts'

const scheduled = vi.hoisted(() => [] as Array<Promise<unknown>>)

vi.mock('cloudflare:workers', () => ({
	waitUntil: (promise: Promise<unknown>) => {
		scheduled.push(promise)
	},
}))

vi.mock('./reported-caller.ts', () => ({
	readReportedCaller: vi.fn(),
}))

function makeDb({ migrate = true } = {}) {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0281-credential-attribution-log.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	const migrateCallers = () =>
		sqlite.exec(
			readFileSync(
				new URL(
					'../../migrations/0379-credential-attribution-reported-caller.sql',
					import.meta.url,
				),
				'utf8',
			),
		)
	if (migrate) migrateCallers()
	const insert = sqlite.prepare(
		`INSERT INTO credential_attribution_log (day, owner_id, credential_id, kind, surface, pattern, run_package_id, bound_package_id, credential_name, first_seen_at, last_seen_at, observations)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'secret-name', ?, ?, ?)
		 ON CONFLICT (day, owner_id, credential_id, kind, surface, pattern, run_package_id, bound_package_id, changed_intrinsics)
		 DO UPDATE SET observations = credential_attribution_log.observations + excluded.observations`,
	)
	const add = (
		day: string,
		owner: string,
		kind: string,
		runPackageId: string,
		observations: number,
	) =>
		insert.run(
			day,
			owner,
			`credential-${owner}`,
			kind,
			'hosted',
			'shared_fetch',
			runPackageId,
			'',
			`${day}T01:00:00Z`,
			`${day}T02:00:00Z`,
			observations,
		)
	const db = {
		prepare: (sql: string) => ({
			bind: (...values: Array<string | number>) => ({
				all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
			}),
		}),
	} as unknown as D1Database
	return { db, add, migrateCallers, sqlite }
}

const now = new Date('2026-11-16T12:00:00Z')

test('keeps both timestamp bounds when caller reports resolve out of order before the flush', async () => {
	const { sqlite } = makeDb()
	const env = { APP_DB: createD1FromSqlite(sqlite) }
	const caller = {
		moduleSpecifier: 'caller.js',
		packageRevision: 'revision',
		declaredKeyMatch: true,
	}
	const earlierReport = Promise.withResolvers<ReportedCaller>()
	vi.mocked(readReportedCaller)
		.mockReturnValueOnce(earlierReport.promise)
		.mockResolvedValueOnce(caller)
	const firstSeen = '2026-11-16T10:00:00.000Z'
	const lastSeen = '2026-11-16T12:00:00.000Z'
	for (const observedAt of [firstSeen, lastSeen]) {
		scheduleUnboundUseRefusal({
			env,
			refusal: {
				ownerId: 'owner',
				credentialId: 'credential',
				credentialName: 'credential-name',
				credentialKey: 'credential-key',
				surface: 'hosted',
				pattern: 'shared_fetch',
				runPackageId: 'package',
			},
			now: observedAt,
			flushDelayMs: 0,
		})
	}
	await scheduled[1]
	earlierReport.resolve(caller)
	await Promise.all(scheduled.splice(0))

	for (const table of [
		'credential_attribution_log',
		'credential_attribution_callers',
	]) {
		expect(
			sqlite
				.prepare(
					`SELECT first_seen_at, last_seen_at, observations FROM ${table}`,
				)
				.all(),
		).toEqual([
			{ first_seen_at: firstSeen, last_seen_at: lastSeen, observations: 2 },
		])
	}
})

test('reports counts by kind and by package for the days asked for, without names or owner ids', async () => {
	const { db, add } = makeDb()
	add('2026-11-16', 'one', 'run_package_unbound', 'package-a', 3)
	add('2026-11-16', 'two', 'run_package_unbound', 'package-a', 2)
	add('2026-11-15', 'one', 'ad_hoc', '', 4)
	add('2026-11-10', 'one', 'ad_hoc', '', 9)
	const report = await readAttributionLogReport({ db, days: 2, now })
	expect(report.sinceDay).toBe('2026-11-15')
	expect(report.totals).toEqual([
		{
			kind: 'ad_hoc',
			surface: 'hosted',
			pattern: 'shared_fetch',
			rows: 1,
			observations: 4,
			owners: 1,
			credentials: 1,
		},
		{
			kind: 'run_package_unbound',
			surface: 'hosted',
			pattern: 'shared_fetch',
			rows: 2,
			observations: 5,
			owners: 2,
			credentials: 2,
		},
	])
	expect(report.packages[0]).toEqual({
		kind: 'run_package_unbound',
		surface: 'hosted',
		pattern: 'shared_fetch',
		runPackageId: 'package-a',
		boundPackageId: '',
		changedIntrinsics: '',
		reportedCallerModule: null,
		reportedCallerRevision: null,
		reportedCallerDeclaredKeyMatch: null,
		observations: 5,
		owners: 2,
		credentials: 2,
		firstSeenAt: '2026-11-16T01:00:00Z',
		lastSeenAt: '2026-11-16T02:00:00Z',
	})
	expect(JSON.stringify(report)).not.toMatch(/secret-name|credential-one/)
})

test('a package filter keeps only rows that name one of the packages', async () => {
	const { db, add } = makeDb()
	add('2026-11-16', 'one', 'run_package_unbound', 'package-a', 3)
	add('2026-11-16', 'one', 'run_package_unbound', 'package-b', 7)
	const report = await readAttributionLogReport({
		db,
		days: 1,
		now,
		packageIds: ['package-b', 'package-c'],
	})
	expect(report.packages.map((row) => row.runPackageId)).toEqual(['package-b'])
	expect(report.totals[0]?.observations).toBe(7)
})

test('the additive migration keeps old writes and splits one rollup without counting it twice', async () => {
	const { db, add, migrateCallers, sqlite } = makeDb({ migrate: false })
	add('2026-11-16', 'one', 'listed_package_unbound', 'package-a', 2)
	migrateCallers()
	add('2026-11-16', 'one', 'listed_package_unbound', 'package-a', 12)
	const addCaller = sqlite.prepare(
		`INSERT INTO credential_attribution_callers
		 SELECT day, owner_id, credential_id, kind, surface, pattern, run_package_id,
			bound_package_id, changed_intrinsics, ?, ?, ?, first_seen_at, last_seen_at, ?
		 FROM credential_attribution_log`,
	)
	addCaller.run('caller.js', 'first', 1, 3)
	addCaller.run('caller.js', 'second', 0, 4)
	addCaller.run('other.js', 'first', -1, 2)
	addCaller.run('', '', -1, 1)
	const report = await readAttributionLogReport({
		db,
		days: 1,
		now,
		packageIds: ['package-a'],
	})
	expect(report.totals).toMatchObject([{ rows: 1, observations: 14 }])
	expect(report.packages).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				reportedCallerModule: 'caller.js',
				reportedCallerRevision: 'first',
				reportedCallerDeclaredKeyMatch: true,
				observations: 3,
			}),
			expect.objectContaining({
				reportedCallerModule: 'caller.js',
				reportedCallerRevision: 'second',
				reportedCallerDeclaredKeyMatch: false,
				observations: 4,
			}),
			expect.objectContaining({
				reportedCallerModule: 'other.js',
				reportedCallerRevision: 'first',
				reportedCallerDeclaredKeyMatch: null,
				observations: 2,
			}),
			expect.objectContaining({
				reportedCallerModule: null,
				reportedCallerRevision: null,
				reportedCallerDeclaredKeyMatch: null,
				observations: 5,
			}),
		]),
	)
	expect(report.packages).toHaveLength(4)
	sqlite.exec('DELETE FROM credential_attribution_log')
	expect(
		sqlite.prepare('SELECT * FROM credential_attribution_callers').all(),
	).toEqual([])
})
