import {
	exactMatchHybridMinScoreGap,
	exactMatchHybridMinTopScore,
} from './search-constants.ts'
import type { SearchMatch } from './search-format-types.ts'
import { buildEntityRef } from './search-format-helpers.ts'
import type { JevScoredCandidate } from './search-jev-rerank.ts'
import type { JevSearchRerankOutcome, SearchCandidate } from './search-types.ts'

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

function finalScoreForMatch(
	rankedCandidates: ReadonlyArray<SearchCandidate>,
	match: SearchMatch | undefined,
): number | null {
	if (!match) return null
	const candidate = rankedCandidates.find((entry) => entry.match === match)
	return candidate?.scoreComponents.final ?? null
}

function candidateKey(candidate: SearchCandidate): string {
	return `${candidate.type}\n${candidate.id}`
}

/**
 * `search-confident-match-detail`: entity refs for returned matches that are
 * very likely exactly what was searched for. When Jev ran, every match Jev
 * marked `exactMatch` qualifies (any entity kind). When Jev did not run, only
 * a clear hybrid winner qualifies.
 */
export function selectExactMatchEntities(input: {
	matches: ReadonlyArray<SearchMatch>
	rankedCandidates: ReadonlyArray<SearchCandidate>
	jevOutcome: JevSearchRerankOutcome
	jevScored?: ReadonlyArray<JevScoredCandidate>
}): Array<string> {
	const exactMatches: Array<SearchMatch> = []
	if (input.jevOutcome === 'applied') {
		const markedKeys = new Set(
			(input.jevScored ?? [])
				.filter((entry) => entry.exactMatch)
				.map((entry) => candidateKey(entry.candidate)),
		)
		for (const match of input.matches) {
			const candidate = input.rankedCandidates.find(
				(entry) => entry.match === match,
			)
			if (candidate && markedKeys.has(candidateKey(candidate))) {
				exactMatches.push(match)
			}
		}
	} else {
		const [top, second] = input.matches
		const topScore = finalScoreForMatch(input.rankedCandidates, top)
		// The runner-up comes from the full ranked pool, not the returned
		// page, so `limit: 1` cannot hide a tie.
		const secondScore =
			finalScoreForMatch(input.rankedCandidates, second) ??
			input.rankedCandidates.find(
				(entry) => entry.match !== top && entry.type !== 'domain',
			)?.scoreComponents.final ??
			null
		if (
			top &&
			top.type !== 'domain' &&
			topScore != null &&
			topScore >= exactMatchHybridMinTopScore &&
			topScore - (secondScore ?? 0) >= exactMatchHybridMinScoreGap
		) {
			exactMatches.push(top)
		}
	}
	return exactMatches.flatMap((match) => {
		const ref = exactMatchEntityRef(match)
		return ref ? [ref] : []
	})
}
