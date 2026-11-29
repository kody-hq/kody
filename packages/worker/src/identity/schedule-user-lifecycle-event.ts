// effect-edge: Cloudflare waitUntil requires a Promise for detached lifecycle dispatch
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Result from 'effect/Result'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { waitUntil } from 'cloudflare:workers'
import { dispatchUserLifecycleSubscriptionEvent } from './user-lifecycle-package-subscriptions.ts'
import {
	buildUserCreatedEvent,
	buildUserDeletedEvent,
	buildUserGuestClaimedEvent,
	type UserCreatedGuest,
	type UserCreatedSource,
	type UserLifecycleIdentity,
} from './user-lifecycle-subscription-event.ts'
import type { FirstTouchAttribution } from '#universal/first-touch-attribution.ts'

type UserLifecycleScheduleEnv = Pick<
	Env,
	'APP_DB' | 'BUNDLE_ARTIFACTS_KV' | 'APP_BASE_URL'
>

type UserLifecycleEventInput = Parameters<
	typeof dispatchUserLifecycleSubscriptionEvent
>[0]['event']

function warnDispatchFailed(event: UserLifecycleEventInput, error: unknown) {
	console.warn('user-lifecycle-subscription-dispatch-failed', {
		event: event.event,
		userId: event.user.id,
		error,
	})
}

/** Never throws and never blocks the caller: the account change already committed. */
function scheduleUserLifecycleSubscriptionEvent(input: {
	env: UserLifecycleScheduleEnv
	event: UserLifecycleEventInput
}) {
	const dispatch = Effect.suspend(() =>
		dispatchUserLifecycleSubscriptionEvent(input),
	).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => warnDispatchFailed(input.event, Cause.squash(cause))),
		),
	)
	const result = Result.try({
		try: () => waitUntil(runEdge(dispatch)),
		catch: (error) => error,
	})
	if (Result.isFailure(result)) warnDispatchFailed(input.event, result.failure)
}

export const scheduleUserCreatedEvent = Effect.fn(
	'schedule-user-lifecycle-event.scheduleUserCreatedEvent',
)(function* (input: {
	env: UserLifecycleScheduleEnv
	user: UserLifecycleIdentity
	source: UserCreatedSource
	createdAt?: string
	attribution?: FirstTouchAttribution | null
	guest?: UserCreatedGuest
}) {
	scheduleUserLifecycleSubscriptionEvent({
		env: input.env,
		event: buildUserCreatedEvent({
			user: input.user,
			source: input.source,
			createdAt:
				input.createdAt ??
				new Date(yield* Clock.currentTimeMillis).toISOString(),
			attribution: input.attribution,
			guest: input.guest,
		}),
	})
})

export const scheduleUserDeletedEvent = Effect.fn(
	'schedule-user-lifecycle-event.scheduleUserDeletedEvent',
)(function* (input: {
	env: UserLifecycleScheduleEnv
	user: UserLifecycleIdentity
	/** The account's `users.created_at`, read before the row is removed. */
	createdAt: string
	deletedAt?: string
}) {
	scheduleUserLifecycleSubscriptionEvent({
		env: input.env,
		event: buildUserDeletedEvent({
			user: input.user,
			createdAt: input.createdAt,
			deletedAt:
				input.deletedAt ??
				new Date(yield* Clock.currentTimeMillis).toISOString(),
		}),
	})
})

export function scheduleGuestClaimedEvent(
	input: {
		env: UserLifecycleScheduleEnv
	} & Parameters<typeof buildUserGuestClaimedEvent>[0],
) {
	const { env, ...event } = input
	const result2 = Result.try({
		try: () => {
			scheduleUserLifecycleSubscriptionEvent({
				env,
				event: buildUserGuestClaimedEvent(event),
			})
		},
		catch: (error) => error,
	})
	if (Result.isFailure(result2)) {
		const error = result2.failure
		console.warn('user-lifecycle-subscription-dispatch-failed', {
			event: 'user.guest_claimed',
			userId: event.user.id,
			error,
		})
	}
}
