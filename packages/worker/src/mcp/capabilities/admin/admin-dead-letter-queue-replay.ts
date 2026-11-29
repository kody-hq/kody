// effect-edge: capability handlers return Promises to the MCP capability registry
import {
	catchThrown,
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { sendDeadLetterBodyToSourceQueue } from '#worker/dead-letter/replay.ts'
import { reportDeadLetterFailure } from '#worker/dead-letter/report.ts'
import {
	claimDeadLetterMessageForReplay,
	deleteParkedDeadLetterMessage,
	getParkedDeadLetterMessage,
	releaseDeadLetterReplayClaim,
} from '#worker/dead-letter/store.ts'
import {
	deadLetterAuditReason,
	deadLetterMessageIdSchema,
	deadLetterQueueNameSchema,
	requireDeadLetterQueue,
} from './dead-letter-queue-shared.ts'

/** A replay that crashed between send and delete can be retried after this. */
export const deadLetterReplayStaleClaimMs = 5 * 60 * 1000

const inputSchema = z.object({
	queue: deadLetterQueueNameSchema,
	message_id: deadLetterMessageIdSchema,
})

const outputSchema = z.object({
	queue: z.string(),
	message_id: z.string(),
	source_queue: z.string(),
	outcome: z.literal('replayed'),
})

export const adminDeadLetterQueueReplayCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminDeadLetterQueueReplay',
		contextRuns: 'deny',
		description:
			'Replay one parked dead-letter message to its source queue (for example kody-platform-feedback-dispatch-dlq to kody-platform-feedback-dispatch), then remove it from the dead-letter queue. The source consumer runs it again with fresh retries. Queues without a producer binding (email delivery, Artifacts repo events) report replay as unsupported; ack those instead. Admin-only and audit-logged.',
		keywords: ['admin', 'dead letter queue', 'dlq', 'replay', 'retry'],
		inputSchema,
		outputSchema,
		handler(args, ctx) {
			return runEdge(
				Effect.gen(function* () {
					yield* resolveActingAdminPerson(ctx)
					const queue = requireDeadLetterQueue(args.queue)
					const ids = `queue=${queue.name};message_id=${args.message_id}`
					return yield* auditAdminCapabilityInvocation(
						ctx,
						'adminDeadLetterQueueReplay',
						Effect.gen(function* () {
							if (queue.replay.kind === 'unsupported') {
								return yield* Effect.fail(
									new McpCallerError(
										`Replay is unsupported for ${ids}: ${queue.replay.reason}`,
									),
								)
							}
							const message = yield* legacy('getParkedDeadLetterMessage', () =>
								getParkedDeadLetterMessage(ctx.env.APP_DB, {
									deadLetterQueue: queue.name,
									messageId: args.message_id,
								}),
							)
							if (!message) {
								return yield* Effect.fail(
									new McpCallerError(`Dead-letter message not found: ${ids}.`),
								)
							}
							if (message.bodyJson === null) {
								return yield* Effect.fail(
									new McpCallerError(
										`Dead-letter message body was not JSON and cannot be replayed: ${ids}. Ack it instead.`,
									),
								)
							}
							const bodyJson = message.bodyJson
							const claimedAtMs = yield* Clock.currentTimeMillis
							const claimed = yield* legacy(
								'claimDeadLetterMessageForReplay',
								() =>
									claimDeadLetterMessageForReplay(ctx.env.APP_DB, {
										deadLetterQueue: queue.name,
										messageId: message.messageId,
										nowMs: claimedAtMs,
										staleClaimMs: deadLetterReplayStaleClaimMs,
									}),
							)
							if (!claimed) {
								return yield* Effect.fail(
									new McpCallerError(
										`Dead-letter message is already being replayed: ${ids}.`,
									),
								)
							}
							yield* Effect.gen(function* () {
								yield* legacy('sendDeadLetterBodyToSourceQueue', () =>
									sendDeadLetterBodyToSourceQueue({
										env: ctx.env,
										queue,
										body: JSON.parse(bodyJson) as unknown,
									}),
								)
							}).pipe(
								catchThrown((error) =>
									Effect.gen(function* () {
										reportDeadLetterFailure({
											stage: 'replay',
											queue: queue.name,
											messageId: message.messageId,
											attempts: message.attempts,
											error,
										})
										yield* legacy('releaseDeadLetterReplayClaim', () =>
											releaseDeadLetterReplayClaim(ctx.env.APP_DB, {
												deadLetterQueue: queue.name,
												messageId: message.messageId,
												claimedAtMs,
											}),
										).pipe(Effect.ignore)
										return yield* Effect.fail(
											new Error(
												`Replay send failed for ${ids}: ${error instanceof Error ? error.message : String(error)}`,
												{ cause: error },
											),
										)
									}),
								),
							)
							yield* Effect.gen(function* () {
								yield* legacy('deleteParkedDeadLetterMessage', () =>
									deleteParkedDeadLetterMessage(ctx.env.APP_DB, {
										deadLetterQueue: queue.name,
										messageId: message.messageId,
										claimedAtMs,
									}),
								)
							}).pipe(
								catchThrown((error) =>
									Effect.gen(function* () {
										reportDeadLetterFailure({
											stage: 'replay',
											queue: queue.name,
											messageId: message.messageId,
											attempts: message.attempts,
											error,
										})
										return yield* Effect.fail(
											new Error(
												`Replayed but could not remove the parked row for ${ids}; ack it with adminDeadLetterQueueAck so it is not replayed twice.`,
												{ cause: error },
											),
										)
									}),
								),
							)
							return {
								queue: queue.name,
								message_id: message.messageId,
								source_queue: queue.sourceQueue,
								outcome: 'replayed' as const,
							}
						}),
						{
							successReason: (result) =>
								deadLetterAuditReason({
									queue: result.queue,
									message_id: result.message_id,
									source_queue: result.source_queue,
									outcome: result.outcome,
								}),
						},
					)
				}),
			)
		},
	},
)
