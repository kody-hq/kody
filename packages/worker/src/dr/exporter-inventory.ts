import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { JobsStore } from '@kody-internal/shared/jobs/store.ts'
import { listPlatformStorageBuckets } from '#worker/storage-buckets/service.ts'
import { encodeStorageIdentity } from '#worker/dr/storage-identity.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export type StorageInventoryEntry = {
	userId: OwnerId
	storageId: string
	identity: string
}

export type ArtifactInventoryEntry = {
	sourceId: string
	userId: string
	entityKind: string
	entityId: string
	publishedCommit: string
	/**
	 * 1 when the published commit has a bundle artifact, else 0. Retention never
	 * prunes the published commit's artifacts, so 0 means it never built one.
	 */
	hasBundle: number
}

export const listPlatformOwnerInventory = Effect.fn(
	'exporter-inventory.listPlatformOwnerInventory',
)(function* (db: D1Database): Effect.fn.Return<Array<OwnerId>, unknown> {
	const result = yield* d1(
		'exporter-inventory.listPlatformOwnerInventory',
		() =>
			db
				.prepare(
					`SELECT stable_user_id AS ownerId
			FROM users
			WHERE deleting_at IS NULL${andLiveDeletedAtSql()}
			ORDER BY stable_user_id ASC`,
				)
				.all<{ ownerId: OwnerId }>(),
	)
	return (result.results ?? []).map((row) => row.ownerId)
})

/**
 * Platform-wide StorageRunner inventory.
 *
 * Deliberate exception to per-user scoping: this operator-level DR exporter
 * iterates every user's storage ids so the sealed day can rebuild the whole
 * platform. Do not copy this pattern into user-facing read/write paths.
 */
export const listPlatformStorageInventory = Effect.fn(
	'exporter-inventory.listPlatformStorageInventory',
)(function* (input: {
	db: D1Database
	/** Jobs-data access for job/archived-artifact storage ids (ADR 0016). */
	jobs: JobsStore
}): Effect.fn.Return<Array<StorageInventoryEntry>, unknown> {
	const { db, jobs } = input
	// Ad-hoc / execute buckets come from the authoritative
	// `user_storage_buckets` registry. Job and archived-artifact storage ids
	// come from the jobs worker's database.
	const [jobStorageOwners, registeredBuckets] = yield* Effect.all(
		[
			legacy('listAllJobStorageOwners', () => jobs.listAllJobStorageOwners()),
			legacy('listPlatformStorageBuckets', () =>
				listPlatformStorageBuckets({ db }),
			),
		],
		{ concurrency: 'unbounded' },
	)

	const seen = new Set<string>()
	const inventory: Array<StorageInventoryEntry> = []
	function push(userId: string, storageId: string) {
		const identity = encodeStorageIdentity(userId, storageId)
		if (seen.has(identity)) return
		seen.add(identity)
		inventory.push({ userId: userId as OwnerId, storageId, identity })
	}
	for (const row of jobStorageOwners) push(row.userId, row.storageId)
	for (const row of registeredBuckets) push(row.userId, row.storageId)
	inventory.sort((left, right) => left.identity.localeCompare(right.identity))
	return inventory
})

export const listPlatformArtifactInventory = Effect.fn(
	'exporter-inventory.listPlatformArtifactInventory',
)(function* (
	db: D1Database,
): Effect.fn.Return<Array<ArtifactInventoryEntry>, unknown> {
	const result = yield* d1(
		'exporter-inventory.listPlatformArtifactInventory',
		() =>
			db
				.prepare(
					`SELECT id AS sourceId, user_id AS userId, entity_kind AS entityKind,
				entity_id AS entityId, published_commit AS publishedCommit,
				EXISTS (
					SELECT 1 FROM published_bundle_artifacts
					WHERE published_bundle_artifacts.source_id = entity_sources.id
						AND published_bundle_artifacts.published_commit = entity_sources.published_commit
				) AS hasBundle
			FROM entity_sources
			WHERE published_commit IS NOT NULL AND trim(published_commit) != ''${andLiveDeletedAtSql()}
			ORDER BY id ASC`,
				)
				.all<ArtifactInventoryEntry>(),
	)
	return result.results ?? []
})
