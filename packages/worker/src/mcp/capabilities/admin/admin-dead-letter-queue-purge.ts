// effect-edge: capability handlers return Promises to the MCP capability registry
import {
	catchThrown,
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { auditDatabaseFromEnv, logAuditEvent } from '#worker/audit-log.ts'
import { reportDeadLetterFailure } from '#worker/dead-letter/report.ts'
import { purgeParkedDeadLetterMessages } from '#worker/dead-letter/store.ts'
import {
	deadLetterAuditReason,
	deadLetterQueueNameSchema,
	requireDeadLetterQueue,
} from './dead-letter-queue-shared.ts'

export const deadLetterPurgeBatchSize = 200
const auditWriteChunkSize = 25

const inputSchema = z.object({
	queue: deadLetterQueueNameSchema,
	confirm: z
		.string()
		.describe(
			'Must equal the queue name exactly. Guards against purging the wrong queue.',
		),
})

const outputSchema = z.object({
	queue: z.string(),
	purged_count: z.number().int(),
	message_ids: z.array(z.string()),
	remaining_count: z
		.number()
		.int()
		.describe(
			'Parked messages still in the queue. Call purge again while > 0.',
		),
	outcome: z.literal('purged'),
})

export const adminDeadLetterQueuePurgeCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		destructive: true,
		name: 'adminDeadLetterQueuePurge',
		contextRuns: 'deny',
		description:
			'Purge parked messages from one production dead-letter queue without replaying, up to 200 per call (oldest first; repeat while remaining_count > 0). Requires confirm to equal the queue name. Prefer adminDeadLetterQueueAck for single messages. Admin-only; audit-logs each purged message id.',
		keywords: ['admin', 'dead letter queue', 'dlq', 'purge', 'clear'],
		inputSchema,
		outputSchema,
		handler(args, ctx) {
			return runEdge(
				Effect.gen(function* () {
					const admin = yield* resolveActingAdminPerson(ctx)
					const queue = requireDeadLetterQueue(args.queue)
					return yield* auditAdminCapabilityInvocation(
						ctx,
						'adminDeadLetterQueuePurge',
						Effect.gen(function* () {
							if (args.confirm !== queue.name) {
								return yield* Effect.fail(
									new McpCallerError(
										`Purge not confirmed for queue=${queue.name}: confirm must equal the queue name exactly.`,
									),
								)
							}
							const purged: Awaited<
								ReturnType<typeof purgeParkedDeadLetterMessages>
							> = yield* legacy('purgeParkedDeadLetterMessages', () =>
								purgeParkedDeadLetterMessages(ctx.env.APP_DB, {
									deadLetterQueue: queue.name,
									limit: deadLetterPurgeBatchSize,
								}),
							).pipe(
								catchThrown((error) =>
									Effect.gen(function* () {
										reportDeadLetterFailure({
											stage: 'purge',
											queue: queue.name,
											error,
										})
										return yield* Effect.fail(
											new Error(`Purge failed for queue=${queue.name}.`, {
												cause: error,
											}),
										)
									}),
								),
							)
							const { messageIds, remainingCount } = purged
							for (let i = 0; i < messageIds.length; i += auditWriteChunkSize) {
								yield* Effect.forEach(
									messageIds.slice(i, i + auditWriteChunkSize),
									(messageId) =>
										legacy('logAuditEvent', () =>
											logAuditEvent({
												db: auditDatabaseFromEnv(ctx.env),
												category: 'admin',
												action: 'adminDeadLetterQueuePurge',
												result: 'success',
												email: admin.email,
												path: '/mcp',
												reason: deadLetterAuditReason({
													queue: queue.name,
													message_id: messageId,
													outcome: 'purged',
												}),
											}),
										),
									{ concurrency: 'unbounded', discard: true },
								)
							}
							return {
								queue: queue.name,
								purged_count: messageIds.length,
								message_ids: messageIds,
								remaining_count: remainingCount,
								outcome: 'purged' as const,
							}
						}),
						{
							successReason: (result) =>
								deadLetterAuditReason({
									queue: result.queue,
									purged_count: result.purged_count,
									remaining_count: result.remaining_count,
									outcome: result.outcome,
								}),
						},
					)
				}),
			)
		},
	},
)
