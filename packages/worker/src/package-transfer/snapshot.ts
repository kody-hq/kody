import { createJobStorageId } from '@kody-internal/shared/jobs/storage-id.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { jobVectorId } from '#mcp/jobs-vectorize.ts'
import { jobsData, type JobsDataEnv } from '#worker/jobs/jobs-data.ts'
import { requirePackageIdFromJobId } from '#worker/jobs/package-job-id.ts'
import { transferredPackageName } from '#worker/org-transfer/plan.ts'
import {
	orgTransferBucketEntryTables,
	orgTransferOwnerTables,
	readOrgTransferGrants,
	type OrgTransferOrg,
	type OrgTransferRow,
	type OrgTransferSnapshot,
	type OrgTransferTableRows,
} from '#worker/org-transfer/snapshot.ts'
import { savedPackageVectorId } from '#worker/package-registry/repo.ts'
import { buildPackageStorageId } from '#worker/storage-ids.ts'
import {
	loadCredentialTransferSourceRows,
	virtualTargetUserBucket,
} from './credentials.ts'

/** `json_each` over one bound JSON array, so a set costs one bind. */
const inJson = (column: string, param: string) =>
	`${column} IN (SELECT value FROM json_each(${param}))`

function emptyTables(): OrgTransferTableRows {
	return Object.fromEntries(
		[
			...Object.keys(orgTransferOwnerTables),
			...Object.keys(orgTransferBucketEntryTables),
		].map((table) => [table, [] as Array<OrgTransferRow>]),
	) as OrgTransferTableRows
}

function text(row: OrgTransferRow, column: string) {
	return String(row[column] ?? '')
}

async function rows(
	db: D1Database,
	sql: string,
	...bindings: Array<unknown>
): Promise<Array<OrgTransferRow>> {
	const maxRows = 2000
	const { results } = await db
		.prepare(`${sql} LIMIT ${maxRows + 1}`)
		.bind(...bindings)
		.all<OrgTransferRow>()
	if ((results?.length ?? 0) > maxRows)
		throw new McpCallerError(
			`Transfer refused: a resource lookup exceeds the planning budget of ${maxRows} rows. Narrow the batch before trying again.`,
		)
	return results ?? []
}

const json = (values: Iterable<string>) => JSON.stringify([...new Set(values)])

/**
 * The org transfer snapshot for a selected-package move, read by package id,
 * source id, job id, and storage id instead of whole owner tables, so its
 * cost follows the moved packages and the edges they touch, not the size of
 * either org. Rows the planner never moves for a package transfer (repos,
 * MCP servers, OAuth apps, integrations, secret providers, memories) are not
 * read. The source side also carries what review needs to find edges into the
 * moved set: old-org artifacts whose recorded dependencies name a moved
 * package, with their sources and packages, and the moved packages' own
 * package-scoped secret buckets. The target side carries only rows that can
 * clash with the moved rows, plus the target's user-scope secrets named by a
 * moved webhook.
 */
export async function loadPackageTransferSnapshot(input: {
	env: JobsDataEnv & Pick<Env, 'APP_DB'>
	from: OrgTransferOrg
	to: OrgTransferOrg
	packageIds: ReadonlySet<string>
	/** Secrets moved in the same batch (adminCredentialTransfer). */
	credentialIds?: ReadonlySet<string>
	actorUserId?: string
}): Promise<OrgTransferSnapshot> {
	const db = input.env.APP_DB
	const credentialIds = input.credentialIds ?? new Set<string>()
	const fromId = input.from.id
	const toId = input.to.id
	const packageIdsJson = json(input.packageIds)
	const [savedPackages, entitySources, sourceJobs, members, credentialRows] =
		await Promise.all([
			rows(
				db,
				`SELECT rowid AS __rowid, * FROM saved_packages
				 WHERE user_id = ?1 AND ${inJson('id', '?2')}`,
				fromId,
				packageIdsJson,
			),
			rows(
				db,
				`SELECT rowid AS __rowid, * FROM entity_sources
				 WHERE user_id = ?1 AND entity_kind = 'package' AND ${inJson('entity_id', '?2')}`,
				fromId,
				packageIdsJson,
			),
			jobsData(input.env)
				.listJobsForUser({ userId: fromId })
				.then((jobs) =>
					jobs.filter((job) => {
						try {
							return input.packageIds.has(requirePackageIdFromJobId(job.id))
						} catch {
							return false
						}
					}),
				),
			db
				.prepare(
					`SELECT user_id, role FROM org_memberships
					 WHERE org_id = ? AND deleted_at IS NULL`,
				)
				.bind(toId)
				.all<{ user_id: string; role: string }>(),
			credentialIds.size === 0
				? { entries: [], buckets: [], integrations: [] }
				: loadCredentialTransferSourceRows({
						db,
						fromOrgId: fromId,
						credentialIds,
						actorUserId: input.actorUserId,
					}),
		])
	const sourceIds = entitySources.map((row) => text(row, 'id'))
	const sourceIdsJson = json(sourceIds)
	const jobIds = sourceJobs.map((job) => job.id)
	const jobIdsJson = json(jobIds)
	const storageIdsJson = json([
		...[...input.packageIds].map(buildPackageStorageId),
		...input.packageIds,
		...sourceJobs.map(
			(job) => job.record.storageId ?? createJobStorageId(job.id),
		),
	])
	const vectorIdsJson = json([
		...[...input.packageIds].map(savedPackageVectorId),
		...jobIds.map(jobVectorId),
	])
	const kodyIdsJson = json(
		savedPackages.map((row) => text(row, 'kody_id').toLowerCase()),
	)
	const newNamesJson = json(
		savedPackages.map((row) => transferredPackageName(row, input.to.slug)),
	)
	// Recorded dependencies name a package by id or by source id.
	const dependencyKeysJson = json([...input.packageIds, ...sourceIds])

	const byPackage = (table: string, ownerColumn = 'user_id') =>
		rows(
			db,
			`SELECT rowid AS __rowid, * FROM ${table}
			 WHERE ${ownerColumn} = ?1 AND ${inJson('package_id', '?2')}`,
			fromId,
			packageIdsJson,
		)
	const bySource = (table: string) =>
		rows(
			db,
			`SELECT rowid AS __rowid, * FROM ${table}
			 WHERE user_id = ?1 AND ${inJson('source_id', '?2')}`,
			fromId,
			sourceIdsJson,
		)
	const packageStorage = (ownerId: string) =>
		rows(
			db,
			`SELECT rowid AS __rowid, * FROM user_storage_buckets
			 WHERE user_id = ?1 AND (
				${inJson('storage_id', '?2')}
				OR (kind = 'package' AND EXISTS (
					SELECT 1 FROM json_each(?3) p WHERE storage_id LIKE p.value || ':%'
				))
			 )`,
			ownerId,
			storageIdsJson,
			packageIdsJson,
		)

	const source = emptyTables()
	const target = emptyTables()
	source.saved_packages = savedPackages
	source.entity_sources = entitySources
	const [
		sourceRows,
		importerArtifacts,
		targetPackages,
		targetSources,
		targetListings,
		targetStorage,
		targetWebhooks,
	] = await Promise.all([
		Promise.all([
			byPackage('package_capability_approvals', 'owner_user_id'),
			byPackage('package_security_audits', 'owner_user_id'),
			byPackage('package_app_cookie_warnings', 'owner_user_id'),
			byPackage('package_approval_requests', 'owner_user_id'),
			byPackage('package_merge_requests', 'owner_user_id'),
			bySource('published_bundle_artifacts'),
			bySource('entity_source_artifacts_push_subscriptions'),
			byPackage('community_listings', 'owner_user_id'),
			rows(
				db,
				`SELECT rowid AS __rowid, * FROM community_forks
				 WHERE forker_user_id = ?1 AND ${inJson('forked_package_id', '?2')}`,
				fromId,
				packageIdsJson,
			),
			packageStorage(fromId),
			byPackage('webhook_endpoints'),
			byPackage('webhook_apply_destination_grants'),
			byPackage('webhook_apply_destination_pending'),
			byPackage('package_kody_id_redirects'),
			byPackage('package_slug_redirects'),
			byPackage('saved_package_search_index_debt'),
			rows(
				db,
				`SELECT rowid AS __rowid, * FROM vector_embed_fingerprints
				 WHERE user_id = ?1 AND ${inJson('vector_id', '?2')}`,
				fromId,
				vectorIdsJson,
			),
			byPackage('enablements', 'org_id'),
			readOrgTransferGrants(db, fromId, {
				packageIdsJson,
				jobIdsJson,
				credentialIdsJson: json(credentialIds),
			}),
			rows(
				db,
				`SELECT rowid AS __rowid, * FROM secret_buckets
				 WHERE user_id = ?1 AND scope = 'package' AND ${inJson('binding_key', '?2')}`,
				fromId,
				packageIdsJson,
			),
			rows(
				db,
				`SELECT e.rowid AS __rowid, e.* FROM secret_entries e
				 JOIN secret_buckets b ON b.id = e.bucket_id
				 WHERE b.user_id = ?1 AND b.scope = 'package' AND ${inJson('b.binding_key', '?2')}`,
				fromId,
				packageIdsJson,
			),
		]),
		rows(
			db,
			`SELECT rowid AS __rowid, * FROM published_bundle_artifacts
			 WHERE user_id = ?1 AND NOT ${inJson('source_id', '?2')}
			   AND EXISTS (
				SELECT 1 FROM json_each(?3) k
				WHERE instr(dependencies_json, k.value) > 0
			   )`,
			fromId,
			sourceIdsJson,
			dependencyKeysJson,
		),
		rows(
			db,
			`SELECT rowid AS __rowid, * FROM saved_packages
			 WHERE user_id = ?1 AND (
				${inJson('id', '?2')} OR ${inJson('name', '?3')}
				OR ${inJson('lower(kody_id)', '?4')}
			 )`,
			toId,
			packageIdsJson,
			newNamesJson,
			kodyIdsJson,
		),
		rows(
			db,
			`SELECT rowid AS __rowid, * FROM entity_sources
			 WHERE user_id = ?1 AND (
				(entity_kind = 'package' AND ${inJson('entity_id', '?2')})
				OR ${inJson('id', '?3')}
			 )`,
			toId,
			packageIdsJson,
			sourceIdsJson,
		),
		rows(
			db,
			`SELECT rowid AS __rowid, * FROM community_listings
			 WHERE owner_user_id = ?1 AND (
				${inJson('package_id', '?2')} OR ${inJson('lower(kody_id)', '?3')}
			 )`,
			toId,
			packageIdsJson,
			kodyIdsJson,
		),
		packageStorage(toId),
		rows(
			db,
			`SELECT rowid AS __rowid, * FROM webhook_endpoints
			 WHERE user_id = ?1 AND ${inJson('package_id', '?2')}`,
			toId,
			packageIdsJson,
		),
	])
	;[
		source.package_capability_approvals,
		source.package_security_audits,
		source.package_app_cookie_warnings,
		source.package_approval_requests,
		source.package_merge_requests,
		source.published_bundle_artifacts,
		source.entity_source_artifacts_push_subscriptions,
		source.community_listings,
		source.community_forks,
		source.user_storage_buckets,
		source.webhook_endpoints,
		source.webhook_apply_destination_grants,
		source.webhook_apply_destination_pending,
		source.package_kody_id_redirects,
		source.package_slug_redirects,
		source.saved_package_search_index_debt,
		source.vector_embed_fingerprints,
		source.enablements,
		source.grants,
		source.secret_buckets,
		source.secret_entries,
	] = sourceRows
	target.saved_packages = targetPackages
	target.entity_sources = targetSources
	target.community_listings = targetListings
	target.user_storage_buckets = targetStorage
	target.webhook_endpoints = targetWebhooks
	const [authority, profiles, targetProfiles] = await Promise.all([
		byPackage('package_app_authority', 'owner_id'),
		rows(
			db,
			`SELECT rowid AS __rowid, * FROM profiles
			 WHERE org_id = ?1 AND ${inJson('package_app_id', '?2')}`,
			fromId,
			packageIdsJson,
		),
		rows(
			db,
			`SELECT p.rowid AS __rowid, p.* FROM profiles p WHERE p.org_id = ?1
			   AND (p.acting_user_id, p.name) IN (
			     SELECT acting_user_id, name FROM profiles
			     WHERE org_id = ?2 AND ${inJson('package_app_id', '?3')}
			   )`,
			toId,
			fromId,
			packageIdsJson,
		),
	])
	source.package_app_authority = authority
	source.profiles = profiles
	target.profiles = targetProfiles
	source.user_integrations = credentialRows.integrations
	if (credentialRows.integrations.length > 0) {
		const names = json(
			credentialRows.integrations.map((row) => text(row, 'name')),
		)
		;[target.user_integrations, target.mcp_server_settings] = await Promise.all(
			[
				rows(
					db,
					`SELECT rowid AS __rowid, name, deleted_at FROM user_integrations
			 WHERE user_id = ?1 AND ${inJson('name', '?2')}`,
					toId,
					names,
				),
				rows(
					db,
					`SELECT rowid AS __rowid, name, deleted_at FROM mcp_server_settings
			 WHERE user_id = ?1 AND ${inJson('name', '?2')}`,
					toId,
					names,
				),
			],
		)
	}

	// Edges into the moved set, for review; the planner's narrowing drops them.
	source.published_bundle_artifacts.push(...importerArtifacts)
	const importerSourceIdsJson = json(
		importerArtifacts.map((row) => text(row, 'source_id')),
	)
	// Target user-scope secrets a moved webhook verifies with or a moved
	// credential's name clashes with.
	const hmacSecretNamesJson = json([
		...source.webhook_endpoints
			.map((row) => row['hmac_secret_name'])
			.filter((name): name is string => typeof name === 'string'),
		...credentialRows.entries.map((row) => text(row, 'name')),
	])
	const slugsJson = json([
		...JSON.parse(kodyIdsJson),
		...source.package_slug_redirects.map((row) => text(row, 'old_slug')),
	])
	const [
		importerSources,
		targetKodyIdRedirects,
		targetSlugRedirects,
		targetUserBuckets,
		targetUserEntries,
	] = await Promise.all([
		rows(
			db,
			`SELECT rowid AS __rowid, * FROM entity_sources
			 WHERE user_id = ?1 AND entity_kind = 'package' AND ${inJson('id', '?2')}`,
			fromId,
			importerSourceIdsJson,
		),
		rows(
			db,
			`SELECT rowid AS __rowid, * FROM package_kody_id_redirects
			 WHERE user_id = ?1 AND ${inJson('old_kody_id', '?2')}`,
			toId,
			json(
				source.package_kody_id_redirects.map((row) => text(row, 'old_kody_id')),
			),
		),
		rows(
			db,
			`SELECT rowid AS __rowid, * FROM package_slug_redirects
			 WHERE user_id = ?1 AND ${inJson('old_slug', '?2')}`,
			toId,
			slugsJson,
		),
		rows(
			db,
			`SELECT rowid AS __rowid, * FROM secret_buckets
			 WHERE user_id = ?1 AND scope = 'user'`,
			toId,
		),
		rows(
			db,
			`SELECT e.rowid AS __rowid, e.* FROM secret_entries e
			 JOIN secret_buckets b ON b.id = e.bucket_id
			 WHERE b.user_id = ?1 AND b.scope = 'user' AND ${inJson('e.name', '?2')}`,
			toId,
			hmacSecretNamesJson,
		),
	])
	source.entity_sources.push(...importerSources)
	const importerIdsJson = json(
		importerSources.map((row) => text(row, 'entity_id')),
	)
	source.saved_packages.push(
		...(await rows(
			db,
			`SELECT rowid AS __rowid, * FROM saved_packages
			 WHERE user_id = ?1 AND ${inJson('id', '?2')} AND NOT ${inJson('id', '?3')}`,
			fromId,
			importerIdsJson,
			packageIdsJson,
		)),
	)
	target.package_kody_id_redirects = targetKodyIdRedirects
	target.package_slug_redirects = targetSlugRedirects
	target.secret_buckets = targetUserBuckets
	target.secret_entries = targetUserEntries
	if (credentialIds.size > 0) {
		const seen = new Set(source.secret_buckets.map((row) => row.__rowid))
		source.secret_buckets.push(
			...credentialRows.buckets.filter((row) => !seen.has(row.__rowid)),
		)
		const seenEntries = new Set(source.secret_entries.map((row) => row.__rowid))
		source.secret_entries.push(
			...credentialRows.entries.filter((row) => !seenEntries.has(row.__rowid)),
		)
		// A deleted-but-unpurged target bucket stays and clashes instead.
		if (targetUserBuckets.length === 0) {
			target.secret_buckets = [virtualTargetUserBucket(toId)]
		}
	}

	return {
		from: input.from,
		to: input.to,
		source,
		target,
		sourceJobs,
		targetMembers: new Map(
			(members.results ?? []).map((row) => [row.user_id, row.role]),
		),
		// Selected transfers do not move MCP servers.
		hubServerIds: { from: new Set(), to: new Set() },
		personalGrantCredentialIds: new Set(),
		sourceLiveMemoryCount: 0,
	}
}
