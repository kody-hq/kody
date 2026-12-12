import {
	andActiveOrgSql,
	andLiveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { storageRunnerDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import { previewIdFromRuntimeStorageId } from './runtime-identity.ts'

const daySeconds = 24 * 60 * 60
const defaultTtlSeconds = 7 * daySeconds
const maxTtlSeconds = 30 * daySeconds
const maxPreviewsPerApp = 5
const maxPreviewsPerOrg = 20
export const maxPreviewStorageBuckets = 128

type PackagePreviewRow = {
	id: string
	org_id: string
	creator_user_id: string
	source_package_id: string
	source_id: string
	source_commit: string
	target: 'mock' | 'prod'
	artifact_digest: string | null
	created_at: string
	expires_at: string
	revoked_at: string | null
}

const liveSourceSql = `s.deleting_at IS NULL${andLiveDeletedAtSql('s')}`
const activePreviewSql = `p.revoked_at IS NULL AND p.expires_at > ?
	AND EXISTS (SELECT 1 FROM orgs o WHERE o.id = p.org_id${andActiveOrgSql('o')})
	AND EXISTS (
		SELECT 1 FROM saved_packages s WHERE s.id = p.source_package_id
			AND s.user_id = p.org_id AND s.source_id = p.source_id AND ${liveSourceSql}
	)`

export async function reservePackagePreview(input: {
	db: D1Database
	id: string
	orgId: string
	creatorUserId: string
	sourcePackageId: string
	sourceId: string
	sourceCommit: string
	ttlSeconds?: number
	now?: number
}) {
	const ttl = input.ttlSeconds ?? defaultTtlSeconds
	if (!Number.isInteger(ttl) || ttl < 1 || ttl > maxTtlSeconds) {
		throw new RangeError('Preview TTL must be between 1 second and 30 days.')
	}
	const now = input.now ?? Date.now()
	const createdAt = new Date(now).toISOString()
	const expiresAt = new Date(now + ttl * 1000).toISOString()
	return await input.db
		.prepare(
			`INSERT INTO package_previews (
				id, org_id, creator_user_id, source_package_id, source_id, source_commit,
				target, created_at, expires_at
			)
			SELECT ?, s.user_id, ?, s.id, s.source_id, ?, 'mock', ?, ?
			FROM saved_packages s
			WHERE s.id = ? AND s.user_id = ? AND s.source_id = ? AND ${liveSourceSql}
				AND EXISTS (
					SELECT 1 FROM orgs o WHERE o.id = s.user_id${andActiveOrgSql('o')}
				)
				AND (
					SELECT COUNT(*) FROM package_previews p
					WHERE p.org_id = s.user_id AND p.expires_at > ? AND p.revoked_at IS NULL
				) < ?
				AND (
					SELECT COUNT(*) FROM package_previews p
					WHERE p.source_package_id = s.id AND p.expires_at > ? AND p.revoked_at IS NULL
				) < ?
			RETURNING *`,
		)
		.bind(
			input.id,
			input.creatorUserId,
			input.sourceCommit,
			createdAt,
			expiresAt,
			input.sourcePackageId,
			input.orgId,
			input.sourceId,
			createdAt,
			maxPreviewsPerOrg,
			createdAt,
			maxPreviewsPerApp,
		)
		.first<PackagePreviewRow>()
}

export async function getActivePackagePreview(input: {
	db: D1Database
	id: string
	now?: number
}) {
	const db = input.db.withSession?.('first-primary') ?? input.db
	return await db
		.prepare(
			`SELECT p.* FROM package_previews p WHERE p.id = ? AND ${activePreviewSql}`,
		)
		.bind(input.id, new Date(input.now ?? Date.now()).toISOString())
		.first<PackagePreviewRow>()
}

export async function isPackagePreviewStoragePurgeable(input: {
	db: D1Database
	id: string
	orgId: string
}) {
	const db = input.db.withSession?.('first-primary') ?? input.db
	const retained = await db
		.prepare(
			`SELECT id FROM package_previews
			 WHERE id = ? AND (org_id != ? OR (revoked_at IS NULL AND expires_at > ?))`,
		)
		.bind(input.id, input.orgId, new Date().toISOString())
		.first<{ id: string }>()
	return retained === null
}

export async function registerActivePreviewStorage(input: {
	db: D1Database
	id: string
	orgId: string
	artifactDigest: string
	storageId: string
}) {
	if (previewIdFromRuntimeStorageId(input.storageId) !== input.id) return null
	const name = storageRunnerDurableObjectName(
		ownerIdFromStored(input.orgId),
		input.storageId,
	)
	if (new TextEncoder().encode(name).byteLength > 1024)
		throw new Error('Preview storage ID is too long.')
	return await input.db
		.prepare(
			`INSERT INTO package_preview_storage (preview_id, storage_id)
			 SELECT p.id, ? FROM package_previews p
			 WHERE p.id = ? AND p.org_id = ? AND p.target = 'mock'
				AND p.artifact_digest = ? AND ${activePreviewSql}
				AND (
					EXISTS (SELECT 1 FROM package_preview_storage WHERE preview_id = p.id AND storage_id = ?)
					OR (SELECT COUNT(*) FROM package_preview_storage WHERE preview_id = p.id) < ?
				)
			 ON CONFLICT (preview_id, storage_id) DO UPDATE SET storage_id = excluded.storage_id
			 RETURNING storage_id`,
		)
		.bind(
			input.storageId,
			input.id,
			input.orgId,
			input.artifactDigest,
			new Date().toISOString(),
			input.storageId,
			maxPreviewStorageBuckets,
		)
		.first<{ storage_id: string }>()
}

export async function listActivePackagePreviews(input: {
	db: D1Database
	orgId: string
	now?: number
}) {
	const { results } = await input.db
		.prepare(
			`SELECT p.* FROM package_previews p
			 WHERE p.org_id = ? AND ${activePreviewSql}
			 ORDER BY p.created_at DESC, p.id`,
		)
		.bind(input.orgId, new Date(input.now ?? Date.now()).toISOString())
		.all<PackagePreviewRow>()
	return results
}

export async function sealPackagePreview(input: {
	db: D1Database
	id: string
	orgId: string
	creatorUserId: string
	sourceCommit: string
	artifactDigest: string
	now?: number
}) {
	return await input.db
		.prepare(
			`UPDATE package_previews AS p SET artifact_digest = ?
			 WHERE p.id = ? AND p.org_id = ? AND p.creator_user_id = ? AND p.target = 'mock'
				AND p.source_commit = ? AND p.artifact_digest IS NULL AND ${activePreviewSql}
			 RETURNING *`,
		)
		.bind(
			input.artifactDigest,
			input.id,
			input.orgId,
			input.creatorUserId,
			input.sourceCommit,
			new Date(input.now ?? Date.now()).toISOString(),
		)
		.first<PackagePreviewRow>()
}

export async function revokePackagePreview(input: {
	db: D1Database
	id: string
	orgId: string
	now?: number
}) {
	const revokedAt = new Date(input.now ?? Date.now()).toISOString()
	return await input.db
		.prepare(
			`UPDATE package_previews SET revoked_at = ?
			 WHERE id = ? AND org_id = ? AND revoked_at IS NULL
			 RETURNING id`,
		)
		.bind(revokedAt, input.id, input.orgId)
		.first<{ id: string }>()
}

export async function listPackagePreviewsForPurge(
	db: D1Database,
	cutoff: string,
	now: string,
) {
	const { results } = await db
		.prepare(
			`SELECT id, org_id, artifact_digest FROM package_previews
			 WHERE (expires_at <= ? OR revoked_at <= ?)
			 AND (purge_retry_at IS NULL OR purge_retry_at <= ?)
			 ORDER BY coalesce(purge_retry_at, min(expires_at, coalesce(revoked_at, expires_at))), id
			 LIMIT 10`,
		)
		.bind(cutoff, cutoff, now)
		.all<Pick<PackagePreviewRow, 'id' | 'org_id' | 'artifact_digest'>>()
	return results
}

export async function deferPackagePreviewPurge(
	db: D1Database,
	id: string,
	retryAt: string,
) {
	await db
		.prepare('UPDATE package_previews SET purge_retry_at = ? WHERE id = ?')
		.bind(retryAt, id)
		.run()
}

export async function listPreviewBucketsForPurge(db: D1Database, id: string) {
	const { results } = await db
		.prepare(
			`SELECT storage_id FROM package_preview_storage
			 WHERE preview_id = ? ORDER BY storage_id LIMIT 20`,
		)
		.bind(id)
		.all<{ storage_id: string }>()
	return results
}

export async function deletePurgedPreviewBucket(
	db: D1Database,
	id: string,
	storageId: string,
) {
	await db
		.prepare(
			'DELETE FROM package_preview_storage WHERE preview_id = ? AND storage_id = ?',
		)
		.bind(id, storageId)
		.run()
}

export async function deletePurgedPackagePreview(
	db: D1Database,
	id: string,
	cutoff: string,
) {
	await db
		.prepare(
			`DELETE FROM package_previews WHERE id = ?
			 AND (expires_at <= ? OR revoked_at <= ?)
			 AND NOT EXISTS (SELECT 1 FROM package_preview_storage WHERE preview_id = ?)`,
		)
		.bind(id, cutoff, cutoff, id)
		.run()
}
