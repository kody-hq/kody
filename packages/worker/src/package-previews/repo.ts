import {
	andActiveOrgSql,
	andLiveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { storageRunnerDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import {
	generationFromPreviewStorageId,
	previewIdFromRuntimeStorageId,
} from './runtime-identity.ts'

const daySeconds = 24 * 60 * 60
const defaultTtlSeconds = 7 * daySeconds
const maxTtlSeconds = 30 * daySeconds
const maxPreviewsPerApp = 5
const maxPreviewsPerOrg = 20
const maxPreviewRevisions = 32
const maxPreviewRuns = 64
export const maxPreviewStorageBuckets = 128

export type PackagePreviewRow = {
	id: string
	org_id: string
	creator_user_id: string
	source_package_id: string
	source_id: string
	source_commit: string
	promotion_base_commit: string | null
	promotion_commit: string | null
	promotion_completed_at: string | null
	target: 'mock' | 'prod'
	artifact_digest: string | null
	artifact_key?: string | null
	storage_generation?: string | null
	grant_review_status?: 'pending' | 'approved' | 'rejected' | null
	grant_review_json?: string | null
	grant_reviewed_by?: string | null
	grant_reviewed_at?: string | null
	preview_profile_id?: string | null
	created_at: string
	expires_at: string
	revoked_at: string | null
}

const liveSourceSql = `s.deleting_at IS NULL${andLiveDeletedAtSql('s')}`
const finishingPromotionSql = `p.promotion_commit IS NOT NULL AND p.promotion_completed_at IS NULL`
const livePreviewParentSql = `
	AND EXISTS (SELECT 1 FROM orgs o WHERE o.id = p.org_id${andActiveOrgSql('o')})
	AND EXISTS (
		SELECT 1 FROM saved_packages s WHERE s.id = p.source_package_id
			AND s.user_id = p.org_id AND s.source_id = p.source_id AND ${liveSourceSql}
	)`
const activePreviewSql = `p.revoked_at IS NULL AND p.expires_at > ? ${livePreviewParentSql}`
const recoverablePreviewSql = `p.revoked_at IS NULL AND
	(p.expires_at > ? OR (${finishingPromotionSql})) ${livePreviewParentSql}`

export async function reservePackagePreview(input: {
	db: D1Database
	id: string
	orgId: string
	creatorUserId: string
	sourcePackageId: string
	sourceId: string
	sourceCommit: string
	promotionBaseCommit?: string | null
	target?: PackagePreviewRow['target']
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
				promotion_base_commit, target, created_at, expires_at
			)
			SELECT ?, s.user_id, ?, s.id, s.source_id, ?, ?, ?, ?, ?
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
			input.promotionBaseCommit ?? null,
			input.target ?? 'mock',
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
	includeFinishing?: boolean
}) {
	const db = input.db.withSession?.('first-primary') ?? input.db
	return await db
		.prepare(
			`SELECT p.* FROM package_previews p WHERE p.id = ? AND
				${input.includeFinishing ? recoverablePreviewSql : activePreviewSql}`,
		)
		.bind(input.id, new Date(input.now ?? Date.now()).toISOString())
		.first<PackagePreviewRow>()
}

export async function recordPreviewPromotion(input: {
	db: D1Database
	id: string
	orgId: string
	artifactDigest: string
	commit: string
}) {
	const now = new Date().toISOString()
	return await input.db
		.prepare(
			`UPDATE package_previews AS p SET promotion_commit = ?
		 WHERE p.id = ? AND p.org_id = ? AND p.artifact_digest = ?
		 AND (p.promotion_commit IS NULL OR p.promotion_commit = ?) AND ${activePreviewSql}
		 RETURNING id`,
		)
		.bind(
			input.commit,
			input.id,
			input.orgId,
			input.artifactDigest,
			input.commit,
			now,
		)
		.first<{ id: string }>()
}

export async function settlePreviewPromotion(input: {
	db: D1Database
	id: string
	commit: string
	completed: boolean
}) {
	return await input.db
		.prepare(
			`UPDATE package_previews
		 SET promotion_commit = ?, promotion_completed_at = ?
		 WHERE id = ? AND promotion_commit = ? AND promotion_completed_at IS NULL`,
		)
		.bind(
			input.completed ? input.commit : null,
			input.completed ? new Date().toISOString() : null,
			input.id,
			input.commit,
		)
		.run()
}

type PackagePreviewShare = {
	id: string
	created_at: string
	expires_at: string
}

export async function createPackagePreviewShare(input: {
	db: D1Database
	id: string
	previewId: string
	orgId: string
	artifactDigest: string
	origin: string
	tokenDigest: string
	expiresAt: string
	now?: number
}) {
	const now = new Date(input.now ?? Date.now()).toISOString()
	return input.db
		.prepare(
			`INSERT INTO package_preview_shares (
				id, preview_id, artifact_digest, origin, token_digest, created_at, expires_at
			)
			SELECT ?, p.id, p.artifact_digest, ?, ?, ?, min(?, p.expires_at)
			FROM package_previews p
			WHERE p.id = ? AND p.org_id = ? AND p.artifact_digest = ?
				AND ? > ? AND ${activePreviewSql}
			RETURNING id, created_at, expires_at`,
		)
		.bind(
			input.id,
			input.origin,
			input.tokenDigest,
			now,
			input.expiresAt,
			input.previewId,
			input.orgId,
			input.artifactDigest,
			input.expiresAt,
			now,
			now,
		)
		.first<PackagePreviewShare>()
}

export async function listPackagePreviewShares(input: {
	db: D1Database
	previewId: string
	orgId: string
	now?: number
}) {
	const db = input.db.withSession?.('first-primary') ?? input.db
	const now = new Date(input.now ?? Date.now()).toISOString()
	const { results } = await db
		.prepare(
			`SELECT s.id, s.created_at, s.expires_at
			FROM package_preview_shares s JOIN package_previews p ON p.id = s.preview_id
			WHERE s.preview_id = ? AND p.org_id = ?
				AND s.artifact_digest = p.artifact_digest
				AND s.revoked_at IS NULL AND s.expires_at > ? AND ${activePreviewSql}
			ORDER BY s.created_at DESC, s.id`,
		)
		.bind(input.previewId, input.orgId, now, now)
		.all<PackagePreviewShare>()
	return results
}

export async function revokePackagePreviewShare(input: {
	db: D1Database
	id: string
	previewId: string
	orgId: string
	now?: number
}) {
	const now = new Date(input.now ?? Date.now()).toISOString()
	return input.db
		.prepare(
			`UPDATE package_preview_shares SET revoked_at = ?
			WHERE id = ? AND preview_id = ? AND revoked_at IS NULL
				AND EXISTS (
					SELECT 1 FROM package_previews p
					WHERE p.id = package_preview_shares.preview_id AND p.org_id = ?
						AND ${activePreviewSql}
				)
			RETURNING id`,
		)
		.bind(now, input.id, input.previewId, input.orgId, now)
		.first<{ id: string }>()
}

export async function getSharedPackagePreview(input: {
	db: D1Database
	id: string
	origin: string
	tokenDigest: string
	now?: number
}) {
	const db = input.db.withSession?.('first-primary') ?? input.db
	const now = new Date(input.now ?? Date.now()).toISOString()
	return db
		.prepare(
			`SELECT p.* FROM package_preview_shares s
			JOIN package_previews p ON p.id = s.preview_id
			WHERE s.id = ? AND s.origin = ? AND s.token_digest = ?
				AND s.artifact_digest = p.artifact_digest
				AND s.revoked_at IS NULL AND s.expires_at > ? AND ${activePreviewSql}`,
		)
		.bind(input.id, input.origin, input.tokenDigest, now, now)
		.first<PackagePreviewRow>()
}

export async function recordPreviewRun(input: {
	db: D1Database
	id: string
	artifactDigest: string
	runId: string
	surface: string
	status: 'success' | 'error'
	logs: Array<{ level: string; message: string }>
}) {
	const { db, id, artifactDigest, runId, surface, status, logs } = input
	const now = new Date().toISOString()
	await db.batch([
		db
			.prepare(
				`INSERT INTO package_preview_runs
				 (preview_id, sequence, artifact_digest, run_id, surface, status, finished_at, logs)
				 SELECT p.id, 1 + coalesce((SELECT max(r.sequence) FROM package_preview_runs r
				    WHERE r.preview_id = p.id), 0), p.artifact_digest, ?, ?, ?, ?, ?
				 FROM package_previews p WHERE p.id = ? AND p.artifact_digest = ?
				 AND ${activePreviewSql}
				 ON CONFLICT (preview_id, run_id) DO NOTHING`,
			)
			.bind(
				runId,
				surface,
				status,
				now,
				JSON.stringify(logs),
				id,
				artifactDigest,
				now,
			),
		db
			.prepare(
				`DELETE FROM package_preview_runs WHERE preview_id = ? AND sequence < (
				SELECT sequence FROM package_preview_runs WHERE preview_id = ?
				ORDER BY sequence DESC LIMIT 1 OFFSET ?
			)`,
			)
			.bind(id, id, maxPreviewRuns - 1),
	])
}

type PreviewRunSummary = {
	sequence: number
	run_id: string
	artifact_digest: string
	surface: string
	status: 'success' | 'error'
	finished_at: string
}

export async function getLatestPreviewRun(input: {
	db: D1Database
	id: string
	artifactDigest: string
}) {
	const db = input.db.withSession?.('first-primary') ?? input.db
	return await db
		.prepare(
			`SELECT r.sequence, r.run_id, r.artifact_digest, r.surface, r.status, r.finished_at
		 FROM package_preview_runs r JOIN package_previews p ON p.id = r.preview_id
		 WHERE p.id = ? AND r.artifact_digest = ? AND p.artifact_digest = r.artifact_digest
		 AND ${activePreviewSql}
		 ORDER BY r.sequence DESC LIMIT 1`,
		)
		.bind(input.id, input.artifactDigest, new Date().toISOString())
		.first<PreviewRunSummary>()
}

export async function listPreviewRuns(input: {
	db: D1Database
	id: string
	orgId: string
	after?: number
}) {
	const db = input.db.withSession?.('first-primary') ?? input.db
	const latestPage = input.after === undefined
	const { results } = await db
		.prepare(
			`SELECT r.sequence, r.run_id, r.artifact_digest, r.surface, r.status, r.finished_at, r.logs
		 FROM package_preview_runs r JOIN package_previews p ON p.id = r.preview_id
		 WHERE p.id = ? AND p.org_id = ? AND r.sequence > ? AND ${activePreviewSql}
		 ORDER BY r.sequence ${latestPage ? 'DESC' : 'ASC'} LIMIT 8`,
		)
		.bind(input.id, input.orgId, input.after ?? 0, new Date().toISOString())
		.all<PreviewRunSummary & { logs: string }>()
	return (latestPage ? results.reverse() : results).map(({ logs, ...run }) => ({
		...run,
		logs: JSON.parse(logs) as Array<{ level: string; message: string }>,
	}))
}

export async function isPackagePreviewStoragePurgeable(input: {
	db: D1Database
	id: string
	orgId: string
	storageGeneration?: string | null
}) {
	const db = input.db.withSession?.('first-primary') ?? input.db
	const retained = await db
		.prepare(
			`SELECT id FROM package_previews
			 WHERE id = ? AND (org_id != ? OR (revoked_at IS NULL AND expires_at > ?
				AND (? = 0 OR storage_generation IS ?)))`,
		)
		.bind(
			input.id,
			input.orgId,
			new Date().toISOString(),
			input.storageGeneration === undefined ? 0 : 1,
			input.storageGeneration ?? null,
		)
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
			`INSERT INTO package_preview_storage (preview_id, storage_id, storage_generation)
			 SELECT p.id, ?, p.storage_generation FROM package_previews p
			 WHERE p.id = ? AND p.org_id = ?
				AND (p.target = 'mock' OR (p.grant_review_status = 'approved' AND p.preview_profile_id IS NOT NULL))
				AND p.artifact_digest = ? AND ${activePreviewSql}
				AND p.storage_generation IS ?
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
			generationFromPreviewStorageId(input.storageId),
			input.storageId,
			maxPreviewStorageBuckets,
		)
		.first<{ storage_id: string }>()
}

export async function listActivePreviewStorage(input: {
	db: D1Database
	id: string
	orgId: string
	artifactDigest: string
}) {
	const db = input.db.withSession?.('first-primary') ?? input.db
	const { results } = await db
		.prepare(
			`SELECT b.storage_id FROM package_preview_storage b
			 JOIN package_previews p ON p.id = b.preview_id
			 WHERE p.id = ? AND p.org_id = ? AND p.artifact_digest = ?
			 AND ${activePreviewSql} AND b.storage_generation IS p.storage_generation
			 ORDER BY b.storage_id`,
		)
		.bind(input.id, input.orgId, input.artifactDigest, new Date().toISOString())
		.all<{ storage_id: string }>()
	return results.map((row) => row.storage_id)
}

export async function listActivePackagePreviews(input: {
	db: D1Database
	orgId: string
	now?: number
	includeFinishing?: boolean
}) {
	const { results } = await input.db
		.prepare(
			`SELECT p.* FROM package_previews p
			 WHERE p.org_id = ? AND ${input.includeFinishing ? recoverablePreviewSql : activePreviewSql}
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
	grantReviewJson?: string
	now?: number
}) {
	return await input.db
		.prepare(
			`UPDATE package_previews AS p SET artifact_digest = ?,
				grant_review_status = CASE WHEN p.target = 'prod' THEN 'pending' END,
				grant_review_json = ?
			 WHERE p.id = ? AND p.org_id = ? AND p.creator_user_id = ?
				AND p.target = ?
				AND p.source_commit = ? AND p.artifact_digest IS NULL AND ${activePreviewSql}
			 RETURNING *`,
		)
		.bind(
			input.artifactDigest,
			input.grantReviewJson ?? null,
			input.id,
			input.orgId,
			input.creatorUserId,
			input.grantReviewJson === undefined ? 'mock' : 'prod',
			input.sourceCommit,
			new Date(input.now ?? Date.now()).toISOString(),
		)
		.first<PackagePreviewRow>()
}

export async function reservePackagePreviewRevision(input: {
	db: D1Database
	id: string
	orgId: string
	expectedArtifactDigest: string
	artifactKey: string
	target?: PackagePreviewRow['target']
}) {
	return await input.db
		.prepare(
			`INSERT INTO package_preview_revisions (preview_id, artifact_key)
			 SELECT p.id, ? FROM package_previews p
			 WHERE p.id = ? AND p.org_id = ? AND p.target = ?
				AND p.artifact_digest = ? AND ${activePreviewSql}
				AND p.promotion_commit IS NULL
				AND (SELECT COUNT(*) FROM package_preview_revisions r WHERE r.preview_id = p.id) < ?
			 RETURNING artifact_key`,
		)
		.bind(
			input.artifactKey,
			input.id,
			input.orgId,
			input.target ?? 'mock',
			input.expectedArtifactDigest,
			new Date().toISOString(),
			maxPreviewRevisions,
		)
		.first<{ artifact_key: string }>()
}

export async function activatePackagePreviewRevision(input: {
	db: D1Database
	id: string
	orgId: string
	expectedArtifactDigest: string
	artifactKey: string
	artifactDigest: string
	sourceCommit: string
	storageGeneration: string | null
	grantReviewJson?: string
}) {
	return await input.db
		.prepare(
			`UPDATE package_previews AS p
			 SET artifact_digest = ?, artifact_key = ?, source_commit = ?,
				storage_generation = COALESCE(?, storage_generation),
				grant_review_status = CASE WHEN p.target = 'prod' THEN 'pending' END,
				grant_review_json = ?, grant_reviewed_by = NULL, grant_reviewed_at = NULL,
				preview_profile_id = NULL
			 WHERE p.id = ? AND p.org_id = ? AND p.target = ?
				AND p.artifact_digest = ? AND ${activePreviewSql}
				AND p.promotion_commit IS NULL
				AND EXISTS (SELECT 1 FROM package_preview_revisions r
					WHERE r.preview_id = p.id AND r.artifact_key = ?)
			 RETURNING *`,
		)
		.bind(
			input.artifactDigest,
			input.artifactKey,
			input.sourceCommit,
			input.storageGeneration,
			input.grantReviewJson ?? null,
			input.id,
			input.orgId,
			input.grantReviewJson === undefined ? 'mock' : 'prod',
			input.expectedArtifactDigest,
			new Date().toISOString(),
			input.artifactKey,
		)
		.first<PackagePreviewRow>()
}

export async function listPackagePreviewRevisionKeys(
	db: D1Database,
	id: string,
) {
	const { results } = await db
		.prepare(
			'SELECT artifact_key FROM package_preview_revisions WHERE preview_id = ? ORDER BY artifact_key',
		)
		.bind(id)
		.all<{ artifact_key: string }>()
	return results.map((row) => row.artifact_key)
}

export async function decidePackagePreviewGrantReview(input: {
	db: D1Database
	id: string
	orgId: string
	sourceCommit: string
	artifactDigest: string
	ownerId: string
	profileId: string | null
}) {
	const now = new Date().toISOString()
	return await input.db
		.prepare(
			`UPDATE package_previews AS p
			 SET grant_review_status = ?, grant_reviewed_by = ?,
				grant_reviewed_at = ?, preview_profile_id = ?
			 WHERE p.id = ? AND p.org_id = ? AND p.target = 'prod'
				AND p.source_commit = ? AND p.artifact_digest = ?
				AND p.grant_review_status = 'pending' AND p.grant_review_json IS NOT NULL
				AND ${activePreviewSql}
				AND EXISTS (SELECT 1 FROM org_memberships m
					WHERE m.org_id = p.org_id AND m.user_id = ? AND m.role = 'owner'
					AND m.deleted_at IS NULL)
			 RETURNING *`,
		)
		.bind(
			input.profileId ? 'approved' : 'rejected',
			input.ownerId,
			now,
			input.profileId,
			input.id,
			input.orgId,
			input.sourceCommit,
			input.artifactDigest,
			now,
			input.ownerId,
		)
		.first<PackagePreviewRow>()
}

export async function deletePackagePreviewRevisionKey(
	db: D1Database,
	id: string,
	key: string,
) {
	await db
		.prepare(
			'DELETE FROM package_preview_revisions WHERE preview_id = ? AND artifact_key = ?',
		)
		.bind(id, key)
		.run()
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
			`UPDATE package_previews AS p SET revoked_at = ?
			 WHERE id = ? AND org_id = ? AND revoked_at IS NULL
				AND NOT (${finishingPromotionSql})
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
			`SELECT p.id, p.org_id, p.artifact_digest,
			 ((p.expires_at <= ? OR coalesce(p.revoked_at <= ?, 0))
				AND NOT (${finishingPromotionSql})) AS terminal
			 FROM package_previews p
			 WHERE (terminal OR EXISTS (
				SELECT 1 FROM package_preview_storage b WHERE b.preview_id = p.id
				AND b.storage_generation IS NOT p.storage_generation
			 ))
			 AND (purge_retry_at IS NULL OR purge_retry_at <= ?)
			 ORDER BY coalesce(purge_retry_at, min(expires_at, coalesce(revoked_at, expires_at))), id
			 LIMIT 10`,
		)
		.bind(cutoff, cutoff, now)
		.all<
			Pick<PackagePreviewRow, 'id' | 'org_id' | 'artifact_digest'> & {
				terminal: number
			}
		>()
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

export async function listPreviewBucketsForPurge(
	db: D1Database,
	id: string,
	terminal: boolean,
) {
	const { results } = await db
		.prepare(
			`SELECT b.storage_id FROM package_preview_storage b
			 JOIN package_previews p ON p.id = b.preview_id
			 WHERE b.preview_id = ? AND (? OR b.storage_generation IS NOT p.storage_generation)
			 ORDER BY b.storage_id LIMIT 20`,
		)
		.bind(id, terminal ? 1 : 0)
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
			`DELETE FROM package_previews AS p WHERE id = ?
			 AND (expires_at <= ? OR revoked_at <= ?)
			 AND NOT (${finishingPromotionSql})
			 AND NOT EXISTS (SELECT 1 FROM package_preview_storage WHERE preview_id = ?)
			 AND NOT EXISTS (SELECT 1 FROM package_preview_revisions WHERE preview_id = ?)`,
		)
		.bind(id, cutoff, cutoff, id, id)
		.run()
}
