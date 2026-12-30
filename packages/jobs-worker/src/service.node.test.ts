import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { createD1JobsStore } from '@kody-internal/shared/jobs/store.ts'
import { buildPackageJobId } from '@kody-internal/shared/jobs/package-job-id.ts'
import { DeadlineExceededError } from '@kody-internal/shared/with-deadline.ts'
import assert from 'node:assert/strict'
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

test('job pages filter by exact package and grants before applying the limit and offset', async () => {
	const { sqlite, db } = createJobsDb()
	try {
		const userId = 'owner'
		for (const id of [
			'package-job:pkg-10:a',
			'package-job:pkg-1:b',
			'package-job:pkg-1:c',
			'package-job:pkg-1:d',
		])
			insertJob(sqlite, { id, userId })
		const rows = await createService(db).listScopedJobsForUser({
			userId,
			packageId: 'pkg-1',
			visibleJobIds: [
				'package-job:pkg-10:a',
				'package-job:pkg-1:c',
				'package-job:pkg-1:d',
			],
			offset: 1,
			limit: 1,
		})
		expect(rows.map((row) => row.id)).toEqual(['package-job:pkg-1:d'])
	} finally {
		sqlite.close()
	}
})

test('the previous origin can edit, refresh, transfer and remove jobs across a Jobs rollout', async () => {
	const { sqlite, db } = createJobsDb()
	try {
		const service = createService(db)
		const from = { userId: 'from', jobId: 'one' }
		const to = { userId: 'to', jobId: 'one' }
		const updatedAt = '2026-10-05T00:00:00.000Z'
		insertJob(sqlite, { id: from.jobId, userId: from.userId })
		const before = (await service.getJobById(from))!
		expect(
			await service.updateJob({
				userId: from.userId,
				job: { ...before.record, enabled: false },
				callerContextJson: '{}',
			}),
		).toBe(true)
		expect(
			await service.refreshPackageJobIdentity({
				...from,
				sourceId: 'source',
				publishedCommit: 'pin',
				callerContextJson: '{"from":true}',
				updatedAt,
			}),
		).toBe(true)
		const move = {
			fromUserId: from.userId,
			toUserId: to.userId,
			transferId: 'move',
			jobs: [{ jobId: from.jobId, callerContextJson: '{"to":true}' }],
			updatedAt,
		}
		await expect(
			service.transferJobsOwner({
				...move,
				jobs: [...move.jobs, { jobId: 'missing', callerContextJson: '{}' }],
			}),
		).rejects.toThrow(/live job/)
		expect(await service.getJobById(from)).toMatchObject({
			enabled: 0,
			published_commit: 'pin',
			callerContextJson: '{"from":true}',
		})
		expect(await service.transferJobsOwner(move)).toEqual({ transferred: 1 })
		expect(await service.getJobById(to)).toMatchObject({
			owner_transfer_id: 'move',
			callerContextJson: '{"to":true}',
		})
		await expect(service.deleteJob(from)).rejects.toThrow(/retry/i)
		expect(await service.deleteJob(to)).toBe(true)
		expect(await service.getJobById(to)).toBeNull()
	} finally {
		sqlite.close()
	}
})

test('a rejected edit from the previous origin throws before an ignored false can be audited', async () => {
	const { sqlite, db } = createJobsDb()
	try {
		const service = createService(db)
		const key = { userId: 'from', jobId: 'one' }
		insertJob(sqlite, { id: key.jobId, userId: key.userId })
		const before = (await service.getJobById(key))!
		sqlite.exec("UPDATE jobs SET deleting_at = '2026-10-01'")
		await expect(
			service.updateJob({
				userId: key.userId,
				job: { ...before.record, enabled: false },
				callerContextJson: '{}',
			}),
		).rejects.toThrow(/retry/i)
		expect(await service.getJobById(key)).toMatchObject({ enabled: 1 })
	} finally {
		sqlite.close()
	}
})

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

test('transferJobsOwnerIfCurrent re-points live jobs and rewrites caller context', async () => {
	const { sqlite, db } = createJobsDb()
	insertJob(sqlite, { id: 'job-a', userId: 'org-from' })
	insertJob(sqlite, { id: 'job-b', userId: 'org-from' })
	insertJob(sqlite, { id: 'job-c', userId: 'org-from' })
	const service = createService(db)
	await expect(
		service.transferJobsOwnerIfCurrent({
			fromUserId: 'org-from',
			toUserId: 'org-to',
			jobs: [
				{
					jobId: 'job-a',
					expectedCallerContextJson: '{}',
					callerContextJson: '{"to":"a"}',
				},
				{
					jobId: 'job-b',
					expectedCallerContextJson: '{}',
					callerContextJson: '{"to":"b"}',
				},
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

test('transferJobsOwnerIfCurrent refuses running or foreign jobs and moves nothing', async () => {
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
			service.transferJobsOwnerIfCurrent({
				fromUserId: 'org-from',
				toUserId: 'org-to',
				jobs: [
					{
						jobId: 'job-a',
						expectedCallerContextJson: '{}',
						callerContextJson: '{}',
					},
					{ jobId, expectedCallerContextJson: '{}', callerContextJson: '{}' },
				],
				updatedAt: '2026-10-05T00:00:00.000Z',
			}),
		).rejects.toThrow()
	}
	expect(
		sqlite.prepare(`SELECT user_id FROM jobs WHERE id = 'job-a'`).get(),
	).toEqual({ user_id: 'org-from' })
})

test.each(['forward', 'rollback'])(
	'job owner %s clears an expired claim even when scheduling stopped before the lease ended',
	async (direction) => {
		const { sqlite, db } = createJobsDb()
		const service = createService(db)
		const jobId = 'expired-job'
		const transferId = 'transfer'
		const started = '2026-10-05T00:00:00.000Z'
		const disabledAt = '2026-10-05T00:01:00.000Z'
		insertJob(sqlite, { id: jobId, userId: 'org-from' })
		sqlite
			.prepare('UPDATE jobs SET expires_at = ? WHERE id = ?')
			.run(disabledAt, jobId)
		const move = (updatedAt: string) =>
			service.transferJobsOwnerIfCurrent({
				fromUserId: 'org-from',
				toUserId: 'org-to',
				transferId,
				updatedAt,
				jobs: [
					{
						jobId,
						expectedCallerContextJson: '{}',
						callerContextJson: '{"target":true}',
					},
				],
			})
		const rollback = (updatedAt: string) =>
			service.rollbackJobOwner({
				fromUserId: 'org-to',
				toUserId: 'org-from',
				transferId,
				jobId,
				previousContext: '{}',
				updatedAt,
			})
		const forward = direction === 'forward'
		if (!forward) await move(started)
		const changeOwner = forward ? move : rollback
		const userId = forward ? 'org-from' : 'org-to'
		const claim = { userId, jobId, claimToken: 'lost-claim' }
		const claimed = await service.claimJob({
			...claim,
			expectedOwnerTransferId: forward ? null : transferId,
			nowMs: Date.parse(started),
		})
		const expiresAt = claimed!.lease_expires_at!
		expect(
			await service.disableExpiredJobsForUser({ userId, nowIso: disabledAt }),
		).toBe(1)
		await expect(
			changeOwner(new Date(Date.parse(expiresAt) - 1).toISOString()),
		).rejects.toThrow('retry')
		expect(await service.getJobById({ userId, jobId })).toMatchObject({
			claim_token: claim.claimToken,
			lease_expires_at: expiresAt,
			record: { enabled: false },
		})

		await changeOwner(expiresAt)
		const newOwner = forward ? 'org-to' : 'org-from'
		expect(await service.getJobById({ userId: newOwner, jobId })).toMatchObject(
			{
				claim_token: null,
				running_since: null,
				lease_expires_at: null,
				claimed_scheduled_for: null,
				callerContextJson: forward ? '{"target":true}' : '{}',
				record: {
					enabled: false,
					disabledReason: 'The job passed its expiry time.',
				},
			},
		)
		expect(
			await service.renewClaimedJob({ ...claim, nowMs: Date.parse(expiresAt) }),
		).toBe(false)
	},
)

test('the original owner must finish a runnable occurrence, even between retries', async () => {
	const { sqlite, db } = createJobsDb()
	const service = createService(db)
	const source = { userId: 'org-from', jobId: 'nightly' }
	const target = { ...source, userId: 'org-to' }
	insertJob(sqlite, { id: source.jobId, userId: source.userId })
	const claimed = await service.claimJob({
		...source,
		nowMs: Date.parse('2026-10-05T00:00:00.000Z'),
		claimToken: 'lost',
	})
	const slot = claimed!.claimed_scheduled_for!
	const expiry = claimed!.lease_expires_at!
	const move = (updatedAt: string) =>
		service.transferJobsOwnerIfCurrent({
			fromUserId: source.userId,
			toUserId: target.userId,
			updatedAt,
			jobs: [
				{
					jobId: source.jobId,
					expectedCallerContextJson: '{}',
					callerContextJson: '{}',
				},
			],
		})
	// The source RunLog may already hold a successful enablement for this slot.
	await expect(move(expiry)).rejects.toThrow('retry')
	const recovered = await service.claimJob({
		...source,
		claimToken: 'recovered',
		nowMs: Date.parse(expiry),
	})
	expect(recovered?.claimed_scheduled_for).toBe(slot)
	const retryAt = new Date(Date.parse(expiry) + 60_000).toISOString()
	// The retry write stamps updated_at from the jobs worker's clock.
	vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(expiry) })
	try {
		expect(
			await service.retryClaimedJob({
				...source,
				claimToken: 'recovered',
				nextRunAt: retryAt,
			}),
		).toBe(true)
	} finally {
		vi.useRealTimers()
	}
	await expect(move(retryAt)).rejects.toThrow('retry')
	const retry = await service.claimJob({
		...source,
		claimToken: 'retry',
		nowMs: Date.parse(retryAt),
	})
	expect(retry?.claimed_scheduled_for).toBe(slot)
	const nextRunAt = '2026-10-06T00:00:00.000Z'
	const finishedAt = '2026-10-05T00:12:00.000Z'
	expect(
		await service.finalizeClaimedJob({
			userId: source.userId,
			claimToken: 'retry',
			scheduledFor: slot,
			job: {
				...retry!.record,
				nextRunAt,
				updatedAt: finishedAt,
				lastRunAt: finishedAt,
				lastRunStatus: 'success',
			},
		}),
	).toBe(true)
	// A queued transfer can carry a timestamp older than the finalization.
	await move(retryAt)
	expect(await service.getJobById(target)).toMatchObject({
		enabled: 1,
		updated_at: finishedAt,
		last_run_at: finishedAt,
		next_run_at: nextRunAt,
		last_completed_scheduled_for: slot,
	})
	expect(
		await service.claimJob({
			...target,
			claimToken: 'too-early',
			nowMs: Date.parse(finishedAt),
		}),
	).toBeNull()
})

test('transfer before the expiry sweep retires the abandoned slot before re-enabling', async () => {
	const { sqlite, db } = createJobsDb()
	const service = createService(db)
	const jobId = 'expired-before-sweep'
	const target = { userId: 'org-to', jobId }
	insertJob(sqlite, { id: jobId, userId: 'org-from' })
	const scheduleJson = JSON.stringify({ type: 'interval', every: '1h' })
	sqlite
		.prepare(`UPDATE jobs SET schedule_json = ?, expires_at = ?,
		retry_scheduled_for = next_run_at, retry_count = 1`)
		.run(scheduleJson, '2026-10-05T00:01:00.000Z')
	const claimed = await service.claimJob({
		userId: 'org-from',
		jobId,
		claimToken: 'lost',
		nowMs: Date.parse('2026-10-05T00:00:00.000Z'),
	})
	const nowIso = claimed!.lease_expires_at!
	await service.transferJobsOwnerIfCurrent({
		fromUserId: 'org-from',
		toUserId: target.userId,
		updatedAt: nowIso,
		jobs: [{ jobId, expectedCallerContextJson: '{}', callerContextJson: '{}' }],
	})
	const moved = await service.getJobById(target)
	expect(moved).toMatchObject({
		enabled: 0,
		disabled_reason: 'The job passed its expiry time.',
		claim_token: null,
		retry_scheduled_for: null,
		retry_count: 0,
	})
	expect(
		await service.updateJobIfCurrent({
			expected: moved!,
			userId: target.userId,
			job: { ...moved!.record, expiresAt: null },
			callerContextJson: moved!.callerContextJson,
		}),
	).toBe(true)
	expect(
		await service.armJobForEnablement({
			...target,
			expectedCreatedAt: moved!.created_at,
			expectedUpdatedAt: nowIso,
			expectedNextRunAt: moved!.next_run_at,
			expectedDisabledReason: moved!.disabled_reason,
			expectedExpiresAt: null,
			expectedKillSwitchEnabled: false,
			scheduleJson,
			timezone: 'UTC',
			nowIso,
		}),
	).toBe(true)
	const next = new Date(Date.parse(nowIso) + 3_600_000)
	expect(
		await service.claimJob({
			...target,
			nowMs: next.valueOf(),
			claimToken: 'fresh',
		}),
	).toMatchObject({ claimed_scheduled_for: next.toISOString() })
})

test.each(['renewed', 're-enabled'])(
	'a job %s after preflight rolls back the entire ownership batch',
	async (change) => {
		const { sqlite, db } = createJobsDb()
		const userId = 'org-from'
		const jobId = 'claimed'
		insertJob(sqlite, { id: 'free', userId })
		insertJob(sqlite, { id: jobId, userId })
		const claimed = await createService(db).claimJob({
			userId,
			jobId,
			claimToken: 'renewed',
			nowMs: Date.parse('2026-10-05T00:00:00.000Z'),
		})
		const updatedAt = claimed!.lease_expires_at!
		sqlite.prepare('UPDATE jobs SET enabled = 0 WHERE id = ?').run(jobId)
		const renewed =
			change === 'renewed'
				? new Date(Date.parse(updatedAt) + 60_000).toISOString()
				: updatedAt
		const service = createService(
			createD1FromSqlite(sqlite, {
				onQueryRows: () => {
					sqlite
						.prepare(
							'UPDATE jobs SET lease_expires_at = ?, enabled = ? WHERE id = ?',
						)
						.run(renewed, change === 'renewed' ? 0 : 1, jobId)
				},
			}),
		)
		await expect(
			service.transferJobsOwnerIfCurrent({
				fromUserId: userId,
				toUserId: 'org-to',
				jobs: ['free', jobId].map((id) => ({
					jobId: id,
					expectedCallerContextJson: '{}',
					callerContextJson: '{}',
				})),
				updatedAt,
			}),
		).rejects.toThrow('malformed JSON')
		expect(
			sqlite
				.prepare(
					'SELECT user_id, claim_token, lease_expires_at FROM jobs ORDER BY id',
				)
				.all(),
		).toEqual([
			{ user_id: userId, claim_token: 'renewed', lease_expires_at: renewed },
			{ user_id: userId, claim_token: null, lease_expires_at: null },
		])
	},
)

test('job removal rejects stale snapshots even when timestamps tie', async () => {
	const { sqlite, db } = createJobsDb()
	try {
		const service = createService(db)
		const key = { userId: 'org', jobId: 'job-a' }
		const insert = () =>
			insertJob(sqlite, { id: key.jobId, userId: key.userId })
		const read = async () => (await service.getJobById(key))!
		insert()
		const original = await read()
		const remove = (expected: typeof original) =>
			service.deleteJobIfCurrent({ ...key, expected })
		sqlite.exec('DELETE FROM jobs')
		insert()
		sqlite.exec("UPDATE jobs SET created_by_user_id = 'new-member'")
		expect(await remove(original)).toBe(false)

		for (const change of [
			"UPDATE jobs SET owner_transfer_id = 'transfer'",
			"UPDATE jobs SET params_json = '{}'",
			"UPDATE jobs SET params_json = '{ }'",
			"UPDATE jobs SET claim_token = 'claim'",
			"UPDATE jobs SET last_run_at = '2026-09-01T01:00:00.000Z'",
			"UPDATE jobs SET deleting_at = '2026-09-01T02:00:00.000Z'",
		]) {
			const observed = await read()
			sqlite.exec(change)
			assert.equal(await remove(observed), false, change)
			expect(await read()).not.toBeNull()
		}
		sqlite.exec('UPDATE jobs SET deleting_at = NULL')
		const current = await read()
		expect(await remove(current)).toBe(true)
		expect(await remove(current)).toBe(false)
	} finally {
		sqlite.close()
	}
})

test('job rollback is replay-safe and cannot undo a newer transfer with the same context', async () => {
	const { sqlite, db } = createJobsDb()
	const service = createService(db)
	const updatedAt = '2026-10-05T00:00:00.000Z'
	const move = (transferId: string, jobId: string) =>
		service.transferJobsOwnerIfCurrent({
			fromUserId: 'org-from',
			toUserId: 'org-to',
			transferId,
			updatedAt,
			jobs: [
				{
					jobId,
					expectedCallerContextJson: '{}',
					callerContextJson: '{"target":true}',
				},
			],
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
	const deleted = { userId: 'org-to', jobId: 'job-deleted' }
	expect(
		await service.deleteJobIfCurrent({
			...deleted,
			expected: (await service.getJobById(deleted))!,
		}),
	).toBe(true)
	const target = (await service.getJobById({
		userId: 'org-to',
		jobId: 'job-a',
	}))!
	await service.updateJobIfCurrent({
		expected: target,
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
		service.transferJobsOwnerIfCurrent({
			fromUserId: 'org-from',
			toUserId: 'org-to',
			transferId,
			updatedAt,
			jobs: [
				{
					jobId,
					expectedCallerContextJson: '{}',
					callerContextJson: '{"target":true}',
				},
			],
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
	await service.transferJobsOwnerIfCurrent({
		fromUserId: 'org-from',
		toUserId: 'org-to',
		transferId,
		updatedAt,
		jobs: ['moving-on', 'moving-off'].map((jobId) => ({
			jobId,
			expectedCallerContextJson: '{}',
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

test('taking a due occurrence compares the owner handoff observed by the scheduler', async () => {
	const { sqlite, db } = createJobsDb()
	const service = createService(db)
	const userId = 'org-claim'
	const jobId = 'round-trip'
	const nowIso = '2026-10-05T00:00:00.000Z'
	insertJob(sqlite, { id: jobId, userId })
	const [seen] = await service.listDueJobs({ userId, nowIso })
	expect(seen?.owner_transfer_id).toBeNull()
	sqlite
		.prepare("UPDATE jobs SET owner_transfer_id = 'moved-back' WHERE id = ?")
		.run(jobId)
	const input = {
		userId,
		jobId,
		nowMs: Date.parse(nowIso),
		claimToken: 'runner',
	}
	expect(
		await service.claimJob({
			...input,
			expectedOwnerTransferId: seen!.owner_transfer_id,
		}),
	).toBeNull()
	expect(
		await service.claimJob({ ...input, expectedOwnerTransferId: 'other' }),
	).toBeNull()
	expect(
		await service.claimJob({ ...input, expectedOwnerTransferId: 'moved-back' }),
	).toMatchObject({
		owner_transfer_id: 'moved-back',
		claim_token: 'runner',
	})
})

test.each([false, true])(
	'rollback returns the occurrence to its source only after the target lease expires (tombstoned: %s)',
	async (tombstoned) => {
		const { sqlite, db } = createJobsDb()
		const service = createService(db)
		const jobId = 'claimed-job'
		const transferId = 'aborted-transfer'
		const movedAt = '2026-10-05T00:00:00.000Z'
		insertJob(sqlite, { id: jobId, userId: 'org-from' })
		await service.transferJobsOwnerIfCurrent({
			fromUserId: 'org-from',
			toUserId: 'org-to',
			transferId,
			updatedAt: movedAt,
			jobs: [
				{
					jobId,
					expectedCallerContextJson: '{}',
					callerContextJson: '{"target":true}',
				},
			],
		})
		const claim = { userId: 'org-to', jobId, claimToken: 'target-claim' }
		const claimed = await service.claimJob({
			...claim,
			expectedOwnerTransferId: transferId,
			nowMs: Date.parse(movedAt),
		})
		expect(claimed?.lease_expires_at).toBeTruthy()
		const expiresAt = claimed!.lease_expires_at!
		if (tombstoned) {
			await service.softDeleteJobsForUser({
				userId: 'org-to',
				deletedAt: movedAt,
			})
		}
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
				.prepare(
					'SELECT user_id, deleted_at, claim_token FROM jobs WHERE id = ?',
				)
				.get(jobId),
		).toEqual({
			user_id: 'org-to',
			deleted_at: tombstoned ? movedAt : null,
			claim_token: 'target-claim',
		})

		const updatedAt = new Date(Date.parse(expiresAt) + 1).toISOString()
		sqlite
			.prepare('UPDATE jobs SET updated_at = ? WHERE id = ?')
			.run(updatedAt, jobId)
		await rollback(expiresAt)
		expect(
			await service.getJobById({ userId: 'org-from', jobId }),
		).toMatchObject({
			callerContextJson: '{}',
			updated_at: updatedAt,
			claim_token: null,
			running_since: null,
			lease_expires_at: null,
			claimed_scheduled_for: null,
		})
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
	},
)

test('arming for an enablement only changes the matching idle job and uses its current schedule', async () => {
	const { sqlite, db } = createJobsDb()
	const service = createService(db)
	const userId = ownerIdFromStored('org-arm')
	const jobId = buildPackageJobId('package-1', 'nightly')
	insertJob(sqlite, { id: jobId, userId })
	const scheduleJson = JSON.stringify({ type: 'interval', every: '2h' })
	sqlite
		.prepare(`UPDATE jobs SET enabled = 0, disabled_reason = 'Paused',
		schedule_json = ?, params_json = '{"new":true}', caller_context_json = '{"version":2}',
		retry_scheduled_for = next_run_at, retry_count = 2,
		published_commit = 'new-commit', last_run_status = 'success'`)
		.run(scheduleJson)
	const input = {
		userId,
		jobId,
		expectedCreatedAt: '2026-09-01T00:00:00.000Z',
		expectedUpdatedAt: '2026-09-01T00:00:00.000Z',
		expectedNextRunAt: '2026-09-02T00:00:00.000Z',
		expectedDisabledReason: 'Paused',
		expectedExpiresAt: null,
		expectedKillSwitchEnabled: false,
		scheduleJson,
		timezone: 'UTC',
		nowIso: '2026-09-04T00:00:00.000Z',
	}
	// Each stale observation must be rejected even with a matching updated_at.
	for (const stale of [
		{ scheduleJson: JSON.stringify({ type: 'interval', every: '1h' }) },
		{ timezone: 'Europe/Berlin' },
		{ expectedExpiresAt: '2026-09-08T00:00:00.000Z' },
		{ expectedDisabledReason: null },
		{ expectedKillSwitchEnabled: true },
		{ expectedNextRunAt: '2026-09-03T00:00:00.000Z' },
		{ expectedCreatedAt: '2026-08-20T00:00:00.000Z' },
		{ expectedUpdatedAt: '2026-08-31T00:00:00.000Z' },
		{ userId: 'another-owner' },
	]) {
		expect(await service.armJobForEnablement({ ...input, ...stale })).toBe(
			false,
		)
	}
	sqlite.exec(
		`UPDATE jobs SET claim_token = 'held', lease_expires_at = '2026-09-04T00:01:00.000Z'`,
	)
	expect(await service.armJobForEnablement(input)).toBe(false)
	expect((await service.getJobById({ userId, jobId }))?.claim_token).toBe(
		'held',
	)
	sqlite.exec(
		`UPDATE jobs SET claim_token = NULL, lease_expires_at = NULL, deleting_at = CURRENT_TIMESTAMP`,
	)
	expect(await service.armJobForEnablement(input)).toBe(false)
	sqlite.exec(`UPDATE jobs SET deleting_at = NULL`)
	expect(await service.armJobForEnablement(input)).toBe(true)
	expect(await service.armJobForEnablement(input)).toBe(false)
	expect(await service.getJobById({ userId, jobId })).toMatchObject({
		enabled: 1,
		disabled_reason: null,
		next_run_at: '2026-09-04T02:00:00.000Z',
		retry_scheduled_for: null,
		retry_count: 0,
		updated_at: input.nowIso,
		published_commit: 'new-commit',
		params_json: '{"new":true}',
		caller_context_json: '{"version":2}',
		last_run_status: 'success',
	})
})

test('job edits and package refreshes reject changed raw settings even at the same timestamp', async () => {
	const { sqlite, db } = createJobsDb()
	try {
		const service = createService(db)
		const userId = 'org-edits'
		for (const change of [
			'enabled = 0',
			"disabled_reason = 'same visible state'",
			"params_json = ' { } '",
			"schedule_json = ' { } '",
			"caller_context_json = ' { } '",
			"published_commit = 'another-revision'",
			"owner_transfer_id = 'another-move'",
			"deleting_at = '2026-09-01T00:00:00.000Z'",
			"deleted_at = '2026-09-01T00:00:00.000Z'",
		]) {
			const jobId = change.split(' ')[0]!
			insertJob(sqlite, { id: jobId, userId })
			sqlite
				.prepare("UPDATE jobs SET params_json = '{}' WHERE id = ?")
				.run(jobId)
			const expected = (await service.getJobById({ userId, jobId }))!
			sqlite.prepare(`UPDATE jobs SET ${change} WHERE id = ?`).run(jobId)
			const read = () =>
				sqlite.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId)
			const winner = read()
			assert.equal(
				await service.updateJobIfCurrent({
					userId,
					expected,
					job: { ...expected.record, killSwitchEnabled: true },
					callerContextJson: '{"late":true}',
				}),
				false,
				change,
			)
			assert.equal(
				await service.refreshPackageJobIdentityIfCurrent({
					userId,
					jobId,
					expected,
					sourceId: expected.source_id,
					publishedCommit: 'late',
					callerContextJson: '{"late":true}',
					updatedAt: expected.updated_at,
				}),
				false,
				change,
			)
			expect(read()).toEqual(winner)
		}
	} finally {
		sqlite.close()
	}
})

test('a delayed edit cannot clear a claim, renewal or retry, while a pin refresh preserves a new claim', async () => {
	const { sqlite, db } = createJobsDb()
	try {
		const service = createService(db)
		const key = { userId: 'org-claim-edit', jobId: 'edit' }
		insertJob(sqlite, { id: key.jobId, userId: key.userId })
		const read = async () => (await service.getJobById(key))!
		const before = await read()
		const edit = (expected: typeof before) =>
			service.updateJobIfCurrent({
				userId: key.userId,
				expected,
				job: { ...expected.record, enabled: false },
				callerContextJson: expected.callerContextJson,
			})
		const nowMs = Date.parse(before.next_run_at)
		const claim = { ...key, nowMs, claimToken: 'active' }
		expect(await service.claimJob(claim)).not.toBeNull()
		expect(await edit(before)).toBe(false)
		expect(
			await service.refreshPackageJobIdentityIfCurrent({
				...key,
				expected: before,
				sourceId: before.source_id,
				publishedCommit: 'new-pin',
				callerContextJson: before.callerContextJson,
				updatedAt: before.updated_at,
			}),
		).toBe(true)
		const claimed = await read()
		expect(claimed).toMatchObject({
			claim_token: 'active',
			published_commit: 'new-pin',
		})
		expect(await service.renewClaimedJob({ ...claim, nowMs: nowMs + 1 })).toBe(
			true,
		)
		expect(await edit(claimed)).toBe(false)
		expect(
			await service.retryClaimedJob({
				...key,
				claimToken: claim.claimToken,
				nextRunAt: before.next_run_at,
			}),
		).toBe(true)
		// Tie the timestamp and deadline to isolate the retry guard.
		sqlite.prepare('UPDATE jobs SET updated_at = ?').run(claimed.updated_at)
		expect(await edit({ ...before, published_commit: 'new-pin' })).toBe(false)
		expect(await read()).toMatchObject({
			enabled: 1,
			retry_scheduled_for: before.next_run_at,
			retry_count: 1,
			claim_token: null,
		})
	} finally {
		sqlite.close()
	}
})

test('the jobs store saves a disabled reason only while the job is off', async () => {
	const { sqlite, db } = createJobsDb()
	const userId = ownerIdFromStored('org-reasons')
	insertJob(sqlite, { id: 'job-reason', userId })
	const store = createD1JobsStore(db)
	const row = await store.getJobById({ userId, jobId: 'job-reason' })
	if (!row) throw new Error('expected the seeded job')
	expect(row.record.disabledReason).toBeNull()

	await store.updateJobIfCurrent({
		expected: row,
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
	await store.updateJobIfCurrent({
		expected: off!,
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

test('only the current scheduler claim can stamp a start and lease recovery retains it', async () => {
	const { sqlite, db } = createJobsDb()
	const service = createService(db)
	const job = { userId: 'org-example', jobId: 'frequent' }
	insertJob(sqlite, { id: job.jobId, userId: job.userId })
	const nowMs = Date.parse('2026-10-05T00:00:00.000Z')
	const claim = { ...job, claimToken: 'first', nowMs }
	expect(await service.claimJob(claim)).toMatchObject({
		scheduled_start_ms: null,
	})
	expect(
		await service.renewClaimedJob({ ...claim, scheduledStart: true }),
	).toBe(true)
	expect(
		await service.claimJob({
			...job,
			claimToken: 'second',
			nowMs: nowMs + 1200000,
		}),
	).toMatchObject({ scheduled_start_ms: nowMs })
	expect(
		await service.renewClaimedJob({
			...claim,
			scheduledStart: true,
			nowMs: nowMs + 1200001,
		}),
	).toBe(false)
	expect(await service.getJobById(job)).toMatchObject({
		scheduled_start_ms: nowMs,
	})
})
