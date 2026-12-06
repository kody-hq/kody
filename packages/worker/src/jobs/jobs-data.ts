import { timeBindingCalls } from '#worker/binding-round-trip-timing.ts'
import type { JobsServiceContract } from '@kody-internal/shared/jobs/rpc.ts'
import {
	createD1JobsStore,
	type JobsStore,
} from '@kody-internal/shared/jobs/store.ts'

/** The bindings {@link jobsData} needs; narrower than the full worker Env. */
export type JobsDataEnv = Pick<Env, 'JOBS' | 'APP_DB'>

/**
 * The jobs worker's `JobsService` entrypoint, reached through the JOBS
 * service binding (ADR 0016). Wrangler types the binding as a plain
 * `Fetcher`; the RPC surface is pinned by {@link JobsServiceContract}, which
 * `JobsService` in `packages/jobs-worker` implements.
 */
export function jobsService(env: JobsDataEnv): JobsServiceContract | null {
	const jobs = env.JOBS
	if (!jobs) return null
	return timeBindingCalls('JOBS', jobs) as unknown as JobsServiceContract
}

/**
 * Jobs-data access for the main worker. In deployed environments the JOBS
 * service binding reaches the jobs worker, which owns the `jobs` table in
 * the dedicated jobs D1 database. In tests (and local setups without the
 * jobs worker running) the binding is absent and jobs data falls back to
 * the same table in APP_DB (created by test fixtures; the production APP_DB
 * copy was dropped after the migration).
 */
export function jobsData(env: JobsDataEnv): JobsStore {
	const store = jobsService(env) ?? createD1JobsStore(env.APP_DB)
	const fenced: Partial<JobsStore> = {
		insertJob: (input) =>
			withScheduleWrite(env.APP_DB, [input.userId], () =>
				store.insertJob(input),
			),
		updateJob: (input) =>
			withScheduleWrite(env.APP_DB, [input.userId], () =>
				store.updateJob(input),
			),
		deleteJob: (input) =>
			withScheduleWrite(env.APP_DB, [input.userId], () =>
				store.deleteJob(input),
			),
		softDeleteJobsForUser: (input) =>
			withScheduleWrite(env.APP_DB, [input.userId], () =>
				store.softDeleteJobsForUser(input),
			),
		restoreJobsForUser: (input) =>
			withScheduleWrite(env.APP_DB, [input.userId], () =>
				store.restoreJobsForUser(input),
			),
		transferJobsOwner: (input) =>
			withScheduleWrite(env.APP_DB, [input.fromUserId, input.toUserId], () =>
				store.transferJobsOwner(input),
			),
	}
	return new Proxy(store, {
		get(target, key) {
			if (Object.hasOwn(fenced, key)) return Reflect.get(fenced, key)
			return Reflect.get(target, key, target)
		},
	})
}

async function withScheduleWrite<T>(
	db: D1Database,
	orgIds: ReadonlyArray<string>,
	write: () => Promise<T>,
): Promise<T> {
	const id = crypto.randomUUID()
	const startedAt = new Date().toISOString()
	const owners = [...new Set(orgIds)]
	const begin = (orgId: string) =>
		db
			.prepare(`
		INSERT INTO unified_permission_schedule_writes (org_id, write_id, started_at)
		SELECT id, ?1, ?2 FROM orgs WHERE id = ?3 AND deleted_at IS NULL
			AND NOT EXISTS (
				SELECT 1 FROM unified_permission_coverage WHERE org_id = ?3 AND activated_at IS NOT NULL
			)
	`)
			.bind(id, startedAt, orgId)
	const results =
		owners.length === 1
			? [await begin(owners[0]!).run()]
			: await db.batch(owners.map(begin))
	// A rejected RPC may still have committed. Keep the fence unless Jobs acknowledged the write.
	const result = await write()
	if (results.some(({ meta }) => meta.changes)) {
		await db.batch([
			db
				.prepare(`UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id IN (
				SELECT org_id FROM unified_permission_schedule_writes WHERE write_id = ?
			) AND deleted_at IS NULL`)
				.bind(id),
			db
				.prepare(
					'DELETE FROM unified_permission_schedule_writes WHERE write_id = ?',
				)
				.bind(id),
		])
	}
	return result
}
