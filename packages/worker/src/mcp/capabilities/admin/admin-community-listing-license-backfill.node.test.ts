import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { auditEventSummaries } from '#worker/test-support/audit-log-spy.ts'
import { adminCommunityListingLicenseBackfillCapability } from './admin-community-listing-license-backfill.ts'

const mocks = vi.hoisted(() => ({
	backfillCommunityListingLicenses: vi.fn(),
}))

vi.mock('#worker/community/listing-license-backfill.ts', () => ({
	backfillCommunityListingLicenses: mocks.backfillCommunityListingLicenses,
	communityListingLicenseBackfillLimitDefault: 25,
	communityListingLicenseBackfillLimitMax: 50,
}))

function createContext(roles: Array<string>) {
	return {
		env: { APP_DB: {} as D1Database } as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored('actor-1'),
				username: 'actor',
				email: 'actor@example.com',
				displayName: 'Actor',
				roles,
			},
		}),
	}
}

test('admin license backfill requires admin, previews by default, and maps outcomes', async () => {
	await expect(
		adminCommunityListingLicenseBackfillCapability.handler(
			{},
			createContext(['user']),
		),
	).rejects.toThrow('lacks required role "admin"')
	expect(mocks.backfillCommunityListingLicenses).not.toHaveBeenCalled()

	mocks.backfillCommunityListingLicenses.mockResolvedValue({
		applied: false,
		nextCursor: null,
		outcomes: [
			{
				listingId: 'listing-1',
				name: '@kody/game-starter',
				pinnedCommit: 'commit-1',
				outcome: 'would_update',
				license: 'MIT',
			},
			{
				listingId: 'listing-2',
				name: '@kody/other',
				pinnedCommit: 'commit-2',
				outcome: 'failed',
				error: 'boom',
			},
		],
	})
	const result = await adminCommunityListingLicenseBackfillCapability.handler(
		{ cursor: 'listing-0' },
		createContext(['admin']),
	)
	expect(mocks.backfillCommunityListingLicenses).toHaveBeenCalledWith({
		env: expect.anything(),
		baseUrl: 'https://heykody.dev',
		apply: false,
		afterId: 'listing-0',
		limit: undefined,
	})
	expect(result).toEqual({
		applied: false,
		next_cursor: null,
		outcomes: [
			{
				listing_id: 'listing-1',
				name: '@kody/game-starter',
				pinned_commit: 'commit-1',
				outcome: 'would_update',
				license: 'MIT',
				error: null,
			},
			{
				listing_id: 'listing-2',
				name: '@kody/other',
				pinned_commit: 'commit-2',
				outcome: 'failed',
				license: null,
				error: 'boom',
			},
		],
	})
	expect(auditEventSummaries()).toEqual([
		'mcp_capability_denied:failure',
		'adminCommunityListingLicenseBackfill:success',
	])
})
