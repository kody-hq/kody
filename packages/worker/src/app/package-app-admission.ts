import type { PackageAppOrgOwner } from '#app/package-app-owner.ts'
import { packageCredentialSuppliersFlagKey } from '#universal/feature-flags/registry.ts'
import { packageCredentialSuppliersFlagSql } from '#worker/credentials/credential-suppliers-flag.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { isMissingFeatureFlagsTable } from '#worker/feature-flags/service.ts'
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
import { registerPackageAppAdmissionSnapshot } from '#worker/package-runtime/package-app-admission-invalidation.ts'
import {
	packageAppAdmissionSnapshotKey,
	readPackageAppAdmissionSnapshot,
} from '#worker/package-runtime/package-app-admission-snapshot.ts'

type PackageAppAdmission = {
	org: PackageAppOrgOwner
	lookup: PackageAppSlugLookup | null
	approvedCommit: string | null
	source: EntitySourceRow | null
	supplierFlag: string | null
	snapshotStartedAt?: number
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
	includeSupplierFlag?: boolean
	snapshotKv?: KVNamespace
}): Promise<PackageAppAdmission | null> {
	const handle = normalizeUsername(input.handle.trim())
	if (!handle || getUsernameFormatValidationError(handle)) return null
	const slug = input.slug.trim().toLowerCase()
	const read = (includeSupplierFlag: boolean, includeRevision: boolean) =>
		runOnD1Primary(() =>
			input.db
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
					${
						includeSupplierFlag
							? `CASE WHEN (SELECT published_commit FROM approved) IS NOT NULL THEN ${packageCredentialSuppliersFlagSql('package.user_id', '?4')} END`
							: 'NULL'
					} AS supplier_flag,
					CASE WHEN source.id IS NOT NULL THEN json_object(${sourceJsonFields}) END AS source_json
					${includeRevision ? ', (SELECT revision FROM package_app_admission_cache_revision WHERE id = 1) AS cache_revision' : ''}
				FROM target LEFT JOIN package ON package.id = target.package_id
				LEFT JOIN entity_sources source ON source.id = package.source_id
					AND source.user_id = package.user_id${andLiveDeletedAtSql('source')}`,
				)
				.bind(
					handle,
					kodyPackageIdPattern.test(slug) ? slug : null,
					input.boundPackageId ?? null,
					...(includeSupplierFlag ? [packageCredentialSuppliersFlagKey] : []),
				)
				.first<Record<string, unknown>>(),
		)
	const includeSupplierFlag = input.includeSupplierFlag === true
	const load = (includeRevision: boolean): ReturnType<typeof read> =>
		read(includeSupplierFlag, includeRevision).catch((error: unknown) => {
			if (includeSupplierFlag && isMissingFeatureFlagsTable(error))
				return read(false, false)
			if (
				includeRevision &&
				String(error).includes(
					'no such table: package_app_admission_cache_revision',
				)
			)
				return load(false)
			throw error
		})
	if (!input.snapshotKv || input.boundPackageId || slug !== input.slug)
		return mapAdmission(await load(false), input.slug)
	const key = packageAppAdmissionSnapshotKey({
		handle,
		slug,
		includeSupplierFlag,
	})
	const snapshot = await readPackageAppAdmissionSnapshot({
		kv: input.snapshotKv,
		key,
		load: () => load(true),
		decode: (value) =>
			value && typeof value === 'object' && !Array.isArray(value)
				? (value as Record<string, unknown>)
				: null,
		isCacheable: (row) =>
			typeof row['cache_revision'] === 'number' &&
			typeof row['approved_commit'] === 'string' &&
			typeof row['owner_id'] === 'string' &&
			typeof row['id'] === 'string' &&
			typeof row['user_id'] === 'string' &&
			typeof row['source_id'] === 'string' &&
			typeof row['source_json'] === 'string',
		beforeStore: ({ value, readStartedAt }) =>
			registerPackageAppAdmissionSnapshot({
				db: input.db,
				key,
				handle,
				slug,
				hostOrgId: String(value['owner_id']),
				packageOrgId: String(value['user_id']),
				packageId: String(value['id']),
				sourceId: String(value['source_id']),
				includeSupplierFlag,
				readStartedAt,
				revision: Number(value['cache_revision']),
			}),
	})
	try {
		const admission = mapAdmission(snapshot.value, input.slug)
		if (admission && snapshot.cached)
			admission.snapshotStartedAt = snapshot.readStartedAt
		return admission
	} catch (error) {
		if (!snapshot.cached) throw error
		console.warn('package-app-admission-snapshot-decode-failed', error)
		return mapAdmission(await load(false), input.slug)
	}
}

function mapAdmission(
	row: Record<string, unknown> | null,
	slug: string,
): PackageAppAdmission | null {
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
					retired: getPackageNameLeaf(savedPackage.name) !== slug,
				}
			: null,
		approvedCommit:
			row['approved_commit'] == null ? null : String(row['approved_commit']),
		supplierFlag:
			typeof row['supplier_flag'] === 'string' ? row['supplier_flag'] : null,
		source:
			typeof row['source_json'] === 'string'
				? mapEntitySourceRow(JSON.parse(row['source_json']))
				: null,
	}
}
