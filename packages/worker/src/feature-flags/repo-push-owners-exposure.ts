import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import {
	OutboundCallError,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	getFeatureFlagExposureRecording,
	repoPushQueueFlagKey,
	type FeatureFlagKey,
} from '#universal/feature-flags/registry.ts'
import {
	recordFeatureFlagExposures,
	type FeatureFlagExposureEnv,
} from './exposure.ts'
import type { FeatureFlagEvaluation } from './service.ts'

export type RepoPushOwnersExposureInput = {
	env: FeatureFlagExposureEnv
	ownerId: string | null | undefined
	/** Same evaluation that routed the push. */
	evaluation: FeatureFlagEvaluation
	/** Override for tests; defaults to the repo push queue flag. */
	flagKey?: FeatureFlagKey
}

/** Record one repo-owner exposure. Never throws: pushes must not fail on attribution. */
export const recordRepoPushOwnersFlagExposure = Effect.fn(
	'feature-flags.repo-push-owners-exposure.recordRepoPushOwnersFlagExposure',
)(function* (input: RepoPushOwnersExposureInput) {
	return yield* Effect.gen(function* () {
		const ownerId = input.ownerId?.trim() ?? ''
		if (!ownerId) return undefined
		const flagKey = input.flagKey ?? repoPushQueueFlagKey
		if (getFeatureFlagExposureRecording(flagKey) !== 'repo-push-owners') {
			return undefined
		}
		yield* recordFeatureFlagExposures(input.env, {
			stableUserId: ownerId,
			evaluations: { [flagKey]: input.evaluation },
			recordingSite: 'dedicated',
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				const failure = Cause.squash(cause)
				const error =
					failure instanceof OutboundCallError
						? outboundCause(failure)
						: failure
				console.warn('repo-push-owners-exposure-failed', error)
			}),
		),
	)
})
