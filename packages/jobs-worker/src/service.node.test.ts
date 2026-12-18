import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { createD1JobsStore } from '@kody-internal/shared/jobs/store.ts'
import { buildPackageJobId } from '@kody-internal/shared/jobs/package-job-id.ts'
import { DeadlineExceededError } from '@kody-internal/shared/with-deadline.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import type { JobsWorkerEnv } from './env.ts'
import { JobsService } from './service.ts'

function createJobsDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../migrations/', import.meta.url))
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

function insertJob(
	sqlite: DatabaseSync,
	input: { id: string; userId: string },
) {
	sqlite
		.prepare(
			`INSERT INTO jobs (
				id, user_id, name, source_id, storage_id, schedule_json, timezone,
				caller_context_json, created_at, updated_at, next_run_at
			) VALUES (?, ?, ?, 'src-1', ?, '{}', 'UTC', '{}', ?, ?, ?)`,
		)
		.run(
			input.id,
			input.userId,
			`name-${input.id}`,
			`job:${input.id}`,
			'2026-09-01T00:00:00.000Z',
			'2026-09-01T00:00:00.000Z',
			'2026-09-02T00:00:00.000Z',
		)
}

function createService(db: D1Database) {
	const env = { JOBS_DB: db } as unknown as JobsWorkerEnv
	return new JobsService({ props: {} } as never, env)
}

test('command search projects only live jobs belonging to the workspace and continues after ties', async () => {
	const { sqlite, db } = createJobsDb()
	try {
		const service = createService(db)
		for (let i = 0; i < 102; i++)
			insertJob(sqlite, {
				id: 'search-' + String(i).padStart(3, '0'),
				userId: 'workspace',
			})
		insertJob(sqlite, { id: 'foreign', userId: 'another' })
		sqlite.exec(
			"UPDATE jobs SET name='Shared name',params_json='{}'; UPDATE jobs SET deleted_at='2026-01-01' WHERE id='search-001'",
		)
		const page = await service.listJobSearchPage({
			userId: 'workspace',
			afterId: null,
		})
		expect(page.jobs).toHaveLength(100)
		expect(page.nextId).toBe('search-100')
		expect(page.jobs[0]).toEqual({
			id: 'search-000',
			name: 'Shared name',
			schedule: {},
			timezone: 'UTC',
			killSwitchEnabled: false,
			expiresAt: null,
		})
		expect(
			page.jobs.some((j) => j.id === 'search-001' || j.id === 'foreign'),
		).toBe(false)
		const next = await service.listJobSearchPage({
			userId: 'workspace',
			afterId: page.nextId,
		})
		expect(next.jobs.map((j) => j.id)).toEqual(['search-101'])
		expect(next.nextId).toBeNull()
	} finally {
		sqlite.close()
	}
})

function createRunNowService(runNow: () => Promise<unknown>) {
	const env = {
		JOB_MANAGER: {
			idFromName: (name: string) => name,
			get: () => ({ runNow }),
		},
	} as unknown as JobsWorkerEnv
	return new JobsService({ props: {} } as never, env)
}

test('runJobNow returns a job result after the ordinary Durable Object deadline', async () => {
	vi.useFakeTimers()
	try {
		const jobId = buildPackageJobId('package-1', 'nightly')
		const expected = { job: { id: jobId }, execution: { ok: true, logs: [] } }
		const service = createRunNowService(
			() =>
				new Promise((resolve) => setTimeout(() => resolve(expected), 180_000)),
		)
		const result = service.runJobNow({
			userId: ownerIdFromStored('org-jobs'),
			jobId,
		})
		const [outcome] = await Promise.all([
			result,
			vi.advanceTimersByTimeAsync(180_000),
		])
		expect(outcome).toEqual(expected)
	} finally {
		vi.useRealTimers()
	}
})

test('runJobNow rejects a hung manager RPC at its six-minute deadline', async () => {
	vi.useFakeTimers()
	try {
		const service = createRunNowService(() => new Promise(() => {}))
		const onRejected = vi.fn()
		const settled = service
			.runJobNow({
				userId: ownerIdFromStored('org-jobs'),
				jobId: buildPackageJobId('package-1', 'nightly'),
			})
			.catch(onRejected)
		await vi.advanceTimersByTimeAsync(359_999)
		expect(onRejected).not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(1)
		await settled
		expect(onRejected).toHaveBeenCalledExactlyOnceWith(
			expect.any(DeadlineExceededError),
		)
		expect(onRejected.mock.calls[0]?.[0]).toMatchObject({
			label: 'job_manager.run_now',
			timeoutMs: 360_000,
		})
	} finally {
		vi.useRealTimers()
	}
})

test('retrying a committed package job insert preserves the existing runtime state', async () => {
	const { sqlite, db } = createJobsDb()
	const store = createD1JobsStore(db)
	const userId = ownerIdFromStored('org-jobs')
	const jobId = buildPackageJobId('package-1', 'nightly')
	insertJob(sqlite, { id: jobId, userId })
	const row = await store.getJobById({ userId, jobId })
	if (!row) throw new Error('Expected the committed job.')
	const insert = {
		userId,
		job: { ...row.record, enabled: !row.record.enabled },
		callerContextJson: '{"attempt":2}',
	}
	await expect(store.insertJob(insert)).resolves.toBeUndefined()
	await expect(store.getJobById({ userId, jobId })).resolves.toEqual(row)
	await expect(
		store.insertJob({
			...insert,
			job: { ...insert.job, publishedCommit: 'different' },
		}),
	).rejects.toThrow('conflicts with an existing job')
})

test('listJobIdsForUser returns the user’s live job ids from the jobs D1 only', async () => {
	const { sqlite, db } = createJobsDb()
	for (const [id, userId] of [
		['job-1', 'user-aaa'],
		['job-2', 'user-aaa'],
		['job-3', 'user-bbb'],
	] as const) {
		insertJob(sqlite, { id, userId })
	}

	const service = createService(db)
	for (const [userId, jobIds] of [
		['user-aaa', ['job-1', 'job-2']],
		['user-bbb', ['job-3']],
		['user-none', []],
	] as const) {
		await expect(service.listJobIdsForUser({ userId })).resolves.toEqual(jobIds)
	}
})

test('soft-delete records each job enabled flag and restore puts it back', async () => {
	const { sqlite, db } = createJobsDb()
	insertJob(sqlite, { id: 'job-on', userId: ownerIdFromStored('org-jobs') })
	insertJob(sqlite, { id: 'job-off', userId: ownerIdFromStored('org-jobs') })
	sqlite.prepare(`UPDATE jobs SET enabled = 0 WHERE id = 'job-off'`).run()
	const store = createD1JobsStore(db)
	const deletedAt = '2026-10-01T12:00:00.000Z'
	expect(
		await store.softDeleteJobsForUser({
			userId: ownerIdFromStored('org-jobs'),
			deletedAt,
		}),
	).toBe(2)
	const tombstoned = sqlite
		.prepare(
			`SELECT id, enabled, enabled_before_soft_delete AS before
			 FROM jobs WHERE user_id = 'org-jobs' ORDER BY id`,
		)
		.all() as Array<{ id: string; enabled: number; before: number }>
	expect(tombstoned).toEqual([
		{ id: 'job-off', enabled: 0, before: 0 },
		{ id: 'job-on', enabled: 0, before: 1 },
	])
	expect(
		await store.softDeleteJobsForUser({
			userId: ownerIdFromStored('org-jobs'),
			deletedAt: '2026-10-02T00:00:00.000Z',
		}),
	).toBe(0)
	const stillOriginal = sqlite
		.prepare(
			`SELECT deleted_at, enabled_before_soft_delete AS before
			 FROM jobs WHERE id = 'job-on'`,
		)
		.get() as { deleted_at: string; before: number }
	expect(stillOriginal).toEqual({ deleted_at: deletedAt, before: 1 })
	expect(
		await store.restoreJobsForUser({
			userId: ownerIdFromStored('org-jobs'),
			deletedAt,
			restoredAt: '2026-10-03T00:00:00.000Z',
		}),
	).toBe(2)
	const restored = sqlite
		.prepare(
			`SELECT id, enabled, enabled_before_soft_delete AS before, deleted_at
			 FROM jobs WHERE user_id = 'org-jobs' ORDER BY id`,
		)
		.all() as Array<{
		id: string
		enabled: number
		before: number | null
		deleted_at: string | null
	}>
	expect(restored).toEqual([
		{ id: 'job-off', enabled: 0, before: null, deleted_at: null },
		{ id: 'job-on', enabled: 1, before: null, deleted_at: null },
	])
})

test('restore leaves a pre-column tombstone disabled', async () => {
	const { sqlite, db } = createJobsDb()
	insertJob(sqlite, {
		id: 'job-legacy',
		userId: ownerIdFromStored('org-legacy'),
	})
	const deletedAt = '2026-09-01T00:00:00.000Z'
	sqlite
		.prepare(
			`UPDATE jobs
			 SET deleted_at = ?, enabled = 0, enabled_before_soft_delete = NULL
			 WHERE id = 'job-legacy'`,
		)
		.run(deletedAt)
	const store = createD1JobsStore(db)
	expect(
		await store.restoreJobsForUser({
			userId: ownerIdFromStored('org-legacy'),
			deletedAt,
			restoredAt: '2026-09-02T00:00:00.000Z',
		}),
	).toBe(1)
	const row = sqlite
		.prepare(`SELECT enabled, deleted_at FROM jobs WHERE id = 'job-legacy'`)
		.get() as { enabled: number; deleted_at: string | null }
	expect(row).toEqual({ enabled: 0, deleted_at: null })
})

test('transferJobsOwner re-points live jobs and rewrites caller context', async () => {
	const { sqlite, db } = createJobsDb()
	insertJob(sqlite, { id: 'job-a', userId: 'org-from' })
	insertJob(sqlite, { id: 'job-b', userId: 'org-from' })
	insertJob(sqlite, { id: 'job-c', userId: 'org-from' })
	const service = createService(db)
	await expect(
		service.transferJobsOwner({
			fromUserId: 'org-from',
			toUserId: 'org-to',
			jobs: [
				{ jobId: 'job-a', callerContextJson: '{"to":"a"}' },
				{ jobId: 'job-b', callerContextJson: '{"to":"b"}' },
			],
			updatedAt: '2026-10-05T00:00:00.000Z',
		}),
	).resolves.toEqual({ transferred: 2 })
	expect(
		sqlite
			.prepare(
				'SELECT id, user_id, caller_context_json AS ctx FROM jobs ORDER BY id',
			)
			.all(),
	).toEqual([
		{ id: 'job-a', user_id: 'org-to', ctx: '{"to":"a"}' },
		{ id: 'job-b', user_id: 'org-to', ctx: '{"to":"b"}' },
		{ id: 'job-c', user_id: 'org-from', ctx: '{}' },
	])
})

test('transferJobsOwner refuses running or foreign jobs and moves nothing', async () => {
	const { sqlite, db } = createJobsDb()
	insertJob(sqlite, { id: 'job-a', userId: 'org-from' })
	insertJob(sqlite, { id: 'job-running', userId: 'org-from' })
	insertJob(sqlite, { id: 'job-foreign', userId: 'org-other' })
	sqlite
		.prepare(`UPDATE jobs SET claim_token = 'claim' WHERE id = 'job-running'`)
		.run()
	const service = createService(db)
	for (const jobId of ['job-running', 'job-foreign']) {
		await expect(
			service.transferJobsOwner({
				fromUserId: 'org-from',
				toUserId: 'org-to',
				jobs: [
					{ jobId: 'job-a', callerContextJson: '{}' },
					{ jobId, callerContextJson: '{}' },
				],
				updatedAt: '2026-10-05T00:00:00.000Z',
			}),
		).rejects.toThrow()
	}
	expect(
		sqlite.prepare(`SELECT user_id FROM jobs WHERE id = 'job-a'`).get(),
	).toEqual({ user_id: 'org-from' })
})

test('job rollback is replay-safe and cannot undo a newer transfer with the same context', async () => {
	const { sqlite, db } = createJobsDb()
	const service = createService(db)
	const updatedAt = '2026-10-05T00:00:00.000Z'
	const move = (transferId: string, jobId: string) =>
		service.transferJobsOwner({
			fromUserId: 'org-from',
			toUserId: 'org-to',
			transferId,
			updatedAt,
			jobs: [{ jobId, callerContextJson: '{"target":true}' }],
		})
	const rollback = (jobId: string) =>
		service.rollbackJobOwner({
			fromUserId: 'org-to',
			toUserId: 'org-from',
			transferId: 'first',
			jobId,
			previousContext: '{}',
			updatedAt,
		})
	insertJob(sqlite, { id: 'job-a', userId: 'org-from' })
	await move('first', 'job-a')
	insertJob(sqlite, { id: 'job-deleted', userId: 'org-from' })
	await move('first', 'job-deleted')
	await service.deleteJob({ userId: 'org-to', jobId: 'job-deleted' })
	const target = (await service.getJobById({
		userId: 'org-to',
		jobId: 'job-a',
	}))!
	await service.updateJob({
		userId: 'org-to',
		job: { ...target.record, enabled: false },
		callerContextJson: '{"editedByTarget":true}',
	})
	await rollback('job-a')
	await rollback('job-a')
	expect(
		await service.getJobById({ userId: 'org-from', jobId: 'job-a' }),
	).not.toBeNull()
	expect(
		await service.getJobById({ userId: 'org-from', jobId: 'job-a' }),
	).toMatchObject({
		callerContextJson: '{}',
		record: { enabled: false },
	})
	await move('second', 'job-a')
	await rollback('job-a')
	expect(
		await service.getJobById({ userId: 'org-to', jobId: 'job-a' }),
	).not.toBeNull()
	await expect(rollback('job-deleted')).resolves.toBeUndefined()
})

test('an abort fence survives blocked rollback and rejects late forward writes', async () => {
	const { sqlite, db } = createJobsDb()
	const service = createService(db)
	const transferId = 'aborted-transfer'
	const updatedAt = '2026-10-05T00:00:00.000Z'
	const move = (jobId: string) =>
		service.transferJobsOwner({
			fromUserId: 'org-from',
			toUserId: 'org-to',
			transferId,
			updatedAt,
			jobs: [{ jobId, callerContextJson: '{"target":true}' }],
		})
	const rollback = (jobId: string) =>
		service.rollbackJobOwner({
			fromUserId: 'org-to',
			toUserId: 'org-from',
			transferId,
			jobId,
			previousContext: '{}',
			updatedAt,
		})
	insertJob(sqlite, { id: 'running', userId: 'org-from' })
	insertJob(sqlite, { id: 'late', userId: 'org-from' })
	await move('running')
	sqlite.exec("UPDATE jobs SET claim_token = 'claim' WHERE id = 'running'")
	await expect(rollback('running')).rejects.toThrow(
		'Job changed during transfer rollback',
	)
	await expect(move('late')).rejects.toThrow('malformed JSON')
	expect(
		await service.getJobById({ userId: 'org-from', jobId: 'late' }),
	).not.toBeNull()
	sqlite.exec("UPDATE jobs SET claim_token = NULL WHERE id = 'running'")
	await rollback('running')
	await rollback('late')
	await expect(move('running')).rejects.toThrow('malformed JSON')
})

test('rollback restores jobs tombstoned by target org deletion but not unrelated tombstones', async () => {
	const { sqlite, db } = createJobsDb()
	const service = createService(db)
	const transferId = 'aborted-transfer'
	const updatedAt = '2026-10-05T00:00:00.000Z'
	insertJob(sqlite, { id: 'moving-on', userId: 'org-from' })
	insertJob(sqlite, { id: 'moving-off', userId: 'org-from' })
	insertJob(sqlite, { id: 'target-only', userId: 'org-to' })
	sqlite.exec("UPDATE jobs SET enabled = 0 WHERE id = 'moving-off'")
	await service.transferJobsOwner({
		fromUserId: 'org-from',
		toUserId: 'org-to',
		transferId,
		updatedAt,
		jobs: ['moving-on', 'moving-off'].map((jobId) => ({
			jobId,
			callerContextJson: '{"target":true}',
		})),
	})
	await service.softDeleteJobsForUser({
		userId: 'org-to',
		deletedAt: updatedAt,
	})
	for (const jobId of ['moving-on', 'moving-off', 'target-only']) {
		await service.rollbackJobOwner({
			fromUserId: 'org-to',
			toUserId: 'org-from',
			transferId,
			updatedAt,
			jobId,
			previousContext: '{}',
		})
	}
	for (const [jobId, enabled] of [
		['moving-on', true],
		['moving-off', false],
	] as const) {
		expect(
			await service.getJobById({ userId: 'org-from', jobId }),
		).toMatchObject({
			callerContextJson: '{}',
			record: { enabled },
		})
	}
	expect(
		sqlite
			.prepare("SELECT user_id, deleted_at FROM jobs WHERE id = 'target-only'")
			.get(),
	).toEqual({ user_id: 'org-to', deleted_at: updatedAt })
})

test('rollback of a tombstoned transfer job fences its expired claim but not an active claim', async () => {
	const { sqlite, db } = createJobsDb()
	const service = createService(db)
	const jobId = 'claimed-job'
	const transferId = 'aborted-transfer'
	const movedAt = '2026-10-05T00:00:00.000Z'
	insertJob(sqlite, { id: jobId, userId: 'org-from' })
	await service.transferJobsOwner({
		fromUserId: 'org-from',
		toUserId: 'org-to',
		transferId,
		updatedAt: movedAt,
		jobs: [{ jobId, callerContextJson: '{"target":true}' }],
	})
	const claim = { userId: 'org-to', jobId, claimToken: 'target-claim' }
	const claimed = await service.claimJob({
		...claim,
		nowMs: Date.parse(movedAt),
	})
	expect(claimed?.lease_expires_at).toBeTruthy()
	const expiresAt = claimed!.lease_expires_at!
	await service.softDeleteJobsForUser({ userId: 'org-to', deletedAt: movedAt })
	const rollback = (updatedAt: string) =>
		service.rollbackJobOwner({
			fromUserId: 'org-to',
			toUserId: 'org-from',
			transferId,
			jobId,
			previousContext: '{}',
			updatedAt,
		})
	await expect(
		rollback(new Date(Date.parse(expiresAt) - 1).toISOString()),
	).rejects.toThrow('Job changed during transfer rollback')
	expect(
		sqlite
			.prepare('SELECT user_id, deleted_at, claim_token FROM jobs WHERE id = ?')
			.get(jobId),
	).toEqual({
		user_id: 'org-to',
		deleted_at: movedAt,
		claim_token: 'target-claim',
	})

	await rollback(expiresAt)
	expect(await service.getJobById({ userId: 'org-from', jobId })).toMatchObject(
		{
			callerContextJson: '{}',
			claim_token: null,
			running_since: null,
			lease_expires_at: null,
			claimed_scheduled_for: null,
		},
	)
	await expect(
		service.renewClaimedJob({ ...claim, nowMs: Date.parse(expiresAt) }),
	).resolves.toBe(false)
	expect(
		await service.claimJob({
			userId: 'org-from',
			jobId,
			claimToken: 'source-claim',
			nowMs: Date.parse(expiresAt),
		}),
	).toMatchObject({
		claim_token: 'source-claim',
		claimed_scheduled_for: claimed!.claimed_scheduled_for,
	})
})

test('the jobs store saves a disabled reason only while the job is off', async () => {
	const { sqlite, db } = createJobsDb()
	const userId = ownerIdFromStored('org-reasons')
	insertJob(sqlite, { id: 'job-reason', userId })
	const store = createD1JobsStore(db)
	const row = await store.getJobById({ userId, jobId: 'job-reason' })
	if (!row) throw new Error('expected the seeded job')
	expect(row.record.disabledReason).toBeNull()

	await store.updateJob({
		userId,
		job: {
			...row.record,
			enabled: false,
			disabledReason: 'Paused for the migration.',
		},
		callerContextJson: row.callerContextJson,
	})
	expect(
		sqlite
			.prepare(`SELECT disabled_reason FROM jobs WHERE id = 'job-reason'`)
			.get(),
	).toEqual({ disabled_reason: 'Paused for the migration.' })
	const off = await store.getJobById({ userId, jobId: 'job-reason' })
	expect(off?.record.disabledReason).toBe('Paused for the migration.')

	// A job that is on never carries a stale reason.
	await store.updateJob({
		userId,
		job: { ...off!.record, enabled: true },
		callerContextJson: row.callerContextJson,
	})
	expect(
		sqlite
			.prepare(`SELECT disabled_reason FROM jobs WHERE id = 'job-reason'`)
			.get(),
	).toEqual({ disabled_reason: null })
})

test('an expired job turns off with the expiry saved as its disabled reason', async () => {
	const { sqlite, db } = createJobsDb()
	const userId = ownerIdFromStored('org-expiry')
	insertJob(sqlite, { id: 'job-expired', userId })
	sqlite
		.prepare(
			`UPDATE jobs SET enabled = 1, expires_at = '2026-09-03T00:00:00.000Z' WHERE id = 'job-expired'`,
		)
		.run()
	const store = createD1JobsStore(db)
	expect(
		await store.disableExpiredJobsForUser({
			userId,
			nowIso: '2026-09-04T00:00:00.000Z',
		}),
	).toBe(1)
	const row = await store.getJobById({ userId, jobId: 'job-expired' })
	expect(row?.record.enabled).toBe(false)
	expect(row?.record.disabledReason).toBe('The job passed its expiry time.')
})
