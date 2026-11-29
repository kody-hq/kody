import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import {
	OutboundCallError,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	getFeatureFlagExposureRecording,
	mcpEventsExtensionFlagKey,
	type FeatureFlagKey,
} from '#universal/feature-flags/registry.ts'
import {
	recordFeatureFlagExposures,
	type FeatureFlagExposureEnv,
} from './exposure.ts'
import type { FeatureFlagEvaluation } from './service.ts'

export type McpEventsClientsExposureInput = {
	env: FeatureFlagExposureEnv
	stableUserId: string | null | undefined
	/** Same evaluation that gated `registerMcpEvents`. */
	evaluation: FeatureFlagEvaluation
	/** Override for tests; defaults to the MCP Events extension flag. */
	flagKey?: FeatureFlagKey
}

/**
 * Record one MCP-events-clients exposure. Never throws: registration must
 * not fail because attribution failed.
 */
export const recordMcpEventsClientsFlagExposure = Effect.fn(
	'feature-flags.mcp-events-clients-exposure.recordMcpEventsClientsFlagExposure',
)(function* (input: McpEventsClientsExposureInput) {
	return yield* Effect.gen(function* () {
		const stableUserId = input.stableUserId?.trim() ?? ''
		if (!stableUserId) return undefined
		const flagKey = input.flagKey ?? mcpEventsExtensionFlagKey
		if (getFeatureFlagExposureRecording(flagKey) !== 'mcp-events-clients') {
			return undefined
		}
		yield* recordFeatureFlagExposures(input.env, {
			stableUserId,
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
				console.warn('mcp-events-clients-exposure-failed', error)
			}),
		),
	)
})
