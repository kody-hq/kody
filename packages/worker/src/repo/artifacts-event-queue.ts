import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	settleQueueBatch,
	type QueueDisposition,
} from '@kody-internal/shared/effect/queue.ts'
import * as Effect from 'effect/Effect'
import { processCloudflareArtifactsRepoEvent } from './package-subscriptions.ts'
import { artifactsRepoEventsQueueName } from './artifacts-event-queue-names.ts'

const unmatchedRetryDelaySeconds = 30
export { artifactsRepoEventsQueueName }

export const handleArtifactsRepoEventsQueue = Effect.fn(
	'repo.handleArtifactsRepoEventsQueue',
)(function* (batch: MessageBatch<unknown>, env: Env, ctx: ExecutionContext) {
	const waitUntil = (promise: Promise<unknown>) => ctx.waitUntil(promise)
	yield* settleQueueBatch({
		consumer: 'artifacts-repo-events',
		messages: batch.messages,
		failureRetryDelaySeconds: unmatchedRetryDelaySeconds,
		decide: (queueMessage) =>
			Effect.gen(function* () {
				const result = yield* legacy(
					'repo.processCloudflareArtifactsRepoEvent',
					() =>
						processCloudflareArtifactsRepoEvent({
							env,
							body: queueMessage.body,
							waitUntil,
						}),
				)
				switch (result.outcome) {
					case 'invalid':
					case 'ignored':
					case 'dispatched':
						return { kind: 'ack' } satisfies QueueDisposition
					case 'unmatched': {
						// Create can race D1 insert; retry briefly. Deleted events after
						// entity_sources cleanup are expected misses — ack without fan-out.
						if (result.providerEvent.type === 'cf.artifacts.repo.deleted') {
							return { kind: 'ack' } satisfies QueueDisposition
						}
						console.warn('artifacts-repo-event-unmatched', {
							queueMessageId: queueMessage.id,
							type: result.providerEvent.type,
							repoName: result.providerEvent.source.repoName,
							namespace: result.providerEvent.source.namespace,
						})
						return {
							kind: 'retry',
							delaySeconds: unmatchedRetryDelaySeconds,
						} satisfies QueueDisposition
					}
					default: {
						const exhaustive: never = result
						return yield* Effect.fail(
							new Error(
								`Unsupported Artifacts repo event queue outcome: ${JSON.stringify(exhaustive)}`,
							),
						)
					}
				}
			}),
		onDecideFailure: (queueMessage, error) =>
			Effect.sync(() => {
				console.error('artifacts-repo-event-processing-failed', {
					queueMessageId: queueMessage.id,
					attempts: queueMessage.attempts,
					error: describeError(error),
					cause: error instanceof Error ? describeError(error.cause) : null,
				})
				return {
					kind: 'retry',
					delaySeconds: unmatchedRetryDelaySeconds,
				} satisfies QueueDisposition
			}),
	})
})

function describeError(error: unknown) {
	if (error == null) return null
	if (error instanceof Error) return `${error.name}: ${error.message}`
	return String(error)
}
