/**
 * Corpus-agnostic ranking primitives shared by capability search, package
 * search, memory search, and community search. Lives outside `#mcp/*` so
 * non-MCP subsystems can rank hybrid lexical/vector results without importing
 * from the MCP layer.
 */

export const CAPABILITY_SEARCH_RRF_K = 60

export function tokenizeSearchText(value: string): Set<string> {
	const tokens = new Set(value.toLowerCase().match(/[a-z0-9]+/g) ?? [])
	const splitCamel = value.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
	if (splitCamel === value) return tokens
	for (const token of splitCamel.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
		tokens.add(token)
	}
	return tokens
}

export function lexicalScore(query: string, doc: string): number {
	return lexicalTokenScore(tokenizeSearchText(query), doc)
}

/** `lexicalScore` for callers that score one query against many documents. */
export function lexicalTokenScore(
	queryTokens: ReadonlySet<string>,
	doc: string,
): number {
	if (queryTokens.size === 0) return 0
	const splitCamel = doc.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
	const inSplitCamel = searchTokenLookup(splitCamel, queryTokens.size)
	const inText = searchTokenLookup(doc.toLowerCase(), queryTokens.size)
	let intersection = 0
	for (const token of queryTokens) {
		if (inSplitCamel(token) || inText(token)) intersection += 1
	}
	return intersection / queryTokens.size
}

/** Above this many lookups, building a token set is cheaper than scanning. */
const maxScannedSearchTokens = 64

/**
 * Tests whether lowercased `text` has a token. A few lookups scan the text,
 * which is cheaper than tokenizing it. The answer is the same either way.
 */
export function searchTokenLookup(
	text: string,
	lookups: number,
): (token: string) => boolean {
	if (lookups <= maxScannedSearchTokens) {
		return (token) => hasSearchToken(text, token)
	}
	const tokens = new Set(text.match(/[a-z0-9]+/g) ?? [])
	return (token) => tokens.has(token)
}

function hasSearchToken(text: string, token: string): boolean {
	let at = text.indexOf(token)
	while (at !== -1) {
		const end = at + token.length
		if (
			!isSearchTokenCode(text.charCodeAt(at - 1)) &&
			!isSearchTokenCode(text.charCodeAt(end))
		) {
			return true
		}
		at = text.indexOf(token, end)
	}
	return false
}

function isSearchTokenCode(code: number): boolean {
	return (code >= 97 && code <= 122) || (code >= 48 && code <= 57)
}

export function cosineSimilarity(
	a: ReadonlyArray<number>,
	b: ReadonlyArray<number>,
): number {
	let dot = 0
	for (let i = 0; i < a.length; i += 1) dot += a[i]! * b[i]!
	return dot
}

// Keep hybrid lexical+vector scores on the same scale as lexical-only matches.
export function blendLexicalAndVectorScore(lexical: number, vector: number) {
	return (lexical + Math.max(0, vector)) / 2
}

export function reciprocalRankFusion(
	rankedLists: Array<Array<string>>,
	k: number,
): Map<string, number> {
	const scores = new Map<string, number>()
	for (const list of rankedLists) {
		for (let rank = 0; rank < list.length; rank += 1) {
			const id = list[rank]!
			scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank + 1))
		}
	}
	return scores
}

export function sortIdsByScore(
	ids: ReadonlyArray<string>,
	scoreFn: (id: string) => number,
): Array<string> {
	return [...ids].sort((a, b) => scoreFn(b) - scoreFn(a))
}
