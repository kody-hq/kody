import { tokenizeSearchText } from '#worker/vectorize/scoring.ts'
import type { CapabilitySpec } from './types.ts'

type TokenPostings = { begin: number; end: number }

type CapabilityTokenIndex = {
	dictionary: Map<string, TokenPostings>
	/** `spec * 2` is a document posting, `spec * 2 + 1` an identity posting. */
	postings: Uint16Array
}

type PublicCatalog = {
	specs: ReadonlyArray<CapabilitySpec>
	index: CapabilityTokenIndex | null
}

const maxCatalogSpecs = 2 ** 15

/**
 * Membership is by spec object, so org MCP operations, admin records, and any
 * copied record miss and take the unindexed path. An index lives exactly as
 * long as the registry whose specs it covers.
 */
const publicSpecs = new WeakMap<
	CapabilitySpec,
	{ catalog: PublicCatalog; id: number }
>()

/**
 * Mark a registry's specs as the same for every caller. Only pass the public
 * builtin registry: never org-owned, admin, or caller-filtered specs. Freezes
 * the records so they cannot drift from their index.
 */
export function registerPublicCapabilitySpecs(
	specsByName: Readonly<Record<string, CapabilitySpec>>,
) {
	const specs = Object.values(specsByName)
	if (specs.length > maxCatalogSpecs) return
	const catalog: PublicCatalog = { specs, index: null }
	for (const [id, spec] of specs.entries()) {
		Object.freeze(spec.keywords)
		Object.freeze(spec.inputFields)
		Object.freeze(spec.outputFields)
		publicSpecs.set(Object.freeze(spec), { catalog, id })
	}
}

export function capabilityIdentityText(spec: CapabilitySpec) {
	return `${spec.name}\n${spec.domain}`
}

function buildIndex(
	specs: ReadonlyArray<CapabilitySpec>,
	documentText: (spec: CapabilitySpec) => string,
): CapabilityTokenIndex {
	const postingsByToken = new Map<string, Array<number>>()
	let size = 0
	const add = (text: string, posting: number) => {
		for (const token of tokenizeSearchText(text)) {
			const postings = postingsByToken.get(token)
			if (postings) postings.push(posting)
			else postingsByToken.set(token, [posting])
			size += 1
		}
	}
	for (const [id, spec] of specs.entries()) {
		add(documentText(spec), id * 2)
		add(capabilityIdentityText(spec), id * 2 + 1)
	}
	const dictionary: CapabilityTokenIndex['dictionary'] = new Map()
	const postings = new Uint16Array(size)
	let begin = 0
	for (const [token, tokenPostings] of postingsByToken) {
		postings.set(tokenPostings, begin)
		const end = begin + tokenPostings.length
		dictionary.set(token, { begin, end })
		begin = end
	}
	return { dictionary, postings }
}

/**
 * Lexical scores in `specs` order, equal to scoring each document on its own.
 * Returns null unless every spec is a distinct record of one public registry.
 * Specs missing from `specs` never count, including toward identity terms.
 */
export function scoreIndexedCapabilities(input: {
	query: string
	specs: ReadonlyArray<CapabilitySpec>
	documentText: (spec: CapabilitySpec) => string
}): Array<number> | null {
	const { specs } = input
	const catalog = specs[0] && publicSpecs.get(specs[0])?.catalog
	if (!catalog) return null
	const slotById = new Int32Array(catalog.specs.length).fill(-1)
	for (const [slot, spec] of specs.entries()) {
		const entry = publicSpecs.get(spec)
		if (entry?.catalog !== catalog || slotById[entry.id] !== -1) return null
		slotById[entry.id] = slot
	}
	catalog.index ??= buildIndex(catalog.specs, input.documentText)
	const { dictionary, postings } = catalog.index

	const queryTokens = tokenizeSearchText(input.query)
	const documentHits = new Uint32Array(specs.length)
	const identityHits = new Uint32Array(specs.length)
	let identityTokenCount = 0
	for (const token of queryTokens) {
		const range = dictionary.get(token)
		if (!range) continue
		let inVisibleIdentity = false
		for (let at = range.begin; at < range.end; at += 1) {
			const posting = postings[at]!
			const slot = slotById[posting >> 1]!
			if (slot === -1) continue
			if (posting & 1) {
				identityHits[slot]! += 1
				inVisibleIdentity = true
			} else {
				documentHits[slot]! += 1
			}
		}
		if (inVisibleIdentity) identityTokenCount += 1
	}
	return specs.map((_, slot) =>
		Math.min(
			1,
			documentHits[slot]! / Math.max(1, queryTokens.size) +
				identityHits[slot]! / Math.max(1, identityTokenCount),
		),
	)
}
