import { requirePackageIdFromJobId } from '#worker/jobs/package-job-id.ts'
import { isLiveRow } from '#worker/org-transfer/plan.ts'
import type {
	OrgTransferRow,
	OrgTransferSnapshot,
	OrgTransferTableRows,
} from '#worker/org-transfer/snapshot.ts'
import { packageIdFromStorageId } from '#worker/storage-ids.ts'
import { narrowCredentialTransferRows } from './credentials.ts'

/**
 * Credentials and connections never move with a package (Kent: guide owners
 * to reconnect instead). The dry run lists what the packages use instead.
 * Secrets named in `credentialIds` are the exception: they move as chosen.
 */
export const packageTransferKeptTables = [
	'user_repos',
	'mcp_server_settings',
	'mcp_user_server_instructions',
	'user_oauth_apps',
	'user_integrations',
	'secret_buckets',
	'secret_entries',
	'secret_provider_bindings',
	'secret_provider_grants',
] as const satisfies ReadonlyArray<keyof OrgTransferTableRows>

const packageGrantResourceTypes = new Set(['package', 'app'])

function text(row: OrgTransferRow, column: string) {
	return String(row[column] ?? '')
}

/**
 * Reduce a whole-org snapshot to the selected packages, so the shared org
 * transfer planner moves only them and what hangs off them (sources,
 * artifacts, listing, forks, storage, webhooks, jobs, enablements, grants).
 * The target side is left whole for clash checks.
 */
export function narrowOrgTransferSnapshotToPackages(
	snapshot: OrgTransferSnapshot,
	packageIds: ReadonlySet<string>,
	/** Secrets chosen to move with the packages; only these entries move. */
	credentialIds: ReadonlySet<string> = new Set(),
): OrgTransferSnapshot {
	const source = snapshot.source
	const inSet = (column: string) => (row: OrgTransferRow) =>
		packageIds.has(text(row, column))
	const sourceRows = source.entity_sources.filter(
		(row) => text(row, 'entity_kind') === 'package' && inSet('entity_id')(row),
	)
	const sourceIds = new Set(sourceRows.map((row) => text(row, 'id')))
	const bySource = (row: OrgTransferRow) =>
		sourceIds.has(text(row, 'source_id'))
	const sourceJobs = snapshot.sourceJobs.filter((job) => {
		try {
			return packageIds.has(requirePackageIdFromJobId(job.id))
		} catch {
			return false
		}
	})
	const jobIds = new Set(sourceJobs.map((job) => job.id))
	const narrowed: OrgTransferTableRows = {
		...source,
		saved_packages: source.saved_packages.filter(
			(row) => isLiveRow(row) && inSet('id')(row),
		),
		package_capability_approvals: source.package_capability_approvals.filter(
			inSet('package_id'),
		),
		package_security_audits: source.package_security_audits.filter(
			inSet('package_id'),
		),
		package_app_cookie_warnings: source.package_app_cookie_warnings.filter(
			inSet('package_id'),
		),
		package_app_authority: source.package_app_authority.filter(
			inSet('package_id'),
		),
		profiles: source.profiles.filter(inSet('package_app_id')),
		package_approval_requests: source.package_approval_requests.filter(
			inSet('package_id'),
		),
		package_merge_requests: source.package_merge_requests.filter(
			inSet('package_id'),
		),
		entity_sources: sourceRows,
		published_bundle_artifacts:
			source.published_bundle_artifacts.filter(bySource),
		entity_source_artifacts_push_subscriptions:
			source.entity_source_artifacts_push_subscriptions.filter(bySource),
		community_listings: source.community_listings.filter(inSet('package_id')),
		community_forks: source.community_forks.filter(inSet('forked_package_id')),
		user_storage_buckets: source.user_storage_buckets.filter((row) => {
			if (text(row, 'kind') === 'job') return true
			const packageId = packageIdFromStorageId(text(row, 'storage_id'))
			return packageId !== null && packageIds.has(packageId)
		}),
		webhook_endpoints: source.webhook_endpoints.filter(inSet('package_id')),
		webhook_apply_destination_grants:
			source.webhook_apply_destination_grants.filter(inSet('package_id')),
		webhook_apply_destination_pending:
			source.webhook_apply_destination_pending.filter(inSet('package_id')),
		package_kody_id_redirects: source.package_kody_id_redirects.filter(
			inSet('package_id'),
		),
		package_slug_redirects: source.package_slug_redirects.filter(
			inSet('package_id'),
		),
		saved_package_search_index_debt:
			source.saved_package_search_index_debt.filter(inSet('package_id')),
		enablements: source.enablements.filter(inSet('package_id')),
		grants: source.grants.filter((row) => {
			if (inSet('profile_package_app_id')(row)) return true
			const type = text(row, 'resource_type')
			const id = text(row, 'resource_id')
			if (packageGrantResourceTypes.has(type)) return packageIds.has(id)
			if (type === 'job') return jobIds.has(id)
			if (type === 'credential')
				return credentialIds.has(id) && text(row, 'subject_type') === 'profile'
			return false
		}),
	}
	for (const table of packageTransferKeptTables) narrowed[table] = []
	if (credentialIds.size > 0) {
		Object.assign(
			narrowed,
			narrowCredentialTransferRows(snapshot, credentialIds),
		)
	}
	return {
		...snapshot,
		source: narrowed,
		sourceJobs,
		personalGrantCredentialIds: new Set(),
	}
}
