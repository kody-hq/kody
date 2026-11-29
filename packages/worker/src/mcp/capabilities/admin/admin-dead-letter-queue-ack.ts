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
import { reportDeadLetterFailure } from '#worker/dead-letter/report.ts'
import { deleteParkedDeadLetterMessage } from '#worker/dead-letter/store.ts'
import {
	deadLetterAuditReason,
	deadLetterMessageIdSchema,
	deadLetterQueueNameSchema,
	requireDeadLetterQueue,
} from './dead-letter-queue-shared.ts'

const inputSchema = z.object({
	queue: deadLetterQueueNameSchema,
	message_id: deadLetterMessageIdSchema,
})

const outputSchema = z.object({
	queue: z.string(),
	message_id: z.string(),
	outcome: z.literal('acked'),
})

export const adminDeadLetterQueueAckCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		destructive: true,
		name: 'adminDeadLetterQueueAck',
		contextRuns: 'deny',
		description:
			'Ack (purge) one parked dead-letter message by id: permanently deletes it without replaying. Use after the failure has been triaged and the work is redone or not needed. Admin-only and audit-logged.',
		keywords: ['admin', 'dead letter queue', 'dlq', 'ack', 'purge', 'delete'],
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
						'adminDeadLetterQueueAck',
						Effect.gen(function* () {
							const deleted: boolean = yield* legacy(
								'deleteParkedDeadLetterMessage',
								() =>
									deleteParkedDeadLetterMessage(ctx.env.APP_DB, {
										deadLetterQueue: queue.name,
										messageId: args.message_id,
									}),
							).pipe(
								catchThrown((error) =>
									Effect.gen(function* () {
										reportDeadLetterFailure({
											stage: 'ack',
											queue: queue.name,
											messageId: args.message_id,
											error,
										})
										return yield* Effect.fail(
											new Error(`Ack failed for ${ids}.`, { cause: error }),
										)
									}),
								),
							)
							if (!deleted) {
								return yield* Effect.fail(
									new McpCallerError(`Dead-letter message not found: ${ids}.`),
								)
							}
							return {
								queue: queue.name,
								message_id: args.message_id,
								outcome: 'acked' as const,
							}
						}),
						{
							successReason: (result) =>
								deadLetterAuditReason({
									queue: result.queue,
									message_id: result.message_id,
									outcome: result.outcome,
								}),
						},
					)
				}),
			)
		},
	},
)
