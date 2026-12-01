/** Where a run finished: Kody cloud, one execution context, or CLI --local. */
export type RunLocation =
	| { kind: 'cloud'; id: 'cloud'; name: 'Kody cloud' }
	| { kind: 'local'; id: 'local'; name: 'CLI --local' }
	| { kind: 'context'; id: string; name: string }

/** One summed aggregate row for the "Where runs happened" window. */
export type RunLocationCount = {
	/** `cloud`, `local`, or `context:<id>`. */
	ranOn: string
	status: 'success' | 'error'
	/** Context id a cloud run passed over before finishing on cloud. */
	fallbackFrom: string
	fallbackReason: string
	name: string
	count: number
}

export type RegisteredRunContext = {
	id: string
	name: string
	offline: boolean
}

type RunLocationFallbackReason = 'offline' | 'busy' | 'declined' | 'unavailable'

export type RunLocationRow = {
	kind: 'context' | 'local' | 'cloud'
	id: string
	name: string
	runs: number
	errors: number
	offline: boolean
	/** Context rows: runs that skipped this context and finished on cloud. */
	fellBackToCloud: number
	/** Cloud row: runs that finished here after a context passed. */
	fallbackRuns: number
	/** Cloud row: how many contexts those fallbacks came from. */
	fallbackSources: number
	/** Cloud row: the context those fallbacks came from, when only one. */
	fallbackFromName: string | null
	fallbackReason: RunLocationFallbackReason | null
}

export type RunLocations = {
	totalRuns: number
	/** Registered contexts plus any that still have runs, most runs first. */
	contexts: Array<RunLocationRow>
	hasContexts: boolean
	/** The registered context list could not be read, so setup advice is hidden. */
	contextsUnavailable: boolean
	local: RunLocationRow
	cloud: RunLocationRow
	/** Largest row across every context, local, and cloud. */
	maxRuns: number
}

/** Contexts shown before the "Show N more" expander. */
const runLocationsVisibleContexts = 5

/** Error share at or above this is shown in the danger color. */
export const runLocationsDangerErrorRate = 0.1

function emptyRow(
	kind: RunLocationRow['kind'],
	id: string,
	name: string,
): RunLocationRow {
	return {
		kind,
		id,
		name,
		runs: 0,
		errors: 0,
		offline: false,
		fellBackToCloud: 0,
		fallbackRuns: 0,
		fallbackSources: 0,
		fallbackFromName: null,
		fallbackReason: null,
	}
}

/** Mixed reasons for one context read as neutral "was unavailable". */
function mergeFallbackReason(
	current: RunLocationFallbackReason | null,
	reason: string,
): RunLocationFallbackReason {
	const next = fallbackReason(reason)
	return current === null || current === next ? next : 'unavailable'
}

function fallbackReason(reason: string): RunLocationFallbackReason {
	if (reason === 'busy') return 'busy'
	if (reason === 'rejected' || reason === 'paused') return 'declined'
	if (reason === 'offline') return 'offline'
	return 'unavailable'
}

/** Folds aggregate rows and registered contexts into the Overview model. */
export function buildRunLocations(input: {
	counts: Array<RunLocationCount>
	/** `null` when the registered context list could not be read. */
	contexts: Array<RegisteredRunContext> | null
}): RunLocations {
	const contexts = new Map<string, RunLocationRow>()
	for (const context of input.contexts ?? []) {
		contexts.set(context.id, {
			...emptyRow('context', context.id, context.name),
			offline: context.offline,
		})
	}
	const contextRow = (id: string, name: string) => {
		let row = contexts.get(id)
		if (!row) {
			row = emptyRow('context', id, name || id)
			contexts.set(id, row)
		}
		return row
	}
	for (const count of input.counts) {
		if (count.ranOn.startsWith('context:')) {
			contextRow(count.ranOn.slice('context:'.length), count.name)
		}
	}
	const local = emptyRow('local', 'local', 'CLI --local')
	const cloud = emptyRow('cloud', 'cloud', 'Kody cloud')
	const fallbackSources = new Map<
		string,
		{ name: string; count: number; reason: RunLocationFallbackReason | null }
	>()
	for (const count of input.counts) {
		const row =
			count.ranOn === 'cloud'
				? cloud
				: count.ranOn === 'local'
					? local
					: count.ranOn.startsWith('context:')
						? contextRow(count.ranOn.slice('context:'.length), count.name)
						: null
		if (!row) continue
		row.runs += count.count
		if (count.status === 'error') row.errors += count.count
		if (row.kind !== 'cloud' || !count.fallbackFrom) continue
		const source = contexts.get(count.fallbackFrom)
		if (source) {
			source.fellBackToCloud += count.count
			source.fallbackReason = mergeFallbackReason(
				source.fallbackReason,
				count.fallbackReason,
			)
		}
		cloud.fallbackRuns += count.count
		const tally = fallbackSources.get(count.fallbackFrom) ?? {
			name: source?.name ?? count.fallbackFrom,
			count: 0,
			reason: null,
		}
		tally.count += count.count
		tally.reason = mergeFallbackReason(tally.reason, count.fallbackReason)
		fallbackSources.set(count.fallbackFrom, tally)
	}
	const sources = [...fallbackSources.values()]
	cloud.fallbackSources = sources.length
	const [onlySource] = sources
	if (onlySource && sources.length === 1) {
		cloud.fallbackFromName = onlySource.name
		cloud.fallbackReason = onlySource.reason
	}
	const sorted = [...contexts.values()].sort(
		(a, b) => b.runs - a.runs || a.name.localeCompare(b.name),
	)
	const all = [...sorted, local, cloud]
	return {
		totalRuns: all.reduce((sum, row) => sum + row.runs, 0),
		contexts: sorted,
		hasContexts: (input.contexts?.length ?? 0) > 0,
		contextsUnavailable: input.contexts === null,
		local,
		cloud,
		maxRuns: Math.max(0, ...all.map((row) => row.runs)),
	}
}

/** Error share of a row (0 when it has no runs). */
export function runLocationErrorRate(
	row: Pick<RunLocationRow, 'runs' | 'errors'>,
) {
	return row.runs > 0 ? row.errors / row.runs : 0
}

/** Visible contexts and hidden count for the expander. */
export function splitRunLocationContexts(
	contexts: Array<RunLocationRow>,
	expanded: boolean,
) {
	const hidden = Math.max(0, contexts.length - runLocationsVisibleContexts)
	return {
		visible:
			expanded || hidden === 0
				? contexts
				: contexts.slice(0, runLocationsVisibleContexts),
		hidden,
	}
}
