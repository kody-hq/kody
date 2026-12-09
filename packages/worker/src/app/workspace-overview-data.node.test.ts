import { expect, test } from 'vitest'
import { createMigratedDb } from '#worker/test-support/account-export.ts'
import { buildPackageJobId } from '#worker/jobs/package-job-id.ts'
import { listProfileRepositories } from '#worker/community/profile-service.ts'
import { loadOverviewUpcomingJobs } from './workspace-overview-data.ts'

const ownerId = 'org-large'
const now = new Date('2026-11-30T12:00:00.000Z')

function insertJob(
	sqlite: ReturnType<typeof createMigratedDb>['sqlite'],
	input: {
		name: string
		nextRunAt: string
		enabled?: boolean
		killSwitch?: boolean
		expiresAt?: string | null
	},
) {
	const id = buildPackageJobId('pkg-1', input.name)
	sqlite
		.prepare(
			`INSERT INTO jobs (
				id, user_id, name, source_id, storage_id, schedule_json, timezone,
				enabled, kill_switch_enabled, caller_context_json, created_at,
				updated_at, next_run_at, expires_at
			) VALUES (?, ?, ?, 'src-1', ?, '{"type":"interval","every":"1h"}', 'UTC',
				?, ?, '{}', '2026-11-01', '2026-11-01', ?, ?)`,
		)
		.run(
			id,
			ownerId,
			input.name,
			`job:${id}`,
			input.enabled === false ? 0 : 1,
			input.killSwitch ? 1 : 0,
			input.nextRunAt,
			input.expiresAt ?? null,
		)
}

test('upcoming jobs are the next runnable ones, filtered and limited in SQL', async () => {
	const queries: Array<string> = []
	const { sqlite, db } = createMigratedDb({
		onQuery: (query) => queries.push(query),
	})
	for (let index = 0; index < 8; index += 1) {
		insertJob(sqlite, {
			name: `job-${index}`,
			nextRunAt: `2026-12-0${index + 1}T00:00:00.000Z`,
		})
	}
	insertJob(sqlite, {
		name: 'paused',
		nextRunAt: '2026-11-30T13:00:00.000Z',
		enabled: false,
	})
	insertJob(sqlite, {
		name: 'stopped',
		nextRunAt: '2026-11-30T13:00:00.000Z',
		killSwitch: true,
	})
	insertJob(sqlite, {
		name: 'expired',
		nextRunAt: '2026-11-30T13:00:00.000Z',
		expiresAt: '2026-11-30T11:00:00.000Z',
	})
	const jobs = await loadOverviewUpcomingJobs({
		env: { APP_DB: db } as unknown as Env,
		userId: ownerId as never,
		now,
	})
	expect(jobs.map((job) => job.name)).toEqual([
		'job-0',
		'job-1',
		'job-2',
		'job-3',
	])
	expect(jobs[0]).toEqual({
		id: buildPackageJobId('pkg-1', 'job-0'),
		name: 'job-0',
		dueNow: false,
		nextRunAt: '2026-12-01T00:00:00.000Z',
		scheduleSummary: expect.any(String),
	})
	const jobQueries = queries.filter((query) => query.includes('FROM jobs'))
	expect(jobQueries).toHaveLength(1)
	expect(jobQueries[0]).toContain('LIMIT ?')
})

test('a job-scoped reader sees readable jobs due after unreadable ones', async () => {
	const { sqlite, db } = createMigratedDb()
	for (let index = 0; index < 5; index += 1) {
		insertJob(sqlite, {
			name: `hidden-${index}`,
			nextRunAt: `2026-12-0${index + 1}T00:00:00.000Z`,
		})
	}
	insertJob(sqlite, { name: 'readable', nextRunAt: '2026-12-09T00:00:00.000Z' })
	const jobs = await loadOverviewUpcomingJobs({
		env: { APP_DB: db } as unknown as Env,
		userId: ownerId as never,
		now,
		visibleJobIds: new Set([buildPackageJobId('pkg-1', 'readable')]),
	})
	expect(jobs.map((job) => job.name)).toEqual(['readable'])
})

test('a repositories cap keeps the newest packages and repos together', async () => {
	const { sqlite, db } = createMigratedDb()
	const insertPackage = sqlite.prepare(
		`INSERT INTO saved_packages (
			id, user_id, name, kody_id, description, tags_json, source_id,
			has_app, hidden, is_private, created_at, updated_at
		) VALUES (?, ?, ?, ?, '', '[]', ?, 0, 0, 1, ?, ?)`,
	)
	for (let index = 0; index < 120; index += 1) {
		const at = new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString()
		insertPackage.run(
			`pkg-${index}`,
			ownerId,
			`pkg-${index}`,
			`pkg-${index}`,
			`src-${index}`,
			at,
			at,
		)
	}
	const repositories = await listProfileRepositories({
		env: { APP_DB: db } as unknown as Env,
		ownerStableUserId: ownerId,
		ownerUsername: 'large',
		limit: 5,
		includePrivate: true,
	})
	expect(repositories.map((item) => item.kodyId)).toEqual([
		'pkg-119',
		'pkg-118',
		'pkg-117',
		'pkg-116',
		'pkg-115',
	])
})
