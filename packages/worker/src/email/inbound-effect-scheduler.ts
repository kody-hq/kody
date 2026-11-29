// effect-edge: schedules background email work through Cloudflare ExecutionContext.waitUntil
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { processInboundDeliveryEffects } from './inbound-effects.ts'

export const scheduleInboundDeliveryEffects = Effect.fn(
	'inbound-effect-scheduler.scheduleInboundDeliveryEffects',
)(function* (input: {
	env: Parameters<typeof processInboundDeliveryEffects>[0]['env']
	userId: OwnerId
	deliveryId: string
	expectedFinalizationToken?: string
	durationMs?: number
	ctx?: ExecutionContext
	logLabel: string
}) {
	const waitUntil = input.ctx
		? (promise: Promise<unknown>) => input.ctx!.waitUntil(promise)
		: undefined
	const task = processInboundDeliveryEffects({
		env: input.env,
		userId: input.userId,
		deliveryId: input.deliveryId,
		expectedFinalizationToken: input.expectedFinalizationToken,
		durationMs: input.durationMs,
		waitUntil,
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => console.error(input.logLabel, Cause.squash(cause))),
		),
	)
	if (input.ctx) {
		input.ctx.waitUntil(runEdge(task))
		return
	}
	yield* task
})
