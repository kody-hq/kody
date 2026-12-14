import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	getSavedPackageById,
	listSavedPackagesByUserId,
} from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { getEntitySourceByIdForUser } from '#worker/repo/entity-sources.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'

/**
 * Typed front door for the `saved_packages` + `entity_sources` aggregate. A
 * saved package and its source row are always owned by the same org, so every
 * read is scoped by `OwnerId` and a cross-owner id resolves to null.
 */
export type SavedPackageWithSource = {
	savedPackage: SavedPackageRecord
	source: EntitySourceRow | null
}

export async function getLiveSavedPackage(
	db: D1Database,
	ownerId: OwnerId,
	packageId: string,
): Promise<SavedPackageRecord | null> {
	return await getSavedPackageById(db, { userId: ownerId, packageId })
}

export async function listLiveSavedPackages(
	db: D1Database,
	ownerId: OwnerId,
): Promise<Array<SavedPackageRecord>> {
	return await listSavedPackagesByUserId(db, { userId: ownerId })
}

export async function getLiveEntitySource(
	db: D1Database,
	ownerId: OwnerId,
	sourceId: string,
): Promise<EntitySourceRow | null> {
	return await getEntitySourceByIdForUser(db, { id: sourceId, userId: ownerId })
}

export async function getLiveSavedPackageWithSource(
	db: D1Database,
	ownerId: OwnerId,
	packageId: string,
): Promise<SavedPackageWithSource | null> {
	const savedPackage = await getLiveSavedPackage(db, ownerId, packageId)
	if (!savedPackage) return null
	const source = await getLiveEntitySource(db, ownerId, savedPackage.sourceId)
	return { savedPackage, source }
}
