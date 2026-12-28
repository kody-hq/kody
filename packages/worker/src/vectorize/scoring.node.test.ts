import { expect, test } from 'vitest'

import { understandSearchQuery } from '#mcp/tools/understand-search-query.ts'

import { lexicalScore, tokenizeSearchText } from './scoring.ts'

const documents = [
	'packageGet\nGet a saved package. Fields: packageId, repoURL',
	'HTTPServer2X listMCPTools v2 aa aaa',
	'secret_set secret-values secret/values.secrets',
	'Café résumé, naïve ﬁle İstanbul K',
	'',
	'😀rotate rotated xrotate',
]

const queries = [
	'package get',
	'packageGet repoURL url',
	'aa aaa server2x http 2',
	'secret set values missing',
	'caf sum file k stanbul',
	'rotate',
	'???',
	'constructor __proto__',
	`package get aa 2 ${Array.from({ length: 80 }, (_, i) => `absent${i}`).join(' ')}`,
]

test('lexicalScore counts the query tokens found in the tokenized document', () => {
	for (const query of queries) {
		const queryTokens = tokenizeSearchText(query)
		for (const document of documents) {
			const documentTokens = tokenizeSearchText(document)
			const matched = [...queryTokens].filter((token) =>
				documentTokens.has(token),
			).length
			expect(lexicalScore(query, document), `${query} | ${document}`).toBe(
				queryTokens.size === 0 ? 0 : matched / queryTokens.size,
			)
		}
	}
})

test('understandSearchQuery matches whole words and never joins two aliases', () => {
	const matchedTerms = (query: string, primaryAliases: Array<string>) =>
		understandSearchQuery({
			query,
			entities: [{ type: 'capability', id: 'x', title: 'x', primaryAliases }],
		}).entities.map(({ matchedTerms, confidence }) => ({
			matchedTerms,
			confidence: Number(confidence.toFixed(4)),
		}))

	expect(matchedTerms('Café notes', ['café_notes'])).toEqual([
		{ matchedTerms: ['cafe', 'notes'], confidence: 0.9 },
	])
	expect(matchedTerms('Café notes', ['cafe', 'notes'])).toEqual([
		{ matchedTerms: ['cafe', 'notes'], confidence: 0.75 },
	])
	expect(matchedTerms('note', ['notes', 'footnote'])).toEqual([])
})
