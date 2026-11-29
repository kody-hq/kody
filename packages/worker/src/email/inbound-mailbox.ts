// effect-edge: schedules mailbox background work through Cloudflare ExecutionContext.waitUntil
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import {
	outboundCause,
	queueSend,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { isSystemEmailOwner } from './email-owner.ts'
import { processInboundDeliveryEffects } from './inbound-effects.ts'
import { buildInboundDeliveryEffectsQueueMessage } from './inbound-effects-queue.ts'
import type { EmailReportingEnv } from './reporting-events.ts'

/**
 * Env surface for inbound Mailbox terminal coordination.
 * Mailbox owns USER inbound delivery state and graph storage.
 */
export type InboundMailboxEnv = Pick<
	Env,
	| 'APP_DB'
	| 'BUNDLE_ARTIFACTS_KV'
	| 'APP_BASE_URL'
	| 'USAGE_EVENTS'
	| 'USER_METER'
	| 'MAILBOX'
	| 'EMAIL_EVENTS'
> &
	Partial<Pick<Env, 'PACKAGE_EVENTS_DISPATCH_QUEUE'>> &
	EmailReportingEnv

export type InboundReceivedTerminalWorkInput = {
	env: InboundMailboxEnv
	userId: OwnerId
	messageId: string
	deliveryId: string
	expectedFinalizationToken?: string
	durationMs?: number
	ctx?: ExecutionContext
	logLabel: string
}

export type InboundRejectedTerminalWorkInput = {
	env: InboundMailboxEnv
	userId: OwnerId
	deliveryId: string
	ctx?: ExecutionContext
}

/**
 * One ordered received-terminal task:
 * 1) the graph and delivery terminal are already durable in Mailbox
 * 2) enqueue Mailbox-authoritative inbound delivery effects on the package
 *    events Queue so subscription handlers run in a consumer invocation
 *    instead of the Email Routing invocation; run them inline when the Queue
 *    binding is absent (local dev, preview) or the enqueue fails
 *
 * Attach to `ctx.waitUntil` when present; otherwise await. Catch/log once so
 * Mailbox/effects failures never throw into Email Routing.
 * `system:email` is skipped (caller keeps the effects-only system path).
 */
export const scheduleInboundReceivedTerminalWork = Effect.fn(
	'inbound-mailbox.scheduleInboundReceivedTerminalWork',
)(function* (input: InboundReceivedTerminalWorkInput) {
	if (isSystemEmailOwner(input.userId)) return

	const nestedWaitUntil = input.ctx
		? (promise: Promise<unknown>) => {
				input.ctx!.waitUntil(promise)
			}
		: undefined

	const task = Effect.gen(function* () {
		const queue = input.env.PACKAGE_EVENTS_DISPATCH_QUEUE
		if (queue) {
			const outcome1 = yield* Effect.gen(function* () {
				yield* queueSend(
					'inbound-mailbox.operation.enqueue-delivery-effects',
					() =>
						queue.send(
							buildInboundDeliveryEffectsQueueMessage({
								userId: input.userId,
								deliveryId: input.deliveryId,
								expectedFinalizationToken: input.expectedFinalizationToken,
								durationMs: input.durationMs,
							}),
						),
				).pipe(Effect.mapError(outboundCause))
				return { kind: 'return' as const, value: undefined }
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.sync(() => {
						const error = Cause.squash(cause)

						console.error('inbound-delivery-effects-enqueue-failed', {
							userId: input.userId,
							deliveryId: input.deliveryId,
							error,
						})

						return { kind: 'next' as const }
					}),
				),
			)
			if (outcome1.kind === 'return') return outcome1.value
		}
		yield* processInboundDeliveryEffects({
			env: input.env,
			userId: input.userId,
			deliveryId: input.deliveryId,
			expectedFinalizationToken: input.expectedFinalizationToken,
			durationMs: input.durationMs,
			waitUntil: nestedWaitUntil,
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				const error = Cause.squash(cause)
				console.error(input.logLabel, error)
			}),
		),
	)

	if (input.ctx) {
		input.ctx.waitUntil(runEdge(task))
		return
	}
	yield* task
})

/**
 * Rejected USER delivery state is already durable in Mailbox. Keep this
 * no-op coordinator so callers can preserve their terminal scheduling shape.
 */
export const scheduleInboundRejectedTerminalWork = Effect.fn(
	'inbound-mailbox.scheduleInboundRejectedTerminalWork',
)((input: InboundRejectedTerminalWorkInput) =>
	Effect.sync(() => {
		if (isSystemEmailOwner(input.userId)) return
		if (input.ctx) input.ctx.waitUntil(runEdge(Effect.void))
	}),
)
