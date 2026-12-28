import { expect, test } from 'vitest'
import {
	buildCapabilityEmbedText,
	searchCapabilities,
} from './capability-search.ts'
import {
	registerPublicCapabilitySpecs,
	scoreIndexedCapabilities,
} from './capability-token-index.ts'
import { getStaticCapabilityIndexRegistry } from './registry.ts'
import type { CapabilitySpec } from './types.ts'

type Specs = Record<string, CapabilitySpec>

const queries = [
	'list packages',
	'packageGet',
	'create a scheduled job that emails a weekly report',
	'connect an mcp server with oauth and call its tools',
	'coding meta storage',
	'zzqx unknownword secret',
	'the the of',
	'日本語 !!',
	'',
]

function indexedScores(query: string, specs: Specs) {
	return scoreIndexedCapabilities({
		query,
		specs: Object.values(specs),
	})
}

function pick(
	specs: Specs,
	keep: (spec: CapabilitySpec, i: number) => boolean,
) {
	return Object.fromEntries(
		Object.entries(specs).filter(([, spec], i) => keep(spec, i)),
	)
}

async function search(query: string, specs: Specs, hitIds: Array<string>) {
	const env = {
		SENTRY_ENVIRONMENT: 'production',
		CAPABILITY_VECTOR_INDEX: {
			async query() {
				return {
					matches: hitIds.map((id, i) => ({ id, score: 0.9 - i * 0.01 })),
				}
			},
		},
	} as unknown as Env
	return searchCapabilities({
		env,
		query,
		limit: Object.keys(specs).length,
		detail: false,
		specs,
		queryVector: [1],
	})
}

function spec(name: string, overrides: Partial<CapabilitySpec> = {}) {
	return {
		name,
		domain: 'meta',
		description: 'Does a thing',
		keywords: [],
		inputFields: [],
		requiredInputFields: [],
		outputFields: [],
		source: 'builtin',
		...overrides,
	} as unknown as CapabilitySpec
}

test('indexed search returns the same hits, scores, and order as per-document scoring', async () => {
	const { capabilitySpecs } = await getStaticCapabilityIndexRegistry()
	const domain = Object.values(capabilitySpecs)[0]!.domain
	const visibleSets = {
		all: capabilitySpecs,
		someHidden: pick(capabilitySpecs, (_, i) => i % 3 !== 0),
		oneDomain: pick(capabilitySpecs, (item) => item.domain === domain),
		reversed: Object.fromEntries(Object.entries(capabilitySpecs).reverse()),
	}
	const hitIds = Object.keys(capabilitySpecs).filter((_, i) => i % 11 === 0)

	for (const [label, specs] of Object.entries(visibleSets)) {
		const copies = structuredClone(specs)
		for (const query of queries) {
			expect(indexedScores(query, specs), label).not.toBeNull()
			expect(indexedScores(query, copies), label).toBeNull()
			expect(await search(query, specs, hitIds), `${label}: ${query}`).toEqual(
				await search(query, copies, hitIds),
			)
		}
	}
})

test('a hidden capability does not change identity normalization or scores', () => {
	const specs = {
		alphaRead: spec('alphaRead'),
		betaWrite: spec('betaWrite'),
	}
	registerPublicCapabilitySpecs(specs, buildCapabilityEmbedText)

	// 'alpha' and 'write' are both identity terms when both are visible.
	expect(indexedScores('alpha write', specs)).toEqual([1, 1])
	expect(indexedScores('alpha write other', specs)).toEqual([
		1 / 3 + 1 / 2,
		1 / 3 + 1 / 2,
	])
	// With betaWrite hidden, 'write' is no longer an identity term.
	expect(
		indexedScores('alpha write other', { alphaRead: specs.alphaRead }),
	).toEqual([1])
})

test('anything other than distinct records of one public registry is not indexed', async () => {
	const { capabilitySpecs } = await getStaticCapabilityIndexRegistry()
	const admin = await getStaticCapabilityIndexRegistry({ includeAdmin: true })
	const [name, first] = Object.entries(capabilitySpecs)[0]!
	const other = { gammaList: spec('gammaList') }
	registerPublicCapabilitySpecs(other, buildCapabilityEmbedText)

	const unindexed: Record<string, Specs> = {
		empty: {},
		admin: admin.capabilitySpecs,
		scopedMcp: {
			...capabilitySpecs,
			'mcp:notes:list': spec('mcp:notes:list', { source: 'mcp-server' }),
		},
		alteredRecord: {
			...capabilitySpecs,
			[name]: { ...first, description: 'Changed' },
		},
		duplicateRecord: { ...capabilitySpecs, alias: first },
		otherRegistry: { ...capabilitySpecs, ...other },
	}
	for (const [label, specs] of Object.entries(unindexed)) {
		expect(indexedScores('list packages', specs), label).toBeNull()
	}
	expect(Object.isFrozen(first)).toBe(true)
	expect(Object.isFrozen(first.keywords)).toBe(true)
})
