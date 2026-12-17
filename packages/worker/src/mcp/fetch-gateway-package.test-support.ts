import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { vi } from 'vitest'
import * as packageRepo from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { mockNeeds } from '#worker/test-support/credential-client-fixtures.ts'

export function savedPackage(
	id: string,
	kodyId: string,
	{ userId = 'user-123', owner = 'user', sourceId = 'source-1' } = {},
): SavedPackageRecord {
	return {
		id,
		userId: ownerIdFromStored(userId),
		kodyId,
		name: `@${owner}/${kodyId}`,
		description: '',
		tags: [],
		searchText: null,
		hasApp: false,
		hasSkills: false,
		hidden: false,
		isPrivate: false,
		isInternetVisible: false,
		lockedAt: null,
		sourceId,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
	}
}

export function mockPackageNeeds(
	ids: Array<string>,
	needs: Parameters<typeof mockNeeds>[0],
) {
	vi.spyOn(packageRepo, 'getSavedPackageByIdInAnyOrg').mockImplementation(
		async (_db, id) =>
			ids.includes(id) ? savedPackage(id, 'example-package') : null,
	)
	mockNeeds(needs)
}
