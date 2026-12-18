import { DatabaseSync } from 'node:sqlite'
import { expect, onTestFinished, test } from 'vitest'
import { createD1JobsStore } from '@kody-internal/shared/jobs/store.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	createEffects,
	dst,
	now,
	packageJob,
	pkgA,
	seed,
	src,
} from '#worker/test-support/org-transfer.ts'
import { runOrgResourceTransfer } from './apply.ts'
import { defaultOrgTransferEffects } from './effects.ts'
import { sweepOrgTransferStaging } from './staging-janitor.ts'
import {
	recordOrgTransferJobUndo,
	startOrgTransferStaging,
} from './staging-journal.ts'

async function directTransfer() {
	const { db, sqlite } = await seed()
	const jobs = new DatabaseSync(':memory:')
	onTestFinished(() => {
		jobs.close()
		sqlite.close()
	})
	applyAllMigrations(
		jobs,
		new URL('../../../jobs-worker/migrations/', import.meta.url),
	)
	const job = packageJob(pkgA, 'nightly', 'src-alpha')
	jobs
		.prepare(
			`INSERT INTO jobs (
			id, user_id, name, source_id, storage_id, schedule_json, timezone,
			caller_context_json, created_at, updated_at, next_run_at
		) VALUES (?, ?, 'nightly', 'src-alpha', ?, ?, 'UTC', ?, ?, ?, ?)`,
		)
		.run(
			job.id,
			src,
			job.record.storageId,
			JSON.stringify(job.record.schedule),
			job.callerContextJson,
			now,
			now,
			now,
		)
	const env = {
		APP_DB: db,
		JOBS: {
			...createD1JobsStore(createD1FromSqlite(jobs)),
			syncAlarm: async ({ userId }: { userId: string }) => ({
				ok: true,
				userId,
				nextRunAt: null,
			}),
		},
		MCP_CLIENT_HUB: {
			idFromName: (id: string) => id,
			get: (id: string) => ({
				listServerIdsForTransfer: async () => (id === src ? ['server-1'] : []),
			}),
		},
	} as unknown as Env
	const { loadSnapshot, transferJobs, cleanupJobTransfer } =
		defaultOrgTransferEffects({
			env,
			baseUrl: 'https://example.test',
			actor: { userId: 'person-admin', username: 'admin' },
		})
	const args = {
		db,
		effects: createEffects({
			db,
			calls: [],
			backups: [],
			overrides: { loadSnapshot, transferJobs, cleanupJobTransfer },
		}),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply' as const,
		skipOrphans: true,
	}
	const journal = () =>
		sqlite
			.prepare(
				'SELECT transfer_id, state, job_undo_json, cleaned_at_ms FROM org_transfer_staging',
			)
			.get()
	const packageOwner = () =>
		sqlite.prepare('SELECT user_id FROM saved_packages WHERE id = ?').get(pkgA)
	return { args, env, jobs, journal, packageOwner }
}

test.each(['failed commit', 'lost jobs reply'])(
	'direct transfer returns a pending retry and its caller context to the source after a %s',
	async (failure) => {
		const { args, jobs, journal, packageOwner } = await directTransfer()
		const forward = args.effects.transferJobs
		args.effects.transferJobs = async (transfer) => {
			const moved = await forward(transfer)
			jobs.exec(
				'UPDATE jobs SET retry_scheduled_for = next_run_at, retry_count = 1',
			)
			if (failure === 'lost jobs reply') throw new Error('Jobs reply lost')
			return moved
		}
		const result = await runOrgResourceTransfer({
			...args,
			addCutoverStatements: () => [
				args.db.prepare('INSERT INTO no_such_table VALUES (1)'),
			],
		})
		expect(result.failure?.failed_step).toBe(
			failure === 'lost jobs reply' ? 'jobs_transfer' : 'commit',
		)
		expect(result.failure?.failed_undo).toBeUndefined()
		expect(packageOwner()).toEqual({ user_id: src })
		expect(jobs.prepare('SELECT * FROM jobs').get()).toMatchObject({
			user_id: src,
			caller_context_json: '{"original":true}',
			owner_transfer_id: null,
			retry_scheduled_for: now,
			retry_count: 1,
		})
		expect(journal()).toMatchObject({
			state: 'aborted',
			job_undo_json: null,
			cleaned_at_ms: expect.any(Number),
		})
		expect(
			jobs.prepare('SELECT transfer_id FROM job_owner_transfer_aborts').get(),
		).toEqual({ transfer_id: journal()?.['transfer_id'] })
	},
)

test('a delayed commit is fenced while the janitor waits for the target lease to expire', async () => {
	const { args, env, jobs, journal, packageOwner } = await directTransfer()
	const lease = new Date(Date.now() + 60 * 60_000)
	const delayed: Array<D1PreparedStatement> = []
	const db = args.db
	const result = await runOrgResourceTransfer({
		...args,
		beforeCommit: async () => {
			jobs
				.prepare(
					`UPDATE jobs SET claim_token = 'live', claimed_scheduled_for = next_run_at,
				 lease_expires_at = ?`,
				)
				.run(lease.toISOString())
			const batch = db.batch.bind(db)
			db.batch = async (statements) => {
				db.batch = batch
				delayed.push(...statements)
				throw new Error('Commit timed out')
			}
			return null
		},
	})
	expect(result.failure).toMatchObject({
		failed_step: 'commit',
		failed_undo: ['jobs'],
	})
	expect(journal()).toMatchObject({
		state: 'aborted',
		job_undo_json: expect.any(String),
		cleaned_at_ms: null,
	})
	expect(jobs.prepare('SELECT * FROM jobs').get()).toMatchObject({
		user_id: dst,
		claim_token: 'live',
		owner_transfer_id: journal()?.['transfer_id'],
	})
	await expect(db.batch(delayed)).rejects.toThrow(/malformed JSON/)
	// The source snapshot is missing this job until the lease expires. A retry
	// must not move the package out from under the pending rollback.
	const retry = await runOrgResourceTransfer(args)
	expect(retry.outcome).toBe('refused')
	expect(retry.refusals).toContainEqual(
		expect.objectContaining({ code: 'job_running' }),
	)
	expect(packageOwner()).toEqual({ user_id: src })
	await sweepOrgTransferStaging(env, lease.getTime())
	expect(jobs.prepare('SELECT * FROM jobs').get()).toMatchObject({
		user_id: src,
		claim_token: null,
		owner_transfer_id: null,
		caller_context_json: '{"original":true}',
	})
	expect(journal()).toMatchObject({
		job_undo_json: null,
		cleaned_at_ms: lease.getTime(),
	})
	expect((await runOrgResourceTransfer(args)).outcome).toBe('applied')
})

test.each([src, dst, 'unrelated'])(
	'direct cutover rechecks a handoff opened after planning for %s',
	async (owner) => {
		const { args, packageOwner } = await directTransfer()
		const result = await runOrgResourceTransfer({
			...args,
			beforeCommit: async () => {
				const transferId = 'concurrent'
				await startOrgTransferStaging(args.db, {
					transferId,
					from: 'other-source',
					to: owner,
					fingerprint: 'other-plan',
					storageIds: [],
				})
				await recordOrgTransferJobUndo(args.db, transferId, [
					{ jobId: 'other-job', previousContext: '{}' },
				])
				return null
			},
		})
		const conflict = owner === src || owner === dst
		expect(result.outcome).toBe(conflict ? 'failed' : 'applied')
		expect(packageOwner()).toEqual({ user_id: conflict ? src : dst })
	},
)

test('a source snapshot cannot skip a job while another move briefly owns it', async () => {
	const { args, jobs, packageOwner } = await directTransfer()
	const read = args.effects.loadSnapshot
	const transferId = 'concurrent-return'
	const job = packageJob(pkgA, 'nightly', 'src-alpha')
	let observed: number | undefined
	args.effects.loadSnapshot = async (input) => {
		await startOrgTransferStaging(args.db, {
			transferId,
			from: src,
			to: dst,
			fingerprint: 'temporary-plan',
			storageIds: [],
		})
		await recordOrgTransferJobUndo(args.db, transferId, [
			{ jobId: job.id, previousContext: job.callerContextJson },
		])
		await args.effects.transferJobs({
			transferId,
			fromUserId: src,
			toUserId: dst,
			jobs: [{ jobId: job.id, callerContextJson: '{}' }],
			updatedAt: now,
		})
		const snapshot = await read(input)
		observed = snapshot.sourceJobs.length
		await args.effects.cleanupJobTransfer({ transferId, abort: true })
		return snapshot
	}
	const result = await runOrgResourceTransfer(args)
	expect(observed).toBe(0)
	expect(jobs.prepare('SELECT user_id FROM jobs').get()).toEqual({
		user_id: src,
	})
	expect(packageOwner()).toEqual({ user_id: src })
	expect(result.outcome).not.toBe('applied')
})

test('a lost successful commit reply keeps the moved job with the transferred package', async () => {
	const { args, jobs, journal, packageOwner } = await directTransfer()
	const db = args.db
	const result = await runOrgResourceTransfer({
		...args,
		beforeCommit: async () => {
			const batch = db.batch.bind(db)
			db.batch = async (statements) => {
				db.batch = batch
				await batch(statements)
				throw new Error('Commit reply lost')
			}
			return null
		},
	})
	expect(result.outcome).toBe('applied')
	expect(packageOwner()).toEqual({ user_id: dst })
	expect(journal()).toMatchObject({
		state: 'committed',
		job_undo_json: null,
		cleaned_at_ms: expect.any(Number),
	})
	expect(jobs.prepare('SELECT * FROM jobs').get()).toMatchObject({
		user_id: dst,
		owner_transfer_id: journal()?.['transfer_id'],
		caller_context_json: JSON.stringify({ userId: dst, packageId: pkgA }),
	})
	expect(
		jobs
			.prepare('SELECT COUNT(*) AS count FROM job_owner_transfer_aborts')
			.get(),
	).toEqual({ count: 0 })
})
