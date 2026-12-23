import {
	historyRanOn,
	ranOnFromMetadata,
	type ExecuteRanOn,
	type RoutingAttempt,
} from '#worker/execution-contexts/routing.ts'
import type { RunLocation } from '#universal/run-locations.ts'

export type { RunLocation }

/** Run metadata key the CLI stamps on `kody execute` runs. */
const localExecuteRanOnMetadataKey = 'ranOn'

export const localExecuteRanOnMetadata = {
	kind: 'local',
	id: 'local',
	name: 'Local CLI',
} as const

export type RunHistoryRanOn = ExecuteRanOn | typeof localExecuteRanOnMetadata

type RunLocationFallback = {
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

export function isLocalExecuteRunMetadata(
	metadata: Record<string, unknown>,
): boolean {
	const stamped = metadata[localExecuteRanOnMetadataKey]
	return isRecord(stamped) && stamped.kind === localExecuteRanOnMetadata.kind
}

/** Run-history `metadata.ranOn` for `runList`, `runGet`, and `runUpdate`. */
export function runHistoryRanOn(
	metadata: Record<string, unknown>,
): RunHistoryRanOn | null {
	if (isLocalExecuteRunMetadata(metadata)) {
		return { ...localExecuteRanOnMetadata }
	}
	return historyRanOn(metadata['executionContext'])
}

/** Reads run metadata as the place the run finished. */
export function runLocationFromMetadata(
	metadata: Record<string, unknown>,
): ResolvedRunLocation {
	if (isLocalExecuteRunMetadata(metadata)) {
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
