import type { PackageAppOrgOwner } from '#app/package-app-owner.ts'
import { readD1Metadata } from '#worker/d1-replica-reads.ts'
import {
	getUsernameFormatValidationError,
	normalizeUsername,
} from '#worker/identity/username.ts'
import {
	servedPackageCapabilityApprovalFilterSql,
	servedPackageCapabilityApprovalOrderSql,
} from '#worker/package-capabilities/capability-approvals-repo.ts'
import type { PackageAppSlugLookup } from '#worker/package-invocations/invoke-contract-cache.ts'
import { getPackageNameLeaf } from '#worker/package-registry/package-name.ts'
import {
	mapSavedPackageRow,
	packageAppSlugRedirectTargetSql,
	savedPackageSlugSql,
} from '#worker/package-registry/repo.ts'
import { kodyPackageIdPattern } from '#worker/package-registry/types.ts'
import { mapEntitySourceRow } from '#worker/repo/entity-sources.ts'
import {
	entitySourceRowSchema,
	type EntitySourceRow,
} from '#worker/repo/types.ts'
import {
	andActiveOrgSql,
	andLiveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'

type PackageAppAdmission = {
	org: PackageAppOrgOwner
	lookup: PackageAppSlugLookup | null
	approvedCommit: string | null
	source: EntitySourceRow | null
}

const sourceJsonFields = Object.keys(entitySourceRowSchema.shape)
	.map((column) => `'${column}', source.${column}`)
	.join(', ')

// A package moved to another org keeps serving on its old host until the old
// org claims the slug, which deletes the redirect row.
const packageOwnerRedirectTargetSql = `SELECT package_id FROM package_owner_redirects
	WHERE old_owner_id = owner.id AND old_slug = ?2`

export async function readPackageAppAdmission(input: {
	db: D1Database
	handle: string
	slug: string
	boundPackageId?: string
}): Promise<PackageAppAdmission | null> {
	const handle = normalizeUsername(input.handle.trim())
	if (!handle || getUsernameFormatValidationError(handle)) return null
	const slug = input.slug.trim().toLowerCase()
	const row = await readD1Metadata(input.db, (db) =>
		db
			.prepare(
				`WITH owner AS (
					SELECT h.handle AS handle, o.id, o.slug, o.display_name, 0 AS priority
					FROM handles h JOIN orgs o ON o.id = h.org_id
					WHERE h.handle = ?1${andActiveOrgSql('o')}
					UNION ALL
					SELECT o.slug, o.id, o.slug, o.display_name, 1 AS priority
					FROM orgs o WHERE o.slug = ?1${andActiveOrgSql('o')}
					ORDER BY priority LIMIT 1
				), target AS (
					SELECT owner.*, COALESCE(?3,
						(SELECT saved_packages.id FROM saved_packages
						 WHERE saved_packages.user_id = owner.id
						   AND ${savedPackageSlugSql} = ?2${andLiveDeletedAtSql('saved_packages')}
						 ORDER BY saved_packages.id LIMIT 1),
						(${packageAppSlugRedirectTargetSql('owner.id', '?2')}),
						(${packageOwnerRedirectTargetSql})
					) AS package_id
					FROM owner
				), package AS (
					SELECT saved_packages.* FROM target
					JOIN saved_packages ON saved_packages.id = target.package_id
						AND (saved_packages.user_id = target.id
							OR saved_packages.id = (${packageOwnerRedirectTargetSql.replaceAll('owner.id', 'target.id')}))${andLiveDeletedAtSql('saved_packages')}
				), approved AS (
					SELECT approval.published_commit FROM package
					JOIN entity_sources source ON source.id = package.source_id
						AND source.user_id = package.user_id
						AND source.published_commit IS NOT NULL${andLiveDeletedAtSql('source')}
					JOIN package_capability_approvals approval ON approval.package_id = package.id
						AND approval.owner_user_id = package.user_id
					WHERE package.has_app = 1 AND package.is_internet_visible = 1
						AND ${servedPackageCapabilityApprovalFilterSql}
					ORDER BY ${servedPackageCapabilityApprovalOrderSql}
					LIMIT 1
				)
				SELECT package.*, target.id AS owner_id, target.handle AS owner_handle,
					target.slug AS owner_slug, target.display_name AS owner_display_name,
					(SELECT published_commit FROM approved) AS approved_commit,
					CASE WHEN source.id IS NOT NULL THEN json_object(${sourceJsonFields}) END AS source_json
				FROM target LEFT JOIN package ON package.id = target.package_id
				LEFT JOIN entity_sources source ON source.id = package.source_id
					AND source.user_id = package.user_id${andLiveDeletedAtSql('source')}`,
			)
			.bind(
				handle,
				kodyPackageIdPattern.test(slug) ? slug : null,
				input.boundPackageId ?? null,
			)
			.first<Record<string, unknown>>(),
	)
	if (!row) return null
	const savedPackage = row['id'] == null ? null : mapSavedPackageRow(row)
	return {
		org: {
			userId: ownerIdFromStored(String(row['owner_id'])),
			username: String(row['owner_handle']),
			displayName:
				String(row['owner_display_name'] ?? '').trim() ||
				String(row['owner_slug']),
		},
		lookup: savedPackage
			? {
					savedPackage,
					retired: getPackageNameLeaf(savedPackage.name) !== input.slug,
				}
			: null,
		approvedCommit:
			row['approved_commit'] == null ? null : String(row['approved_commit']),
		source:
			typeof row['source_json'] === 'string'
				? mapEntitySourceRow(JSON.parse(row['source_json']))
				: null,
	}
}
