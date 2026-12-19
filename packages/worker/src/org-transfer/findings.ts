export const orgTransferFindingCodes = [
	// Clashes: the target already holds something the move would create.
	'target_row_exists',
	'target_bucket_deleted_not_purged',
	'target_entry_exists',
	'target_mcp_instructions_exist',
	'target_hub_has_mcp_server',
	'target_storage_not_empty',
	// Blockers: the source is not in a movable state.
	'source_hub_missing_mcp_server',
	'integration_oauth_app_not_live',
	'enabler_not_target_member',
	'grant_names_source_subjects',
	'personal_credential_granted_to_org',
	'package_app_host_label_too_long',
	// Selected-package transfer (adminPackageTransfer) blockers.
	'package_not_in_source',
	'enablements_left_live_in_source',
	'webhook_enablement_left_in_source',
	'old_org_importer',
	'pinned_dependency_stays_in_source',
	'transfer_dependency_cycle',
	'dependency_rewrite_invalid',
	'dependency_rewrite_target_unavailable',
	'old_org_source_reference',
	'event_edge_broken',
	'webhook_signing_secret_missing',
	// Credential transfer (adminCredentialTransfer) blockers.
	'credential_not_in_source',
	'credential_not_movable',
	'connection_refresh_in_progress',
	'credential_used_in_source',
	'credential_mapping_exists',
	'credential_mapping_partial',
	// Refusals raised by apply itself.
	'orphans_present',
	'plan_drifted',
	'job_running',
	'actor_not_authorized',
	// Warnings: the move proceeds but needs attention.
	'package_source_missing',
	'job_source_missing',
	'creator_grant_dropped',
	'profile_grant_dropped',
	// Selected-package transfer warnings.
	'credential_reconnect_needed',
	'package_secret_not_moved',
	'redirect_ended',
	'package_app_host_changed',
	'internet_visibility_cleared',
	'package_manifest_scope_stale',
	'credential_stays_behind',
	'credential_use_unknown',
	'credential_use_unscanned',
	'credential_maybe_used_in_source',
	'credential_setting_reset',
	'credential_paused_enablement',
	// Post-commit warnings.
	'post_commit_step_failed',
] as const

export function runningTransferJobFinding(jobId: string): OrgTransferFinding {
	return {
		code: 'job_running',
		message: `Job ${jobId} is running; retry.`,
		table: 'jobs',
		subject: jobId,
	}
}

export const orgTransferCleanupWarning: OrgTransferFinding = {
	code: 'post_commit_step_failed',
	message:
		'Transfer committed. Staged resource cleanup will retry in the background.',
}

type OrgTransferFindingCode = (typeof orgTransferFindingCodes)[number]

/**
 * One machine-readable issue. `table` and `subject` name what it is about
 * (a table and a row label, or the post-commit step); never row values.
 */
export type OrgTransferFinding = {
	code: OrgTransferFindingCode
	message: string
	table?: string
	subject?: string
	details?: {
		profile_name: string | null
		acting_person: string | null
		app_profile: boolean
		permissions: Array<string>
		expires_at: string | null
		profile_expires_at: string | null
		resource_name: string
	}
}
