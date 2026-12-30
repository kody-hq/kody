import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { orgTransferTables } from '#worker/org-transfer/tables.ts'
import { softDeleteAppTables } from '#worker/soft-delete/tables.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import {
	accountOperatorOwnedD1Surfaces,
	accountUserDataTargets,
	resolveUserScopedTargetTable,
} from './data-targets.ts'

const appTablesWithSeparateLifecycles = [
	// Parent resources or resource-specific workflows manage these rows.
	'app_starters',
	'credential_fill_placement_observations',
	'credential_fill_placement_opt_ins',
	'credential_temporary_grants',
	'file_public_root_aliases',
	'file_transfer_attempts',
	// Only the bounded global scan position is stored between maintenance ticks.
	'follow_maintenance_progress',
	'follow_push_pending',
	// Pending push recipients cascade with either their follow or their window.
	'follow_push_recipients',
	// Release history cascades on package deletion and clears on transfer.
	'package_app_asset_releases',
	'package_app_capability_allowances',
	// Hard deletion of the package or unpublished fork source clears prompts.
	'package_app_guide',
	'package_preview_revisions',
	'package_preview_runs',
	'package_preview_shares',
	'package_preview_storage',

	// Auth, guest, and opt-in email flows own these independently of account data targets.
	'auth_ceremony_nonces',
	'desktop_login_grants',
	'desktop_package_app_grants',
	'guest_accounts',
	'guest_claim_codes',
	'marketing_consent_outbox',
	'newsletter_signups',
	// Public partner applications belong to applicants, including people without accounts.
	'partner_applications',
	'oauth_authorization_code_claims',
	'package_app_oauth_codes',
	'package_app_oauth_grants',
	'package_app_open_link_redemptions',
	'package_app_visits',
	// Device group IDs and sign-out reservations contain no account IDs.
	// Device request cleanup removes retired groups and expired links.
	'account_device_sign_out_links',
	'revoked_account_device_browsers',

	// Platform configuration, internal processing, or operational retention.
	'credit_debit_cursor',
	'd1_storage_reconcile_cursor',
	'dead_letter_messages',
	'dr_paced_restore_drill_keys',
	'dr_paced_restore_drill_runs',
	'dr_paced_restore_drill_sources',
	'durable_object_duration_coverage_daily',
	'email_delivery_alert_events',
	'email_mx_lookup_cache',
	'email_recipient_cooldowns',
	'email_recipient_suppressions',
	'email_rejecting_providers',
	'email_user_graph_authority',
	'feature_flag_repo_overrides',
	'feature_flags',
	'file_storage_default_quota',
	// Transfer staging, cleanup, and publication own these rows.
	'org_transfer_artifact_batches',
	'org_transfer_artifact_plans',
	'org_transfer_artifact_publications',
	'org_transfer_logo_copies',
	'org_transfer_published_bundle_keys',
	'org_transfer_staged_resources',
	'org_transfer_staging',
	// Admission purges or prunes snapshot keys, and the revision is a global counter.
	'package_app_admission_cache_keys',
	'package_app_admission_cache_revision',
	'package_app_credential_needs_rollout',
	'package_app_custom_hostname_reconcile_cursor',
	'permissions',
	'role_permissions',
	'roles',
	'second_agent_gift_cursor',
	'session_analytics_categories',
	'session_analytics_fix_marks',
	'session_analytics_label_stats',
	'storage_runner_admission',
	'storage_runner_admission_objects',
	'stripe_webhook_events',
	'system_email_daily_counters',
	'system_email_graph_authority',
	'system_email_send_keys',
	'system_email_sends',
	// Global launch timestamp, independent of accounts and transfers.
	'tracked_usage_start',
]

test('every migrated APP_DB table has an explicit data lifecycle classification', () => {
	using db = new DatabaseSync(':memory:')
	applyAllMigrations(db, new URL('../../migrations/', import.meta.url))
	const tables = new Set(
		db
			.prepare(
				"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name",
			)
			.all()
			.map(({ name }) => String(name)),
	)
	const registered = new Set([
		...accountUserDataTargets.map(resolveUserScopedTargetTable),
		...accountOperatorOwnedD1Surfaces.map(({ table }) => table),
		...Object.keys(orgTransferTables),
		...softDeleteAppTables,
	])
	const classified = new Set([
		...registered,
		...appTablesWithSeparateLifecycles,
	])
	expect(
		{
			unclassifiedTables: [...tables].filter((table) => !classified.has(table)),
			classifiedTablesMissingFromSchema: [...classified]
				.filter((table) => !tables.has(table))
				.sort(),
			separateLifecycleTablesAlsoInARegistry: appTablesWithSeparateLifecycles
				.filter((table) => registered.has(table))
				.sort(),
		},
		'Classify each APP_DB table in account/data-targets.ts, org-transfer/tables.ts, soft-delete/tables.ts, or document its separate lifecycle here',
	).toEqual({
		unclassifiedTables: [],
		classifiedTablesMissingFromSchema: [],
		separateLifecycleTablesAlsoInARegistry: [],
	})
})
