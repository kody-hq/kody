import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import type { EcpPublishBuildSource } from '@kody-internal/shared/execution-context-protocol/index.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { computeEffectivePermissions } from '#worker/authorization/authorize.ts'
import {
	assertNever,
	deadlineFailure,
	type DeadlineFailure,
} from '#worker/outbound/typed-failure.ts'
import {
	DeadlineExceededError,
	outboundTimeoutMs,
} from '@kody-internal/shared/with-deadline.ts'
import { ExecutionContextError } from './errors.ts'
import { routeExecute } from './routing.ts'

type DeadlineClock = {
	setTimer(ms: number, onExpire: () => void): () => void
}

const withBuildDeadline = <A, E>(
	effect: (signal: AbortSignal) => Effect.Effect<A, E>,
	label: string,
	timeoutMs: number,
	clock?: DeadlineClock,
) =>
	Effect.gen(function* () {
		const failure = new DeadlineExceededError(label, timeoutMs)
		if (!(timeoutMs > 0)) return yield* Effect.fail(failure)
		const controller = new AbortController()
		const expire = Effect.sync(() => controller.abort(failure)).pipe(
			Effect.andThen(Effect.fail(failure)),
		)
		const work = Effect.suspend(() => effect(controller.signal))
		if (!clock) {
			return yield* work.pipe(
				Effect.timeoutOrElse({ duration: timeoutMs, orElse: () => expire }),
			)
		}
		const elapsed = yield* Deferred.make<void>()
		const cancel = clock.setTimer(timeoutMs, () => {
			Deferred.doneUnsafe(elapsed, Effect.void)
		})
		return yield* Effect.raceFirst(
			work,
			Deferred.await(elapsed).pipe(Effect.andThen(expire)),
		).pipe(Effect.ensuring(Effect.sync(cancel)))
	})

/** Why a publish build could not run on an execution context. */
export type RoutePublishBuildFailure =
	| { kind: 'needs_person' }
	| { kind: 'context_run_caller' }
	| { kind: 'no_context_available' }
	| { kind: 'context_timed_out'; contextName: string | null }
	| DeadlineFailure

export function mapRoutePublishBuildFailure(
	failure: RoutePublishBuildFailure,
): ExecutionContextError {
	switch (failure.kind) {
		case 'needs_person':
			return new ExecutionContextError({
				status: 401,
				code: 'insufficient_scope',
				message: 'Building on an execution context needs a signed-in person.',
			})
		case 'context_run_caller':
			return new ExecutionContextError({
				status: 403,
				code: 'insufficient_scope',
				message:
					'A context run cannot start a publish build. Run `kody package publish --build context` from your own machine.',
			})
		case 'no_context_available':
			return new ExecutionContextError({
				status: 409,
				code: 'execution_context_unavailable',
				message:
					'No execution context you operate could take this publish build. Start one with `kody context start`, or build on this machine with `kody package publish --build local`.',
			})
		case 'context_timed_out':
			return new ExecutionContextError({
				status: 504,
				code: 'execution_context_unavailable',
				message: `The publish build on ${failure.contextName} did not finish in time.`,
			})
		case 'deadline_exceeded':
			return new ExecutionContextError({
				status: 503,
				code: 'execution_context_unavailable',
				message: `Kody storage did not answer in time (${failure.label} exceeded ${failure.timeoutMs}ms). Run the publish again in a moment.`,
			})
		default:
			return assertNever(failure, 'route publish build failure')
	}
}

/**
 * Routes a publish builder run through the `execute` chain and lease path.
 *
 * See `routeExecute` for eligibility checks. A named context is the sole
 * target. When the chain selects cloud, `fallbackToCloud` lets the caller
 * handle that outcome.
 */
export const routePublishBuild = Effect.fn(
	'route-publish-build.routePublishBuild',
)(function* (input: {
	env: Env
	request: RequestContext
	apiUrl: string
	context: string | null
	source: EcpPublishBuildSource
	limits: { timeoutMs: number; memoryMb: number }
	/** Ceiling for the whole routed run; sits past `limits.timeoutMs`. */
	runDeadlineMs: number
	fallbackToCloud?: boolean
	signal?: AbortSignal
	clock?: DeadlineClock
}): Effect.fn.Return<
	| RoutePublishBuildFailure
	| { kind: 'cloud' }
	| {
			kind: 'context'
			result: Extract<
				Effect.Success<ReturnType<typeof routeExecute>>,
				{ kind: 'ran' }
			>['result']
			contextName: string
	  },
	unknown
> {
	const request = input.request
	const actor = request.actor
	if (!actor) return { kind: 'needs_person' }
	if (request.credential.kind === 'execution-context-run') {
		return { kind: 'context_run_caller' }
	}
	const outcome = yield* Effect.gen(function* () {
		const profileAccess = request.credential.profileId
			? yield* withBuildDeadline(
					() =>
						// oxlint-disable-next-line kody-custom/require-outbound-deadline -- withBuildDeadline bounds the Effect without leaving its fiber.
						computeEffectivePermissions({
							env: input.env,
							request,
						}),
					'publish_build.effective_permissions',
					outboundTimeoutMs.d1,
					input.clock,
				)
			: null
		return yield* withBuildDeadline(
			(signal) =>
				// oxlint-disable-next-line kody-custom/require-outbound-deadline -- withBuildDeadline bounds the route and aborts the signal on timeout.
				routeExecute({
					env: input.env,
					request: {
						userId: actor.userId,
						handle: actor.username ?? null,
						orgId: request.org.id,
						orgSlug: request.org.slug ?? null,
						scopes: (request.credential.scopes as Array<string> | null) ?? null,
						credentialKind: request.credential.kind,
						profileAccess,
						profileId: request.credential.profileId ?? null,
					},
					args: input.context ? { context: input.context } : {},
					runId: crypto.randomUUID(),
					runRecord: null,
					code: null,
					params: {},
					credentials: null,
					apiUrl: input.apiUrl,
					waitMs: input.limits.timeoutMs,
					signal: input.signal
						? AbortSignal.any([input.signal, signal])
						: signal,
					publishBuild: {
						source: input.source,
						limits: input.limits,
					},
				}),
			'execution_context.publish_build_run',
			input.runDeadlineMs,
			input.clock,
		)
	}).pipe(
		Effect.catch((error) => {
			const expired = deadlineFailure(error)
			return expired ? Effect.succeed(expired) : Effect.fail(error)
		}),
	)
	if (outcome.kind === 'deadline_exceeded') return outcome
	if (outcome.kind === 'cloud' && input.fallbackToCloud) {
		return { kind: 'cloud' }
	}
	if (outcome.kind === 'cloud' || outcome.kind === 'queued') {
		return { kind: 'no_context_available' }
	}
	if (outcome.kind === 'pending') {
		return { kind: 'context_timed_out', contextName: outcome.metadata.name }
	}
	return {
		kind: 'context',
		result: outcome.result,
		contextName: outcome.metadata.name ?? 'an execution context',
	}
})
