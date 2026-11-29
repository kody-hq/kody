import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import {
	listStorageBucketsMissingEstimates,
	registerMissingRepoSessionStorageBuckets,
	updateStorageBucketEstimate,
} from './service.ts'
import { readInventoriedStorageBucketEstimatedBytes } from '#worker/storage-runner.ts'

/**
 * Cron lane that seeds `user_storage_buckets.estimated_bytes` for
 * StorageRunner and RepoSession inventory rows that have never been measured.
 * Without this, each user's first mutating storage write after deploy pays —
 * and can fail on — a live estimate probe of every unmeasured bucket. With it,
 * inventories converge to "every bucket has a stored estimate" within a few
 * 5-minute ticks and the write path is left with only the target-bucket probe.
 *
 * Failures are per bucket: a bucket whose probe fails stays NULL and is
 * retried on a later sweep; it never blocks the rest of the batch. The lane
 * uses a short retry policy (the write path carries the strong one) because
 * sweep retries are free.
 */

export const storageBucketEstimateBackfillBatchSize = 24
export const maxConcurrentStorageBucketEstimateBackfillReads = 8
export const storageBucketEstimateBackfillRetryDelaysMs = [150] as const

export const backfillStorageBucketEstimates = Effect.fn(
	'storage-buckets.backfillEstimates',
)(function* (input: { env: Env; now?: Date; batchSize?: number }) {
	const batchSize = input.batchSize ?? storageBucketEstimateBackfillBatchSize
	// Recover active repo sessions whose awaited open-time registration lost
	// its D1 write (registration is deliberately non-blocking for the
	// session). Race-safe: the statement filters on active status, so it can
	// never recreate a row lifecycle cleanup removed. Newly inserted rows have
	// NULL estimates and are picked up by this same sweep.
	yield* registerMissingRepoSessionStorageBuckets({
		db: input.env.APP_DB,
		env: input.env,
		limit: batchSize,
	}).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.warn('repo-session-bucket-reconcile-failed', error)
			}),
		),
	)
	const rows = yield* listStorageBucketsMissingEstimates({
		db: input.env.APP_DB,
		limit: batchSize,
	})
	let updated = 0
	let failed = 0
	for (
		let offset = 0;
		offset < rows.length;
		offset += maxConcurrentStorageBucketEstimateBackfillReads
	) {
		const chunk = rows.slice(
			offset,
			offset + maxConcurrentStorageBucketEstimateBackfillReads,
		)
		const readAndPersist = Effect.fn('storage-buckets.readAndPersistEstimate')(
			function* (row: (typeof chunk)[number]) {
				const estimatedBytes = yield* legacy(
					'storage-buckets.readInventoriedStorageBucketEstimatedBytes',
					() =>
						readInventoriedStorageBucketEstimatedBytes({
							env: input.env,
							userId: row.userId,
							storageId: row.storageId,
							kind: row.kind,
							retryDelaysMs: storageBucketEstimateBackfillRetryDelaysMs,
						}),
				)
				yield* updateStorageBucketEstimate({
					db: input.env.APP_DB,
					userId: row.userId,
					storageId: row.storageId,
					estimatedBytes,
					updatedAt: input.now,
				})
			},
		)
		const results = yield* Effect.forEach(
			chunk,
			(row) => Effect.result(readAndPersist(row)),
			{ concurrency: maxConcurrentStorageBucketEstimateBackfillReads },
		)
		for (const [index, result] of results.entries()) {
			if (Result.isSuccess(result)) {
				updated += 1
				continue
			}
			failed += 1
			console.warn(
				'storage-bucket-estimate-backfill-row-failed',
				chunk[index]?.storageId ?? 'unknown',
				result.failure,
			)
		}
	}
	return { scanned: rows.length, updated, failed }
})
