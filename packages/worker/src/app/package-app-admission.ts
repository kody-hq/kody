import type { PackageAppOrgOwner } from '#app/package-app-owner.ts'
import { isolateState } from '@kody-internal/shared/isolate-state.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import { reportCredentialNeedsD1Failure } from '#worker/credentials/credential-needs-d1-telemetry.ts'
import type { PackageAppArtifactProjection } from '#worker/package-runtime/package-app-colo-artifacts.ts'
import { deferWork } from '#worker/deferred-work.ts'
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
import { createPromiseLruCacheByBinding } from '#worker/package-registry/published-package-cache.ts'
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
import {
	packageAppAdmissionRecordKey,
	registerPackageAppAdmissionSnapshot,
} from '#worker/package-runtime/package-app-admission-invalidation.ts'
import {
	packageAppAdmissionSnapshotKey,
	readPackageAppAdmissionSnapshot,
} from '#worker/package-runtime/package-app-admission-snapshot.ts'

type PackageAppAdmission = {
	org: PackageAppOrgOwner
	lookup: PackageAppSlugLookup | null
	approvedCommit: string | null
	source: EntitySourceRow | null
	snapshotStartedAt?: number
	artifacts?: PackageAppArtifactProjection
}

const sourceJsonFields = Object.keys(entitySourceRowSchema.shape)
	.map((column) => `'${column}', source.${column}`)
	.join(', ')

// A package moved to another org keeps serving on its old host until the old
// org claims the slug, which deletes the redirect row.
const packageOwnerRedirectTargetSql = `SELECT package_id FROM package_owner_redirects
	WHERE old_owner_id = owner.id AND old_slug = ?2`

const inFlightAdmissionReads = isolateState(() =>
	createPromiseLruCacheByBinding<PackageAppAdmission | null>({
		retainSettled: false,
		retryInFlightRejection: 'ended-request',
	}),
)

export async function readPackageAppAdmission(input: {
	db: D1Database
	handle: string
	slug: string
	boundPackageId?: string
	snapshotKv?: KVNamespace
	preferAdmissionRecord?: boolean
}): Promise<PackageAppAdmission | null> {
	const handle = normalizeUsername(input.handle.trim())
	if (!handle || getUsernameFormatValidationError(handle)) return null
	const slug = input.slug.trim().toLowerCase()
	const coalescingKey = JSON.stringify([
		handle,
		input.slug,
		slug,
		input.boundPackageId ?? null,
		Boolean(input.preferAdmissionRecord),
		Boolean(input.snapshotKv),
	])
	return await inFlightAdmissionReads.current.for(input.db).getOrCreate({
		cacheKey: coalescingKey,
		create: () => readPackageAppAdmissionUncoalesced(input, handle, slug),
	})
}

async function readPackageAppAdmissionUncoalesced(
	input: {
		db: D1Database
		handle: string
		slug: string
		boundPackageId?: string
		snapshotKv?: KVNamespace
		preferAdmissionRecord?: boolean
	},
	handle: string,
	slug: string,
): Promise<PackageAppAdmission | null> {
	const read = (
		includeRevision: boolean,
		record?: { key: string; projectArtifacts?: boolean },
	) => {
		const live = `SELECT package.*, target.id AS owner_id, target.handle AS owner_handle,
			target.slug AS owner_slug, target.display_name AS owner_display_name,
			(SELECT published_commit FROM approved) AS approved_commit,
			CASE WHEN source.id IS NOT NULL THEN json_object(${sourceJsonFields}) END AS source_json
			${includeRevision ? ', (SELECT revision FROM package_app_admission_cache_revision WHERE id = 1) AS cache_revision' : ''}
			FROM target LEFT JOIN package ON package.id = target.package_id
			LEFT JOIN entity_sources source ON source.id = package.source_id
				AND source.user_id = package.user_id${andLiveDeletedAtSql('source')}`
		const statement = `WITH owner AS MATERIALIZED (
					SELECT h.handle AS handle, o.id, o.slug, o.display_name, 0 AS priority
					FROM handles h JOIN orgs o ON o.id = h.org_id
					WHERE h.handle = ?1${andActiveOrgSql('o')}
					UNION ALL
					SELECT o.slug, o.id, o.slug, o.display_name, 1 AS priority
					FROM orgs o WHERE o.slug = ?1${andActiveOrgSql('o')}
					ORDER BY priority LIMIT 1
				)${
					record
						? `, cached AS MATERIALIZED (
					SELECT keys.admission_json, keys.host_org_id, keys.package_id, keys.source_id
					FROM owner JOIN package_app_admission_cache_keys keys ON keys.host_org_id = owner.id
					WHERE keys.cache_key = ?4 AND keys.host_handle = ?1 AND keys.host_slug = ?5
						AND keys.package_org_id = owner.id AND keys.invalidated = 0
						AND keys.expires_at_ms > ?6 AND keys.admission_json IS NOT NULL
				)`
						: ''
				}, target AS MATERIALIZED (
					SELECT owner.*, COALESCE(?3,
						(SELECT saved_packages.id FROM saved_packages
						 WHERE saved_packages.user_id = owner.id
						   AND ${savedPackageSlugSql} = ?2${andLiveDeletedAtSql('saved_packages')}
						 ORDER BY saved_packages.id LIMIT 1),
						(${packageAppSlugRedirectTargetSql('owner.id', '?2')}),
						(${packageOwnerRedirectTargetSql})
					) AS package_id
					FROM owner
					${record ? 'WHERE NOT EXISTS (SELECT 1 FROM cached)' : ''}
				), package AS MATERIALIZED (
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
				)`
		const admission = record
			? `SELECT cached.admission_json AS cached_admission,
					cached.host_org_id AS cached_owner_id, cached.package_id AS cached_package_id,
					cached.source_id AS cached_source_id, live.*
					FROM (SELECT 1) LEFT JOIN cached ON 1
					LEFT JOIN (${live}) live ON cached.admission_json IS NULL`
			: live
		const sql = record?.projectArtifacts
			? `${statement}, admitted AS (${admission})
			SELECT admitted.*, (
				SELECT json_object('revision', n.revision, 'epoch', n.epoch, 'hostname', (
					SELECT ch.hostname FROM package_app_custom_hostnames ch
					JOIN orgs live_owner ON live_owner.id = p.user_id${andActiveOrgSql('live_owner')}
					WHERE ch.package_id = p.id AND ch.binding_kind = 'app'
						AND ch.hostname_status = 'active' AND ch.ssl_status = 'active'
						AND live_owner.slug = lower(substr(trim(p.name), 2, instr(trim(p.name), '/') - 2))
					ORDER BY ch.hostname LIMIT 1
				))
				FROM package_app_credential_needs_rollout rollout
				JOIN package_app_credential_needs n ON n.epoch = rollout.epoch AND n.complete = 1
				JOIN saved_packages p ON p.id = n.package_id AND p.user_id = n.org_id
					AND p.source_id = n.source_id${andLiveDeletedAtSql('p')}
				WHERE rollout.id = 1 AND rollout.enabled = 1
					AND n.org_id = COALESCE(admitted.cached_owner_id, admitted.user_id)
					AND n.package_id = COALESCE(admitted.cached_package_id, admitted.id)
					AND n.source_id = COALESCE(admitted.cached_source_id, admitted.source_id)
					AND n.published_commit = COALESCE(admitted.approved_commit,
						CASE WHEN json_valid(admitted.cached_admission)
							THEN json_extract(admitted.cached_admission, '$.approved_commit') END)
			) AS live_artifacts FROM admitted`
			: `${statement} ${admission}`
		return runOnD1Primary(() =>
			runD1WithRetry(() =>
				input.db
					.prepare(sql)
					.bind(
						handle,
						kodyPackageIdPattern.test(slug) ? slug : null,
						input.boundPackageId ?? null,
						...(record ? [record.key, slug, Date.now()] : []),
					)
					.first<Record<string, unknown>>(),
			),
		)
	}
	const load = (includeRevision: boolean): ReturnType<typeof read> =>
		read(includeRevision).catch((error: unknown) => {
			if (
				includeRevision &&
				String(error).includes(
					'no such table: package_app_admission_cache_revision',
				)
			)
				return load(false)
			throw error
		})
	const boundPackageId = input.boundPackageId || undefined
	if (input.preferAdmissionRecord && slug === input.slug) {
		const key = packageAppAdmissionRecordKey(handle, slug, boundPackageId)
		const readStartedAt = Date.now()
		const record = { key }
		const row = await read(true, { ...record, projectArtifacts: true })
			.catch((error: unknown) => {
				if (
					!/no such (?:table: package_app_admission_cache_(?:keys|revision)|column: keys\.admission_json)\b/.test(
						String(error),
					)
				)
					reportCredentialNeedsD1Failure('admission-projection', error)
				if (
					!/no such table: package_app_credential_needs(?:_rollout)?\b/.test(
						String(error),
					)
				)
					throw error
				return read(true, record)
			})
			.catch((error: unknown) => {
				if (
					/no such (?:table: package_app_admission_cache_(?:keys|revision)|column: keys\.admission_json)\b/.test(
						String(error),
					)
				)
					return load(false)
				throw error
			})
		if (typeof row?.['cached_admission'] === 'string') {
			try {
				const raw: unknown = JSON.parse(row['cached_admission'])
				if (
					isRecord(raw) &&
					isCacheableAdmission(raw) &&
					raw['owner_id'] === row['cached_owner_id'] &&
					raw['user_id'] === row['cached_owner_id'] &&
					raw['id'] === row['cached_package_id'] &&
					raw['source_id'] === row['cached_source_id']
				) {
					const admission = mapAdmission(raw, input.slug)
					const source = admission?.source
					if (
						source &&
						source.id === row['cached_source_id'] &&
						source.user_id === row['cached_owner_id'] &&
						source.entity_kind === 'package'
					)
						return withLiveArtifacts(admission, row)
				}
			} catch (error) {
				console.warn('package-app-admission-record-decode-failed', error)
			}
			return mapAdmission(await load(false), input.slug)
		}
		const admission = mapAdmission(
			row?.['owner_id'] == null ? null : row,
			input.slug,
		)
		if (
			row &&
			isCacheableAdmission(row) &&
			row['owner_id'] === row['user_id'] &&
			admission?.source?.entity_kind === 'package'
		) {
			void deferWork('package-app-admission-record-write-failed', () =>
				registerPackageAppAdmissionSnapshot({
					db: input.db,
					key,
					handle,
					slug,
					hostOrgId: String(row['owner_id']),
					packageOrgId: String(row['user_id']),
					packageId: String(row['id']),
					sourceId: String(row['source_id']),
					readStartedAt,
					revision: Number(row['cache_revision']),
					admissionJson: JSON.stringify({ ...row, live_artifacts: undefined }),
				}),
			)
		}
		return withLiveArtifacts(admission, row)
	}
	if (!input.snapshotKv || slug !== input.slug)
		return mapAdmission(await load(false), input.slug)
	const key = packageAppAdmissionSnapshotKey({
		handle,
		slug,
		...(boundPackageId && { boundPackageId }),
	})
	const snapshot = await readPackageAppAdmissionSnapshot({
		kv: input.snapshotKv,
		key,
		load: () => load(true),
		decode: (value) => (isRecord(value) ? value : null),
		isCacheable: isCacheableAdmission,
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

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function withLiveArtifacts(
	admission: PackageAppAdmission | null,
	row: Record<string, unknown> | null,
) {
	if (
		!admission?.source ||
		!admission.approvedCommit ||
		typeof row?.['live_artifacts'] !== 'string'
	)
		return admission
	let value: unknown
	try {
		value = JSON.parse(row['live_artifacts'])
	} catch {
		return admission
	}
	if (
		isRecord(value) &&
		typeof value.revision === 'string' &&
		typeof value.epoch === 'number' &&
		(value.hostname === null || typeof value.hostname === 'string')
	) {
		return {
			...admission,
			artifacts: {
				revision: value.revision,
				epoch: value.epoch,
				hostname: value.hostname,
			},
		}
	}
	return admission
}

function isCacheableAdmission(row: Record<string, unknown>) {
	return (
		typeof row['cache_revision'] === 'number' &&
		typeof row['approved_commit'] === 'string' &&
		typeof row['owner_id'] === 'string' &&
		typeof row['id'] === 'string' &&
		typeof row['user_id'] === 'string' &&
		typeof row['source_id'] === 'string' &&
		typeof row['source_json'] === 'string'
	)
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
		source:
			typeof row['source_json'] === 'string'
				? mapEntitySourceRow(JSON.parse(row['source_json']))
				: null,
	}
}
