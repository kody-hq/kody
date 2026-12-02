import { expect, test, vi } from 'vitest'
import {
	createMigratedDb,
	insertTestUser,
} from '#worker/test-support/account-export.ts'
import { usageEventBlobIndexes } from './record-usage.ts'
import {
	backfillRecapMonthFromUsageRollups,
	buildRecapUsageActivityQuery,
	rebuildRecapMonthFromEvents,
	upsertRecapRollups,
} from './recap-rollups.ts'
import {
	recapCountColumns,
	type RecapMonthlyRollup,
} from './recap-rollups-build.ts'

const now = new Date('2026-12-15T12:00:00.000Z')

function seed() {
	const migrated = createMigratedDb()
	insertTestUser(migrated.sqlite, {
		id: 1,
		username: 'user-a',
		stableUserId: 'person-1',
	})
	migrated.sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			VALUES ('org-team', 'team', 'free', '2026-01-01', '2026-01-01'),
				('person-1', 'user-a', 'free', '2026-01-01', '2026-01-01')`,
		)
		.run()
	return migrated
}

function rollup(
	overrides: Partial<RecapMonthlyRollup> = {},
): RecapMonthlyRollup {
	return {
		subjectKind: 'org',
		subjectId: 'org-team',
		month: '2026-12',
		counts: Object.fromEntries(
			recapCountColumns.map((column) => [column, 0]),
		) as RecapMonthlyRollup['counts'],
		activeDays: 1,
		busiestDay: '2026-12-02',
		busiestDayEvents: 1,
		longestStreakDays: 1,
		top: null,
		...overrides,
	}
}

function rows(sqlite: ReturnType<typeof seed>['sqlite']) {
	return sqlite
		.prepare(
			`SELECT user_id, subject_kind, month, source, executes, searches,
				active_days, top_json
			FROM recap_monthly_rollups ORDER BY user_id, subject_kind, month`,
		)
		.all()
}

test('upsert is idempotent and keeps a person and their personal org apart', async () => {
	const { sqlite, db } = seed()
	const input = [
		rollup({ subjectKind: 'user', subjectId: 'person-1' }),
		rollup({ subjectKind: 'org', subjectId: 'person-1' }),
	]
	input[0]!.counts.executes = 4
	input[1]!.counts.executes = 6
	await upsertRecapRollups({ db, rollups: input, source: 'events', now })
	await upsertRecapRollups({ db, rollups: input, source: 'events', now })
	expect(rows(sqlite)).toEqual([
		expect.objectContaining({
			user_id: 'person-1',
			subject_kind: 'org',
			executes: 6,
		}),
		expect.objectContaining({
			user_id: 'person-1',
			subject_kind: 'user',
			executes: 4,
		}),
	])
})

test('recompute replaces counts instead of adding to them', async () => {
	const { sqlite, db } = seed()
	const first = rollup()
	first.counts.executes = 2
	await upsertRecapRollups({ db, rollups: [first], source: 'events', now })
	const second = rollup()
	second.counts.executes = 5
	await upsertRecapRollups({ db, rollups: [second], source: 'events', now })
	expect(rows(sqlite)).toEqual([
		expect.objectContaining({ executes: 5, source: 'events' }),
	])
})

test('a usage_rollups backfill never clobbers an events row', async () => {
	const { sqlite, db } = seed()
	const events = rollup()
	events.counts.executes = 7
	await upsertRecapRollups({ db, rollups: [events], source: 'events', now })
	sqlite
		.prepare(
			`INSERT INTO usage_rollups (user_id, metric, month, event_count)
			VALUES ('org-team', 'execute', '2026-12', 99)`,
		)
		.run()
	await backfillRecapMonthFromUsageRollups({ db, month: '2026-12', now })
	expect(rows(sqlite)).toEqual([
		expect.objectContaining({ executes: 7, source: 'events' }),
	])
})

test('usage_rollups backfill fills org counts only, leaves the rest NULL, and is idempotent', async () => {
	const { sqlite, db } = seed()
	const insert = sqlite.prepare(
		`INSERT INTO usage_rollups (user_id, metric, month, event_count)
		VALUES (?, ?, ?, ?)`,
	)
	insert.run('org-team', 'execute', '2025-06', 12)
	insert.run('org-team', 'job_run', '2025-06', 3)
	insert.run('org-team', 'outbound_fetch', '2025-06', 50)
	insert.run('person-1', 'execute', '2025-06', 1)
	insert.run('org-deleted', 'execute', '2025-06', 8)
	const first = await backfillRecapMonthFromUsageRollups({
		db,
		month: '2025-06',
		now,
	})
	const second = await backfillRecapMonthFromUsageRollups({
		db,
		month: '2025-06',
		now,
	})
	expect(first).toEqual({
		month: '2025-06',
		source: 'usage_rollups',
		users: 0,
		orgs: 2,
		rows: 2,
	})
	expect(second).toEqual(first)
	const stored = sqlite
		.prepare(`SELECT * FROM recap_monthly_rollups WHERE user_id = 'org-team'`)
		.get() as Record<string, unknown>
	expect(stored).toMatchObject({
		subject_kind: 'org',
		source: 'usage_rollups',
		executes: 12,
		job_runs: 3,
		package_runs: 0,
		searches: null,
		publishes: null,
		app_opens: null,
		credentials_connected: null,
		active_days: null,
		busiest_day: null,
		longest_streak_days: null,
		top_json: null,
	})
	const count = sqlite
		.prepare(`SELECT COUNT(*) AS n FROM recap_monthly_rollups`)
		.get() as { n: number }
	expect(count.n).toBe(2)
})

test('rebuild from events writes person and org rows and names only own packages', async () => {
	const { sqlite, db } = seed()
	sqlite
		.prepare(
			`INSERT INTO saved_packages (
				id, user_id, name, kody_id, description, source_id, created_at, updated_at
			) VALUES (
				'pkg-own', 'org-team', 'team-tool', 'team-tool', 'Team tool', 'source-1',
				'2026-01-01', '2026-01-01'
			)`,
		)
		.run()
	const replies = [
		[
			{
				org_id: 'org-team',
				actor_user_id: 'person-1',
				event_type: 'execute',
				entity_id: '',
				bucket: '2026-12-02 00:00:00',
				event_count: 3,
			},
			{
				org_id: 'org-team',
				actor_user_id: 'person-1',
				event_type: 'package_export',
				entity_id: 'pkg-own',
				bucket: '2026-12-03 00:00:00',
				event_count: 2,
			},
			{
				org_id: 'org-team',
				actor_user_id: 'person-1',
				event_type: 'package_export',
				entity_id: 'pkg-public',
				bucket: '2026-12-03 00:00:00',
				event_count: 4,
			},
			{
				org_id: 'org-gone',
				actor_user_id: 'person-1',
				event_type: 'execute',
				entity_id: '',
				bucket: '2026-12-03 00:00:00',
				event_count: 1,
			},
		],
		[
			{
				org_id: 'org-team',
				actor_user_id: 'person-1',
				event_type: 'search',
				entity_id: '',
				bucket: '2026-12-03 00:00:00',
				event_count: 5,
			},
		],
	]
	let call = 0
	const fetchMock = vi.fn(
		async () =>
			new Response(JSON.stringify({ data: replies[call++] ?? [] }), {
				status: 200,
			}),
	)
	vi.stubGlobal('fetch', fetchMock)
	try {
		const result = await rebuildRecapMonthFromEvents({
			env: {
				APP_DB: db,
				USAGE_EVENTS: { writeDataPoint() {} },
				RECAP_EVENTS: { writeDataPoint() {} },
				CLOUDFLARE_ACCOUNT_ID: 'account-1',
				CLOUDFLARE_API_TOKEN: 'token-1',
			},
			month: '2026-12',
			now,
		})
		expect(result).toEqual({
			month: '2026-12',
			source: 'events',
			users: 1,
			orgs: 1,
			rows: 2,
		})
	} finally {
		vi.unstubAllGlobals()
	}
	expect(fetchMock).toHaveBeenCalledTimes(2)
	const stored = rows(sqlite) as Array<Record<string, unknown>>
	expect(stored).toHaveLength(2)
	const org = stored.find((row) => row.subject_kind === 'org')!
	expect(org).toMatchObject({ executes: 3, searches: 5, active_days: 2 })
	expect(JSON.parse(String(org.top_json))).toEqual({
		packages: [{ name: 'team-tool', count: 2 }],
		integrations: [],
	})
	// The person row sums every org the person acted in that is still live.
	const person = stored.find((row) => row.subject_kind === 'user')!
	expect(person).toMatchObject({ user_id: 'person-1', executes: 4 })
})

test('upsert skips deleted subjects and team org ids posing as people', async () => {
	const { sqlite, db } = seed()
	await upsertRecapRollups({
		db,
		rollups: [
			rollup({ subjectKind: 'user', subjectId: 'org-team' }),
			rollup({ subjectKind: 'org', subjectId: 'org-gone' }),
			rollup({ subjectKind: 'user', subjectId: 'person-gone' }),
		],
		source: 'events',
		now,
	})
	expect(rows(sqlite)).toEqual([])
})

test('usage query reads columns from the usage event blob positions', () => {
	const blob = (field: keyof typeof usageEventBlobIndexes) =>
		`blob${usageEventBlobIndexes[field] + 1}`
	const query = buildRecapUsageActivityQuery('kody_usage_events', {
		start: '2026-12-01 00:00:00',
		end: '2027-01-01 00:00:00',
		grain: 'hour',
	})
	expect(query).toContain(`${blob('userId')} AS org_id`)
	expect(query).toContain(`${blob('actorUserId')} AS actor_user_id`)
	expect(query).toContain(`${blob('eventType')} AS event_type`)
	expect(query).toContain(
		`if(${blob('eventType')} = 'package_export', ${blob('entityId')}, '') AS entity_id`,
	)
})
