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

function candidateKey(candidate: SearchCandidate): string {
	return `${candidate.type}\n${candidate.id}`
}

/**
 * `search-confident-match-detail`: entity refs for returned matches that are
 * very likely exactly what was searched for. When Jev ran, every match Jev
 * marked `exactMatch` qualifies (any entity kind). When Jev did not run,
 * nothing is marked: a clear hybrid winner is not proof of an exact match.
 */
export function selectExactMatchEntities(input: {
	matches: ReadonlyArray<SearchMatch>
	rankedCandidates: ReadonlyArray<SearchCandidate>
	jevOutcome: JevSearchRerankOutcome
	jevScored?: ReadonlyArray<JevScoredCandidate>
}): Array<string> {
	if (input.jevOutcome !== 'applied') return []
	const markedKeys = new Set(
		(input.jevScored ?? [])
			.filter((entry) => entry.exactMatch)
			.map((entry) => candidateKey(entry.candidate)),
	)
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
