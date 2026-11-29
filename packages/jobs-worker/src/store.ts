import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Duration from 'effect/Duration'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { withJobsD1Retry } from './d1-retry.ts'
import {
	createD1JobsStore,
	type JobsStore,
} from '@kody-internal/shared/jobs/store.ts'
import type { JobsWorkerEnv } from './env.ts'

export function jobsStore(env: JobsWorkerEnv): JobsStore {
	return createD1JobsStore(env.JOBS_DB)
}

/**
 * Next job the per-user scheduler should wake for (mirrors the pre-extraction
 * `getNextRunnableJob` in the main worker's jobs service): expired rows are
 * disabled first so they can never arm an alarm.
 */
export const getNextRunnableJob = Effect.fn('jobsStore.getNextRunnableJob')(
	function* (input: { env: JobsWorkerEnv; userId: string; now?: Date }) {
		const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
		const nowIso = now.toISOString()
		const store = jobsStore(input.env)
		yield* legacy('jobsStore.disableExpiredJobsForUser', () =>
			store.disableExpiredJobsForUser({ userId: input.userId, nowIso }),
		)
		const row = yield* legacy('jobsStore.getNextRunnableJob', () =>
			store.getNextRunnableJob({ userId: input.userId, nowIso }),
		)
		return row
			? {
					...row.record,
					nextRunAt: row.schedulerWakeAt,
				}
			: null
	},
)

export const getWorkerStateValue = Effect.fn('jobsStore.getWorkerStateValue')(
	function* (db: D1Database, key: string) {
		const row = yield* withJobsD1Retry(
			'job watchdog: read alert cooldown',
			outbound(
				'jobsStore.getWorkerStateValue',
				() =>
					db
						.prepare(`SELECT value FROM jobs_worker_state WHERE key = ?`)
						.bind(key)
						.first<{ value: string }>(),
				{ timeout: Duration.infinity },
			).pipe(Effect.mapError(outboundCause)),
		)
		return row?.value ?? null
	},
)

export const putWorkerStateValue = Effect.fn('jobsStore.putWorkerStateValue')(
	function* (db: D1Database, key: string, value: string) {
		const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
		yield* withJobsD1Retry(
			'job watchdog: write alert cooldown',
			outbound(
				'jobsStore.putWorkerStateValue',
				() =>
					db
						.prepare(
							`INSERT INTO jobs_worker_state (key, value, updated_at)
			VALUES (?, ?, ?)
			ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
						)
						.bind(key, value, nowIso)
						.run(),
				{ timeout: Duration.infinity },
			).pipe(Effect.mapError(outboundCause)),
		)
	},
)
