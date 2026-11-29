// effect-edge: vector reindex paging callback currently expects a Promise
import * as Effect from 'effect/Effect'
import {
	getCapabilityVectorIndex,
	isCapabilitySearchOffline,
} from '#worker/vectorize/embedding.ts'
import {
	reindexPagedVectorRows,
	type VectorReindexSweepOptions,
	type VectorReindexSweepResult,
} from '#worker/vectorize/reindex-sweep.ts'
import { userVectorNamespace } from '#worker/vectorize/vector-namespaces.ts'
import { buildJobEmbedText } from '#mcp/jobs-embed.ts'
import { jobVectorId } from '#mcp/jobs-vectorize.ts'
import {
	d1LockRetryBaseDelayMs,
	d1LockRetryMaxAttempts,
	isRetryableD1LockError,
} from '#worker/d1-retry.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Schedule from 'effect/Schedule'
import { jobsData } from './jobs-data.ts'
import { toJobView } from './schedule.ts'

// Jobs are reindexed in keyset-paged batches so memory stays bounded
// regardless of table size.
const reindexPageSize = 200

export const reindexJobVectors = Effect.fn('job-reindex.reindexJobVectors')(
	function* (
		env: Env,
		options?: VectorReindexSweepOptions,
	): Effect.fn.Return<VectorReindexSweepResult, unknown> {
		const index = getCapabilityVectorIndex(env)
		if (!index) {
			return yield* Effect.fail(
				new Error('CAPABILITY_VECTOR_INDEX binding is not configured'),
			)
		}
		if (isCapabilitySearchOffline(env)) {
			return { upserted: 0, complete: true, afterId: null }
		}

		return yield* reindexPagedVectorRows({
			env,
			index,
			kind: 'job',
			pageSize: reindexPageSize,
			afterId: options?.afterId,
			deadlineMs: options?.deadlineMs,
			force: options?.force,
			// effect-migration: needs packages/worker/src/vectorize/reindex-sweep.ts:reindexPagedVectorRows Effect-native paging callback
			listPage: ({ afterId, limit }) =>
				runEdge(
					Effect.suspend(() =>
						jobsData(env).listJobsPage({ afterId, limit }),
					).pipe(
						Effect.retry({
							schedule: Schedule.exponential(d1LockRetryBaseDelayMs),
							times: d1LockRetryMaxAttempts - 1,
							while: isRetryableD1LockError,
						}),
					),
				),
			rowId: (row) => row.id,
			toCandidate: (row) => {
				if (!row.user_id) return null
				const view = toJobView(row.record)
				return {
					id: jobVectorId(row.id),
					text: buildJobEmbedText({
						name: view.name,
						scheduleSummary: view.scheduleSummary,
						sourceId: view.sourceId,
						publishedCommit: view.publishedCommit,
					}),
					namespace: userVectorNamespace(row.user_id),
					metadata: { kind: 'job', userId: row.user_id },
				}
			},
		})
	},
)
