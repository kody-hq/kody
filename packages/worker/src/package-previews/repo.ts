import {
	andActiveOrgSql,
	andLiveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'

const defaultPackagePreviewTtlSeconds = 7 * 24 * 60 * 60
export const maxPackagePreviewTtlSeconds = 30 * 24 * 60 * 60
const maxPreviewsPerOrg = 20
const maxPreviewsPerPackage = 5

export type PackagePreviewRow = {
	id: string
	org_id: string
	creator_user_id: string
	source_package_id: string | null
	source_id: string | null
	destination_leaf: string
	host_label: string
	kind: 'static' | 'full_stack'
	build_id: string | null
	deployment_digest: string | null
	created_at: string
	expires_at: string
	revoked_at: string | null
}

const activePreviewSql = `p.revoked_at IS NULL AND p.expires_at > ?
	AND EXISTS (SELECT 1 FROM orgs o WHERE o.id = p.org_id${andActiveOrgSql('o')})
	AND (p.source_package_id IS NULL OR EXISTS (
		SELECT 1 FROM saved_packages s WHERE s.id = p.source_package_id
			AND s.user_id = p.org_id AND s.source_id = p.source_id
			AND s.deleting_at IS NULL${andLiveDeletedAtSql('s')}
	))`

export async function reservePackagePreview(input: {
	db: D1Database
	id: string
	orgId: string
	creatorUserId: string
	source: { packageId: string; sourceId: string } | null
	destinationLeaf: string
	hostLabel: string
	kind: PackagePreviewRow['kind']
	ttlSeconds?: number
	now?: number
}) {
	const ttl = input.ttlSeconds ?? defaultPackagePreviewTtlSeconds
	if (!Number.isInteger(ttl) || ttl <= 0 || ttl > maxPackagePreviewTtlSeconds) {
		throw new RangeError('Preview TTL must be between 1 second and 30 days.')
	}
	const now = input.now ?? Date.now()
	const createdAt = new Date(now).toISOString()
	const expiresAt = new Date(now + ttl * 1000).toISOString()
	const sourcePackageId = input.source?.packageId ?? null
	const sourceId = input.source?.sourceId ?? null
	return await input.db
		.prepare(
			`INSERT INTO package_previews (
			id, org_id, creator_user_id, source_package_id, source_id,
			destination_leaf, host_label, kind, created_at, expires_at
		)
		SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
		WHERE EXISTS (SELECT 1 FROM orgs o WHERE o.id = ?${andActiveOrgSql('o')})
			AND (SELECT COUNT(*) FROM package_previews
				WHERE org_id = ? AND expires_at > ? AND revoked_at IS NULL) < ?
			AND (? IS NULL OR (
				EXISTS (SELECT 1 FROM saved_packages s WHERE s.id = ?
					AND s.user_id = ? AND s.source_id = ?
					AND s.deleting_at IS NULL${andLiveDeletedAtSql('s')})
				AND (SELECT COUNT(*) FROM package_previews
					WHERE source_package_id = ? AND expires_at > ? AND revoked_at IS NULL) < ?
			))
		RETURNING *`,
		)
		.bind(
			input.id,
			input.orgId,
			input.creatorUserId,
			sourcePackageId,
			sourceId,
			input.destinationLeaf,
			input.hostLabel,
			input.kind,
			createdAt,
			expiresAt,
			input.orgId,
			input.orgId,
			createdAt,
			maxPreviewsPerOrg,
			sourcePackageId,
			sourcePackageId,
			input.orgId,
			sourceId,
			sourcePackageId,
			createdAt,
			maxPreviewsPerPackage,
		)
		.first<PackagePreviewRow>()
}

export async function getActivePackagePreview(input: {
	db: D1Database
	target: { id: string } | { hostLabel: string }
	now?: number
}) {
	const { target } = input
	const byId = 'id' in target
	return await input.db
		.prepare(
			`SELECT p.* FROM package_previews p
		WHERE ${byId ? 'p.id' : 'p.host_label'} = ? AND ${activePreviewSql}`,
		)
		.bind(
			byId ? target.id : target.hostLabel,
			new Date(input.now ?? Date.now()).toISOString(),
		)
		.first<PackagePreviewRow>()
}

export async function listActivePackagePreviews(input: {
	db: D1Database
	orgId: string
	sourcePackageId?: string
	now?: number
}) {
	const { results } = await input.db
		.prepare(
			`SELECT p.* FROM package_previews p
		WHERE p.org_id = ? AND ${activePreviewSql}
			AND (? IS NULL OR p.source_package_id = ?)
		ORDER BY p.created_at DESC, p.id`,
		)
		.bind(
			input.orgId,
			new Date(input.now ?? Date.now()).toISOString(),
			input.sourcePackageId ?? null,
			input.sourcePackageId ?? null,
		)
		.all<PackagePreviewRow>()
	return results
}

export async function revokePackagePreview(input: {
	db: D1Database
	orgId: string
	previewId: string
	now?: number
}) {
	const result = await input.db
		.prepare(
			`UPDATE package_previews SET revoked_at = ?
		WHERE id = ? AND org_id = ? AND revoked_at IS NULL`,
		)
		.bind(
			new Date(input.now ?? Date.now()).toISOString(),
			input.previewId,
			input.orgId,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function activateStaticPreview(input: {
	db: D1Database
	orgId: string
	previewId: string
	requesterUserId: string
	buildId: string
	now?: number
}) {
	const now = new Date(input.now ?? Date.now()).toISOString()
	return await input.db
		.prepare(
			`UPDATE package_previews AS p
		SET build_id = ?, deployment_digest = b.document_sha256
		FROM publish_builds b
		WHERE p.id = ? AND p.org_id = ? AND p.kind = 'static'
			AND (p.build_id IS NULL OR p.build_id = b.id)
			AND ${activePreviewSql}
			AND b.id = ? AND b.package_id = p.id AND b.org_id = p.org_id
			AND b.requester_user_id = ? AND b.requester_user_id = p.creator_user_id
			AND b.purpose = 'direct_assets' AND b.status = 'sealed'
			AND b.expires_at > ? AND b.document_sha256 IS NOT NULL
		RETURNING *`,
		)
		.bind(
			input.buildId,
			input.previewId,
			input.orgId,
			now,
			input.buildId,
			input.requesterUserId,
			now,
		)
		.first<PackagePreviewRow>()
}

export async function insertStaticPreviewPass(input: {
	db: D1Database
	orgId: string
	previewId: string
	tokenSha256: string
	origin: string
	expiresAt: string
	now: number
}) {
	return await input.db
		.prepare(
			`INSERT INTO package_preview_passes (token_sha256, preview_id, origin, expires_at)
		SELECT ?, p.id, ?, MIN(p.expires_at, ?)
		FROM package_previews p
		WHERE p.id = ? AND p.org_id = ? AND p.kind = 'static' AND p.deployment_digest IS NOT NULL
			AND ${activePreviewSql}
		RETURNING expires_at`,
		)
		.bind(
			input.tokenSha256,
			input.origin,
			input.expiresAt,
			input.previewId,
			input.orgId,
			new Date(input.now).toISOString(),
		)
		.first<{ expires_at: string }>()
}

export async function getPreviewForPass(input: {
	db: D1Database
	previewId: string
	tokenSha256: string
	origin: string
	now: number
}) {
	const now = new Date(input.now).toISOString()
	return await input.db
		.prepare(
			`SELECT p.*, pass.expires_at AS pass_expires_at FROM package_previews p
		INNER JOIN package_preview_passes pass ON pass.preview_id = p.id
		WHERE p.id = ? AND p.kind = 'static' AND p.deployment_digest IS NOT NULL AND ${activePreviewSql}
			AND pass.token_sha256 = ? AND pass.origin = ?
			AND pass.revoked_at IS NULL AND pass.expires_at > ?`,
		)
		.bind(input.previewId, now, input.tokenSha256, input.origin, now)
		.first<PackagePreviewRow & { pass_expires_at: string }>()
}
