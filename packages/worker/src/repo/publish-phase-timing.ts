import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'

export const publishExternalPushPhaseNames = [
	'clone',
	'checks/typecheck',
	'checks/bundle',
	'rebuild',
	'dependents',
] as const

export type PublishExternalPushPhase =
	(typeof publishExternalPushPhaseNames)[number]

/**
 * Stable capability-result field names for coarse
 * `packagePublishExternalPush` phase timings. Omitted keys mean that phase
 * did not run on this result. `checks_bundle_ms` and `rebuild_ms` stay
 * separate.
 */
export const publishPhaseTimingFields = [
	'clone_ms',
	'checks_typecheck_ms',
	'checks_bundle_ms',
	'rebuild_ms',
	'dependents_ms',
	'total_ms',
] as const

export type PublishPhaseTimingField = (typeof publishPhaseTimingFields)[number]

export type PublishPhaseTimings = {
	[K in PublishPhaseTimingField]?: number
}

export function publishPhaseTimingField(
	phase: PublishExternalPushPhase,
): Exclude<PublishPhaseTimingField, 'total_ms'> {
	switch (phase) {
		case 'clone':
			return 'clone_ms'
		case 'checks/typecheck':
			return 'checks_typecheck_ms'
		case 'checks/bundle':
			return 'checks_bundle_ms'
		case 'rebuild':
			return 'rebuild_ms'
		case 'dependents':
			return 'dependents_ms'
		default: {
			const exhaustive: never = phase
			throw new Error(`Unexpected publish phase: ${String(exhaustive)}`)
		}
	}
}

export function recordPublishPhaseTiming(
	timings: PublishPhaseTimings,
	phase: PublishExternalPushPhase,
	durationMs: number,
) {
	timings[publishPhaseTimingField(phase)] = durationMs
}

export function mergePublishPhaseTimings(
	...parts: Array<PublishPhaseTimings | undefined>
): PublishPhaseTimings {
	const merged: PublishPhaseTimings = {}
	for (const part of parts) {
		if (!part) continue
		for (const field of publishPhaseTimingFields) {
			const value = part[field]
			if (value !== undefined) {
				merged[field] = value
			}
		}
	}
	return merged
}

export function withPublishAttemptTotalMs(
	timings: PublishPhaseTimings,
	startedAt: number,
	endedAt = Clock.Clock.defaultValue().currentTimeMillisUnsafe(),
): PublishPhaseTimings {
	return {
		...timings,
		total_ms: Math.max(0, endedAt - startedAt),
	}
}

export function attachPublishPhaseTimings<
	T extends { status: string; phase_timings?: PublishPhaseTimings },
>(result: T, phaseTimings: PublishPhaseTimings): T {
	if (result.status !== 'already_published' && result.status !== 'published') {
		return result
	}
	if (Object.keys(phaseTimings).length === 0) {
		return result
	}
	return {
		...result,
		phase_timings: phaseTimings,
	}
}

export function logPublishExternalPushPhase(input: {
	phase: PublishExternalPushPhase
	durationMs: number
	sourceId?: string
	publishedCommit?: string
}) {
	console.info(
		JSON.stringify({
			message: 'packagePublishExternalPush phase',
			phase: input.phase,
			durationMs: input.durationMs,
			...(input.sourceId ? { sourceId: input.sourceId } : {}),
			...(input.publishedCommit
				? { publishedCommit: input.publishedCommit }
				: {}),
		}),
	)
}

export const timePublishExternalPushPhase = Effect.fn(
	'publish-phase-timing.timePublishExternalPushPhase',
)(function* <T>(
	input: {
		phase: PublishExternalPushPhase
		sourceId?: string
		publishedCommit?: string
		timings?: PublishPhaseTimings
	},
	work: () => Promise<T>,
) {
	const startedAt = yield* Clock.currentTimeMillis
	const result = yield* Effect.result(
		outbound('PublishExternalPush.phase', work, {
			timeout: Number.POSITIVE_INFINITY,
		}).pipe(Effect.mapError(outboundCause)),
	)
	const durationMs = (yield* Clock.currentTimeMillis) - startedAt
	logPublishExternalPushPhase({
		phase: input.phase,
		durationMs,
		...(input.sourceId ? { sourceId: input.sourceId } : {}),
		...(input.publishedCommit
			? { publishedCommit: input.publishedCommit }
			: {}),
	})
	if (input.timings) {
		recordPublishPhaseTiming(input.timings, input.phase, durationMs)
	}
	if (Result.isFailure(result)) return yield* Effect.fail(result.failure)
	return { value: result.success, durationMs }
})
