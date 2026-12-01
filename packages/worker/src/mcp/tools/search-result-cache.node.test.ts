import { expect, test, vi } from 'vitest'
import {
	loadCachedSearchPackageRows,
	rankedSearchCacheKey,
	readRankedSearchResult,
	searchCatalogVersion,
	writeRankedSearchResult,
	type RankedSearchCacheScope,
} from './search-result-cache.ts'
import type {
	OptionalSearchRowsResult,
	PackageSearchRow,
	SearchUnifiedResult,
} from './search-types.ts'

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function record(
	id: string,
	overrides: Partial<PackageSearchRow['record']> = {},
): PackageSearchRow['record'] {
	return {
		id,
		userId: 'org-1',
		name: `@kody/${id}`,
		kodyId: id,
		description: '',
		tags: [],
		searchText: null,
		sourceId: `source-${id}`,
		hasApp: false,
		hasSkills: false,
		hidden: false,
		isPrivate: false,
		isInternetVisible: false,
		lockedAt: null,
		createdAt: '2026-11-01T00:00:00.000Z',
		updatedAt: '2026-11-01T00:00:00.000Z',
		...overrides,
	} as PackageSearchRow['record']
}

function rowsFor(records: Array<PackageSearchRow['record']>) {
	return {
		rows: records.map(
			(entry) =>
				({
					record: entry,
					listingAhead: null,
					projection: {},
				}) as unknown as PackageSearchRow,
		),
		warnings: [],
	}
}

function scope(
	overrides: Partial<RankedSearchCacheScope> = {},
): RankedSearchCacheScope {
	return {
		personId: 'person-1',
		orgId: 'org-1',
		ownerId: 'person-1',
		query: 'send email',
		limit: 15,
		domain: null,
		includeHiddenPackages: false,
		includeAdminGuides: false,
		jevRerankPlanEligible: true,
		confidentMatchDetail: false,
		catalogVersion: 'v1',
		...overrides,
	}
}

function rankedResult(
	outcome: NonNullable<
		SearchUnifiedResult['telemetry']['jevRerank']
	>['outcome'] = 'skipped-clear-winner',
	offline = false,
): SearchUnifiedResult {
	return {
		matches: [
			{
				type: 'package',
				packageId: 'resend',
				kodyId: 'resend',
				name: '@kody/resend',
				title: '@kody/resend emails',
				description: '',
				tags: [],
				hasApp: false,
				hidden: false,
				readmeSnippet: null,
				exportSubpath: './emails',
			},
		],
		offline,
		intent: {} as SearchUnifiedResult['intent'],
		telemetry: {
			intent: {} as SearchUnifiedResult['telemetry']['intent'],
			candidateCounts: {},
			topResultTypes: ['package'],
			jevRerank: {
				enabled: true,
				outcome,
				candidatesBefore: 15,
				candidatesAfter: 15,
				droppedCount: 0,
				meanConfidence: null,
				top1Type: 'package',
			},
		},
		phaseTimings: {
			queryUnderstandingMs: 3,
			candidateGenerationMs: 400,
			rerankingMs: 2,
			jevRerankMs: 1800,
		},
	} as SearchUnifiedResult
}

test('ranked cache key separates org, caller, ranking owner, visibility, plan, flag, and catalog version', () => {
	const base = rankedSearchCacheKey(scope())
	expect(rankedSearchCacheKey(scope())).toBe(base)
	for (const change of [
		{ personId: 'person-2' },
		{ orgId: 'org-2' },
		{ ownerId: 'team-org-1' },
		{ query: 'send an email' },
		{ limit: 5 },
		{ domain: 'email' },
		{ includeHiddenPackages: true },
		{ includeAdminGuides: true },
		{ jevRerankPlanEligible: false },
		{ confidentMatchDetail: true },
		{ catalogVersion: 'v2' },
	] satisfies Array<Partial<RankedSearchCacheScope>>) {
		expect(rankedSearchCacheKey(scope(change))).not.toBe(base)
	}
})

test('catalog version changes when packages, secrets, integrations, or capabilities change', async () => {
	const rows = (
		records: Array<PackageSearchRow['record']>,
		extra: Partial<OptionalSearchRowsResult> = {},
	): OptionalSearchRowsResult => ({
		packageRows: rowsFor(records).rows,
		userSecretRows: [],
		userIntegrationRows: [],
		warnings: [],
		...extra,
	})
	const base = await searchCatalogVersion({
		rows: rows([record('resend')]),
		capabilityNames: ['emailSend'],
	})
	expect(
		await searchCatalogVersion({
			rows: rows([record('resend')]),
			capabilityNames: ['emailSend'],
		}),
	).toBe(base)
	const variants = await Promise.all([
		searchCatalogVersion({
			rows: rows([record('resend', { updatedAt: '2026-11-30T00:00:00.000Z' })]),
			capabilityNames: ['emailSend'],
		}),
		searchCatalogVersion({
			rows: rows([record('resend'), record('github')]),
			capabilityNames: ['emailSend'],
		}),
		searchCatalogVersion({
			rows: rows([record('resend')], {
				userSecretRows: [
					{
						name: 'RESEND_KEY',
						scope: 'user',
						description: '',
						packageId: null,
						updatedAt: '2026-11-30T00:00:00.000Z',
						credentialId: 'cred-1',
					} as OptionalSearchRowsResult['userSecretRows'][number],
				],
			}),
			capabilityNames: ['emailSend'],
		}),
		searchCatalogVersion({
			rows: rows([record('resend')]),
			capabilityNames: ['emailSend', 'mcp:linear:createIssue'],
		}),
	])
	for (const variant of variants) expect(variant).not.toBe(base)
})

test('ranked cache returns a fresh copy without the miss timings and skips incomplete answers', async () => {
	const key = rankedSearchCacheKey(scope({ query: 'cache copy' }))
	writeRankedSearchResult(key, rankedResult())
	await settle()
	const first = await readRankedSearchResult(key)
	expect(first?.matches[0]).toMatchObject({ exportSubpath: './emails' })
	expect(first?.phaseTimings.jevRerankMs).toBeUndefined()
	first!.matches.length = 0
	expect((await readRankedSearchResult(key))?.matches).toHaveLength(1)

	for (const [index, result] of [
		rankedResult('fallback-timeout'),
		rankedResult('fallback-error'),
		rankedResult('skipped-offline', true),
	].entries()) {
		const skipKey = rankedSearchCacheKey(scope({ query: `skip ${index}` }))
		writeRankedSearchResult(skipKey, result)
		await settle()
		expect(await readRankedSearchResult(skipKey)).toBeNull()
	}
})

test('package rows are reused for an unchanged catalog and rebuilt when it changes', async () => {
	const build = vi.fn(async () => rowsFor([record('resend')]))
	const input = {
		ownerId: 'org-rows',
		baseUrl: 'https://kody.codes',
		records: [record('resend')],
		build,
	}
	const first = await loadCachedSearchPackageRows(input)
	const second = await loadCachedSearchPackageRows({
		...input,
		records: [record('resend')],
	})
	expect(build).toHaveBeenCalledTimes(1)
	// Each search gets its own row objects (ranking writes hydrated exports
	// onto them) that share the memoized source load.
	expect(second.rows[0]).not.toBe(first.rows[0])
	expect(second.rows[0]!.hydrate).toBe(first.rows[0]!.hydrate)

	await loadCachedSearchPackageRows({
		...input,
		records: [record('resend', { hidden: true })],
	})
	await loadCachedSearchPackageRows({ ...input, ownerId: 'org-other' })
	expect(build).toHaveBeenCalledTimes(3)
})
