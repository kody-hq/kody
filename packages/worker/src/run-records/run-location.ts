import {
	ranOnFromMetadata,
	type RoutingAttempt,
} from '#worker/execution-contexts/routing.ts'
import type { RunLocation } from '#universal/run-locations.ts'

export type { RunLocation }

/** Run metadata key the CLI stamps on `kody execute --local` runs. */
export const localExecuteRanOnMetadataKey = 'ranOn'

export const localExecuteRanOnMetadata = {
	kind: 'local',
	id: 'local',
	name: 'CLI --local',
} as const

export type RunLocationFallback = {
	/** Execution context id the run tried before it finished on Kody cloud. */
	from: string
	fromName: string
	reason: RoutingAttempt['outcome']
}

export type ResolvedRunLocation = {
	location: RunLocation
	fallback: RunLocationFallback | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Reads run metadata as the place the run finished. */
export function runLocationFromMetadata(
	metadata: Record<string, unknown>,
): ResolvedRunLocation {
	const stamped = metadata[localExecuteRanOnMetadataKey]
	if (isRecord(stamped) && stamped.kind === 'local') {
		return { location: { ...localExecuteRanOnMetadata }, fallback: null }
	}
	const ranOn = ranOnFromMetadata(metadata['executionContext'])
	if (ranOn.kind === 'context') {
		return {
			location: { kind: 'context', id: ranOn.id, name: ranOn.name },
			fallback: null,
		}
	}
	const passed = ranOn.fellBackToCloud
		? ranOn.attempts.find(
				(attempt) => attempt.target !== 'cloud' && attempt.outcome !== 'ran',
			)
		: undefined
	return {
		location: { kind: 'cloud', id: 'cloud', name: 'Kody cloud' },
		fallback: passed
			? {
					from: passed.target,
					fromName: passed.name ?? passed.target,
					reason: passed.outcome,
				}
			: null,
	}
}

/** Aggregate key for a location: `cloud`, `local`, or `context:<id>`. */
export function runLocationKey(location: RunLocation) {
	return location.kind === 'context' ? `context:${location.id}` : location.kind
}

/** Inverse of {@link runLocationKey}; null for an unknown key. */
export function parseRunLocationKey(
	key: string,
): { kind: RunLocation['kind']; id: string } | null {
	if (key === 'cloud') return { kind: 'cloud', id: 'cloud' }
	if (key === 'local') return { kind: 'local', id: 'local' }
	if (key.startsWith('context:') && key.length > 'context:'.length) {
		return { kind: 'context', id: key.slice('context:'.length) }
	}
	return null
}
