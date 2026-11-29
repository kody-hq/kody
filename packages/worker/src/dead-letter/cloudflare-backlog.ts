import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import { isNonProductionRuntime } from '#app/deployment-env.ts'
import { createCloudflareRestClient } from '#mcp/cloudflare/cloudflare-rest-client.ts'
import { deadLetterQueues } from '#worker/dead-letter/queues.ts'
import {
	listQueueIds,
	readQueueMetrics,
	type QueueMetrics,
} from '#worker/scheduled/dlq-depth-alert.ts'

type CloudflareMetricsEnv = Env & {
	CLOUDFLARE_API_BASE_URL?: string
	CLOUDFLARE_API_MOCK?: Fetcher
}

export const readCloudflareBacklogs = Effect.fn(
	'cloudflare-backlog.readCloudflareBacklogs',
)(function* (
	env: CloudflareMetricsEnv,
): Effect.fn.Return<
	| { metrics: Map<string, QueueMetrics | Error>; error: null }
	| { metrics: null; error: string },
	unknown
> {
	const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim()
	const apiToken = env.CLOUDFLARE_API_TOKEN?.trim()
	if (isNonProductionRuntime(env) || !accountId || !apiToken) {
		return {
			metrics: null,
			error:
				'Cloudflare Queue metrics are read only in production with CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.',
		}
	}
	const client = createCloudflareRestClient({
		CLOUDFLARE_API_TOKEN: apiToken,
		CLOUDFLARE_API_BASE_URL: env.CLOUDFLARE_API_BASE_URL,
		CLOUDFLARE_API_MOCK: env.CLOUDFLARE_API_MOCK,
	})
	const attempt1 = yield* Effect.exit(listQueueIds(client, accountId))
	if (Exit.isFailure(attempt1)) {
		const error = Cause.squash(attempt1.cause)

		return {
			metrics: null,
			error: error instanceof Error ? error.message : 'Queue list failed.',
		}
	}
	const queueIds = attempt1.value
	const metrics = new Map<string, QueueMetrics | Error>()
	yield* Effect.forEach(
		deadLetterQueues,
		(queue) =>
			Effect.gen(function* () {
				const queueId = queueIds.get(queue.name)
				if (!queueId) {
					metrics.set(queue.name, new Error('Queue not found in Cloudflare.'))
					return
				}
				{
					const attempt2 = yield* Effect.exit(
						Effect.gen(function* () {
							metrics.set(
								queue.name,
								yield* readQueueMetrics(client, accountId, queueId),
							)
						}),
					)
					if (Exit.isFailure(attempt2)) {
						const error = Cause.squash(attempt2.cause)

						metrics.set(
							queue.name,
							error instanceof Error
								? error
								: new Error('Metrics read failed.'),
						)
					}
				}
			}),
		{ concurrency: 'unbounded' },
	)
	return { metrics, error: null }
})
