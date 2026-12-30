/**
 * Every owner-keyed APP_DB table, classified for an operator org resource
 * transfer. `move` tables are re-pointed (or re-sealed, or rebuilt) by the
 * transfer; `keep` tables stay with the source owner, with the reason.
 * `org-transfer-tables.node.test.ts` fails when an account data target is
 * missing here, so a new owner-keyed table needs a deliberate decision.
 */

export type OrgTransferTableDisposition =
	| { disposition: 'move'; how: string }
	| { disposition: 'keep'; reason: string }

const move = (how: string) => ({ disposition: 'move', how }) as const
const keep = (reason: string) => ({ disposition: 'keep', reason }) as const

const personOwned =
	'Keyed by a person (login, credential, or person preference), not by the resource owner org.'
const usageHistory =
	'Usage, billing, and credit history stays with the org that incurred it.'
const orgMembershipShape =
	'Org structure and access configuration belong to the org itself.'
const emailStays =
	'Email inboxes, addresses, and sender identities stay; the target org gets its own inbox the normal way.'
const memoriesStay =
	'Memories are personal: they stay with their owning user and are never moved to another org.'
const incidentEmailStays =
	'Site-wide incident audiences and delivery state are keyed by person and incident, not by resource owner org.'

export const orgTransferTables: Record<string, OrgTransferTableDisposition> = {
	browser_push_subscriptions: keep(personOwned),
	app_push_devices: keep(personOwned),
	person_org_order: keep(personOwned),
	notification_preferences: keep(personOwned),
	saved_packages: move(
		'user_id re-pointed; name rewritten to @<target slug>/<kody_id>.',
	),
	package_previews: keep(
		'Previews and their isolated storage stay with the source org for cleanup. Moving the source package revokes its previews.',
	),
	package_app_served_commits: keep(
		'Serving history is scoped to the package owner. The package ownership update clears it, so the destination starts with a fresh history.',
	),
	package_app_credential_needs: keep(
		'The package or source ownership update invalidates the old closure. Staged release cutovers publish the new owner closure atomically in the cutover batch; unstaged transfers use the legacy artifact until a writer records a revision.',
	),
	package_app_credential_needs_write_leases: keep(
		'An active lease belongs to its writer and expires automatically. A transfer must not move or release it.',
	),
	package_app_authority: move(
		'Owner re-pointed with the app and its publisher profile; recorded org-wide grants re-keyed to the target.',
	),
	package_app_authority_rejections: keep(
		'Call denials are observations scoped to the owner at the time of the call.',
	),
	package_app_publish_requests: keep(
		'Publish requests and their authorization belong to the issuing owner.',
	),
	package_git_write_minters: keep(
		'Git write minting authority belongs to the issuing owner.',
	),
	community_fork_claims: keep(
		'Fork claims are issuance history scoped to the claiming owner.',
	),
	credential_allowed_packages_would_block: keep(
		'Credential enforcement observations belong to the original owner.',
	),
	credential_attribution_log: keep(
		'Credential attribution history belongs to the owner at the time of use.',
	),
	credential_attribution_callers: keep(
		'Reported caller breakdown stays with its credential attribution history.',
	),
	feature_flag_org_overrides: keep(orgMembershipShape),
	file_storage_quota_overrides: keep(usageHistory),
	chat_grants: keep(
		'Room access stays with the hosting organization. Profiles moving without their rooms lose the corresponding grant.',
	),
	chat_sections: keep(
		'Shared chat sections and their access rules stay with the hosting organization.',
	),
	chat_rooms: keep(
		'Room directories, histories, and media stay with the org that hosts the conversations.',
	),
	org_audit_outbox: keep('Audit events belong to the org where they occurred.'),
	package_capability_approvals: keep(
		'Internet-visible capability approvals are owner attestations. Rows for moved packages are deleted so the destination owner must re-approve; is_internet_visible is cleared on transfer.',
	),
	package_security_audits: keep(
		'Informational package security audits. Rows for moved packages are deleted so the destination owner can re-audit.',
	),
	package_app_cookie_warnings: keep(
		'Cookie warnings are informational source-owner observations. Rows for moved packages are deleted so the destination owner can collect new findings.',
	),
	package_app_custom_hostnames: keep(
		'App-level rows bind by package_id (unchanged on transfer), so the hostname follows the moved package. Org-level rows bind by org_id and stay with the source org. created_by_user_id is attribution only.',
	),
	package_app_run_consents: keep(
		'Approval belongs to the consenting person and the stable package id.',
	),
	package_named_app_run_consents: keep(
		'Approval belongs to the consenting person, the stable package id and the app id.',
	),
	package_app_last_opened: keep(
		'Last-opened times belong to the person in the source org. Reads require the package to still belong to that org, so rows for moved packages never match.',
	),
	package_app_grant_credential_mappings: keep(
		'Visitor credential mappings follow the person and their app grant, not the package owner.',
	),
	package_approval_requests: keep(
		'Approval requests are addressed to the source owner. Rows for moved packages are deleted; the destination owner gets a new request on the next publish.',
	),
	package_merge_requests: keep(
		'Merge requests are addressed to the source owner. Rows for moved packages are deleted so the destination owner can review and open new requests.',
	),
	admin_account_deletion_approvals: keep(
		'Admin hard-delete approvals name a person and the requesting admin. They are not organization resources, so an org transfer leaves them in place.',
	),
	user_repos: move('user_id re-pointed.'),
	entity_sources: move(
		'user_id re-pointed for sources of moved packages and repos.',
	),
	published_bundle_artifacts: move(
		'user_id re-pointed for artifacts of moved sources (KV keys are per source).',
	),
	entity_source_artifacts_push_subscriptions: move(
		'user_id re-pointed for moved sources.',
	),
	community_listings: move(
		'owner_user_id re-pointed for listings of moved packages; name rewritten.',
	),
	community_forks: move(
		'forker_user_id re-pointed for forks that produced a moved package.',
	),
	follow_recent_updates: keep(
		'Recent updates belong to the follower org and its follow rows, which stay with that org.',
	),
	follows: keep(
		'Follow rows stay with the follower org (follower_org_id is not re-pointed). The transfer batch rewrites denormalized target_owner_id and target_name so followers keep watching the same target ids under the destination owner.',
	),
	mcp_server_settings: move(
		'user_id re-pointed; the McpClientHub connection (tokens included) moves hub to hub.',
	),
	mcp_user_server_instructions: move('user_id re-pointed.'),
	user_oauth_apps: move(
		'user_id re-pointed; client secret re-sealed; logo copied under the target.',
	),
	user_integrations: move(
		'user_id re-pointed; access and refresh tokens re-sealed.',
	),
	secret_buckets: move(
		'User and package buckets re-pointed, or merged into the target bucket of the same scope and binding. Session buckets stay.',
	),
	secret_entries: move(
		'Values re-sealed under the target key context; bucket_id follows a merge.',
	),
	login_credential_sessions: keep(
		"Encrypted login sessions are a cache bound to the source owner and the credential revision. The transfer batch deletes the moved credentials' source-owned sessions, and the next use mints a session under the target owner.",
	),
	secret_provider_bindings: move(
		'user_id re-pointed for bindings of moved packages.',
	),
	secret_provider_grants: move('user_id re-pointed with their binding.'),
	user_storage_buckets: move(
		'Package and job buckets of moved packages re-pointed; StorageRunner data copied and verified.',
	),
	webhook_endpoints: move(
		'user_id re-pointed; URL and HMAC secrets re-sealed (URL hash unchanged).',
	),
	webhook_apply_destination_grants: move(
		'user_id re-pointed with their endpoint.',
	),
	webhook_apply_destination_pending: move(
		'user_id re-pointed with their endpoint.',
	),
	package_kody_id_redirects: move('user_id re-pointed for moved packages.'),
	package_slug_redirects: move('user_id re-pointed for moved packages.'),
	package_owner_redirects: keep(
		'Cross-org forwards are keyed by the org that gave up the name; the whole-org transfer leaves them (forwards of an org that moved its packages out still point at the package ids).',
	),
	package_transfers: keep(
		'Selected-package transfer audit records name both orgs and the acting admin; they stay as history.',
	),
	package_transfer_staged_releases: keep(
		'Transfer Git ref lifecycle records are keyed by repository and ref, not by owner.',
	),
	saved_package_search_index_debt: move(
		'Rows for moved packages deleted; the reindex under the target writes fresh debt.',
	),
	vector_embed_fingerprints: move(
		'Fingerprints for moved package and job vectors deleted; the reindex under the target writes new ones. Memory fingerprints stay with their owner.',
	),
	enablements: move('org_id re-pointed for triggers of moved packages.'),

	grants: move(
		'Eligible creator grants and grants between moved app profiles and moved resources re-pointed. Other grants either stay, are dropped, or refuse transfer.',
	),
	grant_permissions: keep(
		'Permission rows stay keyed by the same grant id when a grant moves, stays or is tombstoned.',
	),
	access_cache: keep('Compiled access; both orgs bump access_epoch.'),
	account_write_lease_repairs: keep(personOwned),
	agent_package_conversation_uses: keep(
		'Usage history keyed by the acting person, not the package owner org.',
	),
	api_tokens: keep(personOwned),
	approval_bundle_decisions: keep(
		'Decisions belong to bundles, which stay with the source org.',
	),
	approval_bundles: keep(
		'Bundles name source-org approvals; an agent bundles again in the target org.',
	),
	billing_promo_claims: keep(usageHistory),
	org_subscription_switches: keep(
		'The original organization owns its wallet conversion.',
	),
	org_plan_transfers: keep(
		'Billing record between two orgs; it names org ids, not an owner.',
	),
	cli_credential_bootstrap_codes: keep(personOwned),
	community_activity_events: keep('Historical activity log.'),
	community_bans: keep(personOwned),
	community_ratings: keep(personOwned),
	community_reports: keep('Moderation history.'),
	credential_inventory_items: keep(
		'Credential inventory results stay with the run that recorded them.',
	),
	credential_inventory_runs: keep(
		'Credential inventory results stay with the run that recorded them.',
	),
	credentials: keep(
		'Never written directly: each identity row follows its secret, integration, MCP server, or vault row through database triggers when the transfer re-points that row.',
	),
	credential_provider_defaults: keep(
		'Each member chooses defaults independently in the target org.',
	),
	package_credential_picks: keep(
		'Changing package ownership clears remembered credentials through the package owner trigger.',
	),
	credential_mappings: keep(
		'Mappings name source-org credentials and people; rows for moved packages stay behind unmatched and the target org maps its own.',
	),
	credential_mapping_removals: keep(
		'Mapping removals are decisions of the original org.',
	),
	credential_mapping_decisions: keep(
		'Mapping decision history belongs to the original org.',
	),
	credential_mapping_history_coverage: keep(
		'Backfill progress covers only the original org audit history.',
	),
	credential_mapping_repair_generations: keep(
		'Repair guards cover only the original org mapping events.',
	),
	credential_policy_history: keep(
		'Policy audit history belongs to the org in which it was recorded.',
	),
	legacy_credential_migration_approvals: keep(
		'Migration approvals are scoped to the org that reviewed the revision and do not transfer.',
	),
	legacy_credential_migration_outcomes: keep(
		'Publish diagnostics belong to the org that served the revision.',
	),
	credential_mapping_proposals: keep(
		'Approved picks name source-org credentials; an agent proposes again in the target org.',
	),
	credential_org_grants: keep(personOwned),
	credential_local_read_settings: keep(
		'Local reads stay with the credential in its owning org; a moved credential starts with local reads off.',
	),
	credential_local_read_events: keep(
		'Local reads history stays with the credential in its owning org.',
	),
	credential_raw_signing_settings: keep(
		'Raw signing stays with the credential in its owning org; a moved credential starts with raw signing off.',
	),
	credential_raw_signing_events: keep(
		'Raw signing history stays with the credential in its owning org.',
	),
	execution_contexts: keep(
		'Execution contexts are machines their operator controls; they stay in the owning org and are not moved by a resource transfer.',
	),
	machine_capabilities: keep(
		'Machine capabilities belong to an execution context, which stays in the owning org.',
	),
	automation_execution_settings: keep(
		'Org overrides of where an automation runs; the manifest declaration travels with the package and the target org sets its own override.',
	),
	execution_context_opt_ins: keep(personOwned),
	execution_context_notices: keep(
		'Notices are about a person and a context that stays in the owning org; nothing to move.',
	),
	build_provider_bindings: keep(
		'Build approvals stay with the org that granted them. The receiving org must approve its own builder.',
	),
	publish_build_chunks: keep(
		'Publish build chunk rows count one upload job toward its limits and go away with the build.',
	),
	publish_builds: keep(
		'Publish builds are short-lived upload jobs for one commit; they expire on their own and are not resources a transfer moves.',
	),
	profiles: move(
		'Only hidden profiles tied to moved package apps are re-pointed. Personal profiles stay in their original org.',
	),
	oidc_issuers: keep(orgMembershipShape),
	profile_oidc_trust_rules: keep(
		'CI OIDC trust rules are org access configuration and stay; the target org adds its own rules for a moved profile.',
	),
	oidc_exchange_jtis: keep(
		'Single-use replay markers for past exchanges; they expire on their own.',
	),
	execution_context_org_attachments: keep(
		'Attachments link a context to an org by its operator; they are not resources of the transferred packages.',
	),
	execution_context_chains: keep(personOwned),
	execution_context_chain_entries: keep(personOwned),
	execution_context_registration_challenges: keep(
		'Short-lived registration challenges for a person; nothing to move.',
	),
	credit_debit_progress: keep(usageHistory),
	tracked_usage_checkpoints: keep(usageHistory),
	credit_ledger_entries: keep(usageHistory),
	usage_credit_payments: keep(usageHistory),
	credit_wallets: keep(usageHistory),
	durable_object_duration_daily: keep(usageHistory),
	email_inbound_due_owners: keep(emailStays),
	email_inbox_addresses: keep(emailStays),
	email_inboxes: keep(emailStays),
	email_notification_destinations: keep(emailStays),
	email_outbound_failure_tracking: keep(emailStays),
	email_deliverability_effects: keep(emailStays),
	email_mailbox_delivery_cursors: keep(emailStays),
	email_outbound_provider_index: keep(emailStays),
	email_outbound_provider_index_repair_owners: keep(emailStays),
	email_sender_identities: keep(emailStays),
	email_sender_rules: keep(emailStays),
	email_verifications: keep(personOwned),
	feature_flag_exposure_rollups: keep(usageHistory),
	client_installs: keep(usageHistory),
	feature_flag_user_overrides: keep(personOwned),
	handles: keep(orgMembershipShape),
	incident_email_audience_recipients: keep(incidentEmailStays),
	incident_email_audiences: keep(incidentEmailStays),
	incident_email_deliveries: keep(incidentEmailStays),
	invites: keep(orgMembershipShape),
	mcp_agent_sessions: keep('Live MCP sessions belong to the connecting owner.'),
	mcp_memories: keep(memoriesStay),
	mcp_memory_conversation_suppressions: keep(memoriesStay),
	mcp_event_subscriptions: keep(
		'Client callback subscriptions belong to the OAuth client connection.',
	),
	mcp_tasks: keep(
		'Task results are scoped to the issuing OAuth grant and org.',
	),
	mcp_tasks_revoked_grants: keep(personOwned),
	oauth_connections: keep(personOwned),
	revoked_auth_sessions: keep(
		'Signed-out website session ids belong to the person, not to an organization.',
	),
	oauth_device_authorizations: keep(personOwned),
	account_device_session_links: keep(personOwned),
	oauth_org_access_lifecycle: keep(personOwned),
	agent_registrations: keep(personOwned),
	org_invite_link_pending: keep(orgMembershipShape),
	org_invite_link_redemptions: keep(orgMembershipShape),
	org_invite_links: keep(orgMembershipShape),
	org_limit_overrides: keep(orgMembershipShape),
	org_memberships: keep(orgMembershipShape),
	org_user_budgets: keep(orgMembershipShape),
	orgs: keep(orgMembershipShape),
	package_codemod_run_items: keep(
		'Codemod run history (and revert snapshots) stays with the run.',
	),
	package_codemod_runs: keep(
		'Codemod run history (and revert snapshots) stays with the run.',
	),
	passkeys: keep(personOwned),
	password_resets: keep(personOwned),
	pending_email_changes: keep(personOwned),
	pending_email_claim_releases: keep(personOwned),
	pending_email_destination_verifications: keep(personOwned),
	platform_feedback: keep(personOwned),
	referrals: keep(
		'Referral attribution stays with the referee person and the referrer org that earns the credit.',
	),
	repo_session_due_owners: keep(
		'Repo session scheduling; sessions on moved sources are discarded after commit.',
	),
	team_members: keep(orgMembershipShape),
	teams: keep(orgMembershipShape),
	transactional_email_delivery_index: keep(emailStays),
	usage_attribution_daily: keep(usageHistory),
	package_app_visitor_attribution_daily: keep(usageHistory),
	usage_connection_daily: keep(usageHistory),
	session_analytics_links: keep(
		"Session analytics counts describe sessions run in the organization that held the resource at the time, under that organization's own opt-in. They stay there and are never copied to the destination.",
	),
	session_analytics_open_sessions: keep(
		"Session analytics counts describe sessions run in the organization that held the resource at the time, under that organization's own opt-in. They stay there and are never copied to the destination.",
	),
	session_analytics_counts: keep(
		"Session analytics counts describe sessions run in the organization that held the resource at the time, under that organization's own opt-in. They stay there and are never copied to the destination.",
	),
	session_analytics_package_counts: keep(
		"Session analytics counts describe sessions run in the organization that held the resource at the time, under that organization's own opt-in. They stay there and are never copied to the destination.",
	),
	jwt_sign_any_host_callers: keep(
		'Any-host secretJwtSign deprecation state is keyed to the caller org; a moved package starts over as a new caller and must pass send_to_host.',
	),
	jwt_sign_any_host_destinations: keep(
		'Fill-host counts for any-host secretJwtSign JWTs stay with the org that sent them.',
	),
	recap_monthly_rollups: keep(usageHistory),
	usage_rollups: keep(usageHistory),
	monthly_safety_cap_crossings: keep(usageHistory),
	monthly_safety_cap_snapshots: keep(usageHistory),
	user_email_claims: keep(personOwned),
	user_mcp_oauth_clients: keep(personOwned),
	user_roles: keep(personOwned),
	user_usage_campaign_sends: keep(personOwned),
	user_usage_campaigns: keep(personOwned),
	verifications: keep(personOwned),
}
