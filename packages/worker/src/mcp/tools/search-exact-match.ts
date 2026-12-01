import {
	confidentMatchMinHybridGap,
	defaultMaxResponseSize,
} from './search-constants.ts'
import type { SearchMatch } from './search-format-types.ts'
import { buildEntityRef } from './search-format-helpers.ts'
import type { JevScoredCandidate } from './search-jev-rerank.ts'
import type { JevSearchRerankOutcome, SearchCandidate } from './search-types.ts'
import {
	extractMeaningfulSearchTokens,
	extractSearchTokens,
} from './understand-search-query.ts'

/** The `search({ entity })` ref for a match; null for domain index rows. */
export function exactMatchEntityRef(match: SearchMatch): string | null {
	switch (match.type) {
		case 'package':
			return buildEntityRef(match.kodyId, 'package', match.exportSubpath)
		case 'capability':
			return buildEntityRef(match.name, 'capability')
		case 'guide':
			return buildEntityRef(match.id, 'guide')
		case 'integration':
			return buildEntityRef(match.integrationName, 'integration')
		case 'mcp-server':
			return buildEntityRef(match.kodyName, 'mcp-server')
		case 'secret':
			return buildEntityRef(match.name, 'secret')
		default:
			return null
	}
}

function candidateKey(candidate: SearchCandidate): string {
	return `${candidate.type}\n${candidate.id}`
}

/** The word plus its plausible singular forms, so plurals match either way. */
function tokenForms(token: string): Array<string> {
	if (token.length <= 3) return [token]
	const forms = [token]
	if (token.endsWith('ies')) forms.push(`${token.slice(0, -3)}y`)
	if (token.endsWith('es')) forms.push(token.slice(0, -2))
	if (token.endsWith('s') && !token.endsWith('ss'))
		forms.push(token.slice(0, -1))
	return forms
}

/**
 * Every meaningful query word (singular or plural) appears in the item's own
 * name, title, or search fields. A mark must name what was searched for.
 */
export function coversQueryTokens(
	candidate: SearchCandidate,
	query: string,
): boolean {
	const queryTokens = extractMeaningfulSearchTokens(query)
	if (queryTokens.length === 0) return false
	const itemTokens = extractSearchTokens(
		[
			candidate.id,
			candidate.title,
			...candidate.searchFields,
			...(candidate.identityFields ?? []),
		].join(' '),
	)
	const itemWords = new Set(itemTokens)
	const itemSingulars = new Set(itemTokens.flatMap(tokenForms))
	// One side must be a form of the other word, so states never meets stats.
	return queryTokens.every(
		(token) =>
			itemSingulars.has(token) ||
			tokenForms(token).some((form) => itemWords.has(form)),
	)
}

/** `hybrid` is the full hybrid pool, so a `limit: 1` page still sees its runner-up. */
function isClearHybridWinner(
	ranked: ReadonlyArray<SearchCandidate>,
	hybrid: ReadonlyArray<SearchCandidate>,
): boolean {
	const top = ranked[0]
	if (!top || hybrid[0] !== top) return false
	const runnerUp = hybrid[1]
	const gap = runnerUp
		? top.scoreComponents.final - runnerUp.scoreComponents.final
		: Number.POSITIVE_INFINITY
	return gap >= confidentMatchMinHybridGap
}

/**
 * `search-confident-match-detail`: entity refs for returned matches that are
 * very likely exactly what was searched for. Every mark must also cover the
 * query words ({@link coversQueryTokens}).
 * - Jev ran: every match Jev marked `exactMatch` qualifies (any entity kind).
 * - Jev skipped on a clear winner: only the hybrid top hit, and only when it
 *   leads by {@link confidentMatchMinHybridGap}.
 */
export function selectExactMatchEntities(input: {
	query: string
	matches: ReadonlyArray<SearchMatch>
	rankedCandidates: ReadonlyArray<SearchCandidate>
	/** Full hybrid pool before the page limit. */
	hybridCandidates: ReadonlyArray<SearchCandidate>
	jevOutcome: JevSearchRerankOutcome
	jevScored?: ReadonlyArray<JevScoredCandidate>
}): Array<string> {
	const marked = selectMarkedCandidates(input).filter((entry) =>
		coversQueryTokens(entry, input.query),
	)
	const markedKeys = new Set(marked.map(candidateKey))
	const exactMatches = input.matches.filter((match) => {
		const candidate = input.rankedCandidates.find(
			(entry) => entry.match === match,
		)
		return candidate != null && markedKeys.has(candidateKey(candidate))
	})
	return exactMatches.flatMap((match) => {
		const ref = exactMatchEntityRef(match)
		return ref ? [ref] : []
	})
}

function selectMarkedCandidates(input: {
	rankedCandidates: ReadonlyArray<SearchCandidate>
	hybridCandidates: ReadonlyArray<SearchCandidate>
	jevOutcome: JevSearchRerankOutcome
	jevScored?: ReadonlyArray<JevScoredCandidate>
}): Array<SearchCandidate> {
	if (input.jevOutcome === 'applied') {
		return (input.jevScored ?? [])
			.filter((entry) => entry.exactMatch)
			.map((entry) => entry.candidate)
	}
	if (
		(input.jevOutcome === 'skipped-clear-winner' ||
			input.jevOutcome === 'skipped-small-pool') &&
		isClearHybridWinner(input.rankedCandidates, input.hybridCandidates)
	) {
		return input.rankedCandidates.slice(0, 1)
	}
	return []
}

/** Default exact-match detail budget: one inlined detail saves a follow-up call. */
export const exactMatchDetailDefaultMaxChars = 8_000

/**
 * Exact-match detail sits beside the ranked list. At the default response
 * size or larger it gets its own budget, so a detail never trims ranked
 * matches; a caller cap below the default keeps detail to half of that cap.
 */
export function resolveExactMatchDetailBudget(
	callerMaxResponseSize: number | undefined,
): { maxChars: number; countsTowardResponseSize: boolean } {
	return callerMaxResponseSize == null ||
		callerMaxResponseSize >= defaultMaxResponseSize
		? {
				maxChars: Math.max(
					exactMatchDetailDefaultMaxChars,
					Math.floor((callerMaxResponseSize ?? 0) / 2),
				),
				countsTowardResponseSize: false,
			}
		: {
				maxChars: Math.floor(callerMaxResponseSize / 2),
				countsTowardResponseSize: true,
			}
}
