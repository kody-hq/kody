/**
 * Isolate-local per-conversation search counters for the
 * `search-confident-match-detail` cohort (`kody_mcp_search_events` schema in
 * `docs/contributing/architecture/usage-metering.md#mcp-search-duration`).
 *
 * Metrics split by the flag cohort of the session's ranked search:
 *
 * - `search_calls_per_session`: search calls (ranked and entity detail) in
 *   one conversation, counted from its first ranked search (which sets the
 *   cohort). Each MCP search point carries the running count as double19
 *   and the cohort in blob6; the first ranked call has double19 = 1, so
 *   calls divided by first calls is the per-session mean. Entity calls
 *   before any ranked search have no cohort and carry double19 = 0.
 * - `search_followup_entity_lookups`: a `search({ entity })` in the same
 *   conversation after a ranked `search({ query })`. Written as blob9
 *   (`followup`) on the entity point, and as the observe-only usage event
 *   `search_followup_entity_lookup` (the flag's successMetric, so the admin
 *   flag readout compares on and off).
 *
 * ```sql
 * SELECT blob6 AS cohort,
 *   SUM(_sample_interval * IF(blob9 = 'followup', 1, 0)) AS search_followup_entity_lookups,
 *   SUM(_sample_interval) / SUM(_sample_interval * IF(double19 = 1, 1, 0)) AS search_calls_per_session
 * FROM kody_mcp_search_events
 * WHERE timestamp > NOW() - INTERVAL '7' DAY AND double19 > 0
 * GROUP BY cohort
 * ```
 *
 * Session state is isolate-local and keyed by caller and conversation id,
 * so a conversation that moves isolates restarts its count. That undercounts
 * follow-ups equally in both cohorts, which keeps the on/off comparison fair.
 */

export const searchCallsPerSessionMetric = 'search_calls_per_session'
export const searchFollowupEntityLookupsMetric =
	'search_followup_entity_lookups'

export type SearchMetricsCohort = 'on' | 'off'

type SearchSessionState = {
	searchCalls: number
	rankedCohort: SearchMetricsCohort | null
	lastSeenAtMs: number
}

const searchSessionIdleMs = 30 * 60_000
const maxSearchSessions = 2_000
const searchSessions = new Map<string, SearchSessionState>()

export type SearchSessionObservation = {
	searchCalls: number
	/** Cohort of the session's latest ranked search, when it had one. */
	cohort: SearchMetricsCohort | null
	followupEntityLookup: boolean
}

export function observeSearchSessionCall(input: {
	callerId: string
	conversationId: string
	kind: 'ranked' | 'entity'
	confidentMatchDetail?: boolean
	nowMs?: number
}): SearchSessionObservation {
	const nowMs = input.nowMs ?? Date.now()
	const key = `${input.callerId}\n${input.conversationId}`
	const previous = searchSessions.get(key)
	const current =
		previous && nowMs - previous.lastSeenAtMs < searchSessionIdleMs
			? previous
			: { searchCalls: 0, rankedCohort: null, lastSeenAtMs: nowMs }
	const followupEntityLookup =
		input.kind === 'entity' && current.rankedCohort !== null
	const counted = input.kind === 'ranked' || current.rankedCohort !== null
	const next: SearchSessionState = {
		searchCalls: current.searchCalls + (counted ? 1 : 0),
		rankedCohort:
			input.kind === 'ranked'
				? input.confidentMatchDetail
					? 'on'
					: 'off'
				: current.rankedCohort,
		lastSeenAtMs: nowMs,
	}
	searchSessions.delete(key)
	searchSessions.set(key, next)
	if (searchSessions.size > maxSearchSessions) {
		const oldest = searchSessions.keys().next().value
		if (oldest !== undefined) searchSessions.delete(oldest)
	}
	return {
		searchCalls: next.searchCalls,
		cohort: next.rankedCohort,
		followupEntityLookup,
	}
}
