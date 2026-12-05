import { expect, test, vi } from 'vitest'
import { consoleWarn } from '#worker/test-support/console-spies.ts'

const mocks = vi.hoisted(() => ({
	listActiveCommunityListingsWithoutLicense: vi.fn(),
	updateCommunityListing: vi.fn(),
	loadServingPackageSourceBySourceId: vi.fn(),
	invalidateCommunityPublicCache: vi.fn(),
}))

vi.mock('./repo.ts', () => ({
	listActiveCommunityListingsWithoutLicense:
		mocks.listActiveCommunityListingsWithoutLicense,
	updateCommunityListing: mocks.updateCommunityListing,
}))
vi.mock('#worker/package-registry/source.ts', () => ({
	loadServingPackageSourceBySourceId: mocks.loadServingPackageSourceBySourceId,
}))
vi.mock('#app/data-cache.ts', () => ({
	invalidateCommunityPublicCache: mocks.invalidateCommunityPublicCache,
}))

const { backfillCommunityListingLicenses } =
	await import('./listing-license-backfill.ts')

const mitText =
	'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software.'

function listing(id: string, sourceId: string) {
	return {
		id,
		ownerUserId: 'org-kody',
		sourceId,
		name: `@kody/${id}`,
		pinnedCommit: `commit-${id}`,
	}
}

const filesBySource: Record<string, Record<string, string> | Error> = {
	'source-a': {
		'package.json': JSON.stringify({ name: '@kody/a', license: 'MIT' }),
	},
	'source-b': {
		'package.json': JSON.stringify({ name: '@kody/b' }),
		LICENSE: mitText,
	},
	'source-c': { 'package.json': JSON.stringify({ name: '@kody/c' }) },
	'source-d': new Error('repo unavailable'),
}

function arrange() {
	vi.clearAllMocks()
	consoleWarn.mockImplementation(() => {})
	mocks.listActiveCommunityListingsWithoutLicense.mockResolvedValue([
		listing('a', 'source-a'),
		listing('b', 'source-b'),
		listing('c', 'source-c'),
		listing('d', 'source-d'),
	])
	mocks.loadServingPackageSourceBySourceId.mockImplementation(
		async (input: { sourceId: string }) => {
			const files = filesBySource[input.sourceId]
			if (files instanceof Error) throw files
			return { files }
		},
	)
	mocks.updateCommunityListing.mockResolvedValue(true)
}

test('license backfill previews by default and reads each listing at its pinned commit', async () => {
	arrange()
	const result = await backfillCommunityListingLicenses({
		env: { APP_DB: {} } as Env,
		baseUrl: 'https://heykody.dev',
		apply: false,
		afterId: null,
		limit: 4,
	})
	expect(mocks.listActiveCommunityListingsWithoutLicense).toHaveBeenCalledWith(
		{},
		{ afterId: null, limit: 4 },
	)
	expect(mocks.loadServingPackageSourceBySourceId).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: 'org-kody',
			sourceId: 'source-a',
			commit: 'commit-a',
		}),
	)
	expect(result.outcomes.map((entry) => entry.outcome)).toEqual([
		'would_update',
		'would_update',
		'no_license',
		'failed',
	])
	expect(result.nextCursor).toBe('d')
	expect(consoleWarn).toHaveBeenCalledWith(
		'community-listing-license-backfill-row-failed',
		'd',
		expect.any(Error),
	)
	expect(mocks.updateCommunityListing).not.toHaveBeenCalled()
	expect(mocks.invalidateCommunityPublicCache).not.toHaveBeenCalled()
})

test('license backfill writes only the license when applied', async () => {
	arrange()
	// Listing b republished (new pin) after the scan read it.
	mocks.updateCommunityListing.mockImplementation(
		async (_db: unknown, input: { listingId: string }) =>
			input.listingId !== 'b',
	)
	const result = await backfillCommunityListingLicenses({
		env: { APP_DB: {} } as Env,
		baseUrl: 'https://heykody.dev',
		apply: true,
		afterId: 'previous',
		limit: 10,
	})
	expect(
		mocks.updateCommunityListing.mock.calls.map((call) => call[1]),
	).toEqual([
		{
			listingId: 'a',
			ownerUserId: 'org-kody',
			license: 'MIT',
			requireStatus: 'active',
			requirePinnedCommit: 'commit-a',
		},
		{
			listingId: 'b',
			ownerUserId: 'org-kody',
			license: 'MIT',
			requireStatus: 'active',
			requirePinnedCommit: 'commit-b',
		},
	])
	expect(result.outcomes[1]).toMatchObject({ outcome: 'republished' })
	expect(result.outcomes[3]).toMatchObject({
		outcome: 'failed',
		error: 'repo unavailable',
	})
	expect(result.nextCursor).toBeNull()
	expect(mocks.invalidateCommunityPublicCache).toHaveBeenCalledTimes(1)
})
