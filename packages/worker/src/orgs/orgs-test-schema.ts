import { isDuplicateColumnError } from '#worker/soft-delete/test-schema.ts'
/**
 * Minimal Teams expand tables for worker tests that start from an empty D1.
 */
export async function ensureOrgsTestSchema(db: D1Database) {
	await db
		.prepare(`CREATE TABLE IF NOT EXISTS org_subscription_switches (
		org_id TEXT NOT NULL,
		quote_id TEXT PRIMARY KEY NOT NULL,
		requested_by_user_id TEXT NOT NULL,
		customer_id TEXT NOT NULL,
		subscription_id TEXT NOT NULL,
		invoice_id TEXT NOT NULL,
		source_digest TEXT NOT NULL,
		credit_cents INTEGER NOT NULL CHECK (credit_cents >= 0),
		quoted_at TEXT NOT NULL,
		expires_at TEXT NOT NULL,
		cancellation_id TEXT UNIQUE,
		confirmed_at TEXT,
		completed_at TEXT
	)`)
		.run()
	await db
		.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS org_subscription_switch_preview
		ON org_subscription_switches (org_id) WHERE confirmed_at IS NULL`)
		.run()
	await db
		.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS org_subscription_switch_completed
		ON org_subscription_switches (subscription_id) WHERE completed_at IS NOT NULL`)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS orgs (
				id TEXT PRIMARY KEY NOT NULL,
				slug TEXT NOT NULL UNIQUE,
				display_name TEXT,
				bio TEXT,
				avatar_key TEXT,
				profile_visibility TEXT NOT NULL DEFAULT 'public',
				plan TEXT NOT NULL DEFAULT 'free',
				entitlement_ladder TEXT NOT NULL DEFAULT 'public',
				stripe_customer_id TEXT,
				stripe_checkout_session_id TEXT,
				stripe_plan TEXT,
				stripe_price_id TEXT,
				stripe_plan_refreshed_at TEXT,
				stripe_credits_eligible INTEGER NOT NULL DEFAULT 0,
				admin_credits_eligible INTEGER NOT NULL DEFAULT 0,
				comped_seats INTEGER,
				second_agent_standard_gift_granted_at TEXT,
				second_agent_standard_gift_expires_at TEXT,
				second_agent_gift_invoice_credit_requested_at TEXT,
				second_agent_gift_invoice_credit_id TEXT,
				referral_standard_credit_expires_at TEXT,
				referral_first_paid_at TEXT,
				signup_welcome_credits_pending INTEGER NOT NULL DEFAULT 0,
				email_outbound_paused_at TEXT,
				email_outbound_delivery_paused_at TEXT,
				email_outbound_consecutive_failures INTEGER NOT NULL DEFAULT 0,
				email_outbound_failure_watermark_at TEXT,
				default_user_budget_micro_usd INTEGER,
				automation_budget_micro_usd INTEGER,
				suspended_at TEXT,
				deleted_at TEXT,
				deleting_at TEXT,
				access_epoch INTEGER NOT NULL DEFAULT 0,
				members_can_create_packages INTEGER NOT NULL DEFAULT 0,
				members_can_create_credentials INTEGER NOT NULL DEFAULT 1,
				usage_warnings_enabled INTEGER NOT NULL DEFAULT 1,
				session_analytics TEXT NOT NULL DEFAULT 'unset',
				created_by_user_id TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)`,
		)
		.run()
	try {
		await db
			.prepare(
				`ALTER TABLE orgs ADD COLUMN access_epoch INTEGER NOT NULL DEFAULT 0`,
			)
			.run()
	} catch (error) {
		// Column already present on fuller schemas / re-runs.
		if (!isDuplicateColumnError(error)) throw error
	}
	for (const column of [
		'members_can_create_packages INTEGER NOT NULL DEFAULT 0',
		'require_dedicated_connection INTEGER NOT NULL DEFAULT 0',
		'members_can_create_credentials INTEGER NOT NULL DEFAULT 1',
		'usage_warnings_enabled INTEGER NOT NULL DEFAULT 1',
		"session_analytics TEXT NOT NULL DEFAULT 'unset'",
		'second_agent_gift_invoice_credit_requested_at TEXT',
		'second_agent_gift_invoice_credit_id TEXT',
		'stripe_checkout_session_id TEXT',
	]) {
		try {
			await db.prepare(`ALTER TABLE orgs ADD COLUMN ${column}`).run()
		} catch (error) {
			// Column already present on fuller schemas / re-runs.
			if (!isDuplicateColumnError(error)) throw error
		}
	}
	await db
		.prepare(`CREATE TABLE IF NOT EXISTS oauth_org_access_lifecycle (
		version INTEGER PRIMARY KEY AUTOINCREMENT,
		person_id TEXT NOT NULL,
		org_id TEXT NOT NULL,
		at TEXT NOT NULL,
		replacement_org_id TEXT,
		UNIQUE (person_id, org_id, at)
	)`)
		.run()
	try {
		await db
			.prepare(
				`ALTER TABLE orgs ADD COLUMN email_outbound_delivery_paused_at TEXT`,
			)
			.run()
	} catch (error) {
		// Column already present on fuller schemas / re-runs.
		if (!isDuplicateColumnError(error)) throw error
	}
	try {
		await db
			.prepare(
				`ALTER TABLE orgs ADD COLUMN email_outbound_consecutive_failures INTEGER NOT NULL DEFAULT 0`,
			)
			.run()
	} catch (error) {
		// Column already present on fuller schemas / re-runs.
		if (!isDuplicateColumnError(error)) throw error
	}
	try {
		await db
			.prepare(
				`ALTER TABLE orgs ADD COLUMN email_outbound_failure_watermark_at TEXT`,
			)
			.run()
	} catch (error) {
		// Column already present on fuller schemas / re-runs.
		if (!isDuplicateColumnError(error)) throw error
	}
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS org_memberships (
				org_id TEXT NOT NULL,
				user_id TEXT NOT NULL,
				role TEXT NOT NULL,
				invited_by_user_id TEXT,
				created_at TEXT NOT NULL,
				deleted_at TEXT,
				PRIMARY KEY (org_id, user_id)
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS person_org_order (
				person_id TEXT PRIMARY KEY NOT NULL,
				org_ids_json TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS handles (
				handle TEXT PRIMARY KEY NOT NULL,
				user_id TEXT,
				org_id TEXT,
				created_at TEXT NOT NULL
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS teams (
				id TEXT PRIMARY KEY NOT NULL,
				org_id TEXT NOT NULL,
				slug TEXT NOT NULL,
				name TEXT NOT NULL,
				description TEXT,
				parent_team_id TEXT,
				created_by_user_id TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				deleted_at TEXT
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE UNIQUE INDEX IF NOT EXISTS teams_live_org_slug ON teams (org_id, slug)
			 WHERE deleted_at IS NULL`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS team_members (
				team_id TEXT NOT NULL,
				user_id TEXT NOT NULL,
				added_by_user_id TEXT,
				created_at TEXT NOT NULL,
				deleted_at TEXT,
				PRIMARY KEY (team_id, user_id)
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS chat_sections (
				org_id TEXT NOT NULL,
				id TEXT NOT NULL,
				name TEXT NOT NULL,
				position INTEGER NOT NULL,
				revision INTEGER NOT NULL DEFAULT 1,
				defaults_json TEXT NOT NULL DEFAULT '[]',
				invite_preset TEXT NOT NULL DEFAULT 'contribute',
				PRIMARY KEY (org_id, id),
				UNIQUE (org_id, name COLLATE NOCASE)
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS chat_rooms (
				org_id TEXT NOT NULL,
				id TEXT NOT NULL,
				name TEXT NOT NULL,
				kind TEXT NOT NULL,
				section_id TEXT,
				inherit_permissions INTEGER NOT NULL DEFAULT 0,
				topic TEXT NOT NULL DEFAULT '',
				settings_revision INTEGER NOT NULL DEFAULT 0,
				created_by TEXT NOT NULL,
				direct_user_id TEXT,
				created_at TEXT NOT NULL,
				deleted_at TEXT,
				PRIMARY KEY (org_id, id)
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS grants (
				id TEXT PRIMARY KEY NOT NULL,
				org_id TEXT NOT NULL,
				resource_type TEXT NOT NULL,
				resource_id TEXT NOT NULL,
				subject_type TEXT NOT NULL,
				subject_id TEXT NOT NULL,
				preset TEXT,
				created_by_user_id TEXT NOT NULL,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				deleted_at TEXT,
				origin TEXT NOT NULL DEFAULT 'manual',
				expires_at TEXT,
				allow_unmappable_credential_changes INTEGER NOT NULL DEFAULT 0,
				backfill_source TEXT
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS chat_grants AS SELECT * FROM grants WHERE 0`,
		)
		.run()
	await db
		.prepare(`CREATE VIEW IF NOT EXISTS all_grants AS
		SELECT rowid AS rowid, * FROM grants WHERE resource_type <> 'chat'
		UNION ALL SELECT rowid AS rowid, * FROM chat_grants`)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS profiles (
				id TEXT PRIMARY KEY NOT NULL,
				org_id TEXT NOT NULL,
				owner_kind TEXT NOT NULL DEFAULT 'person' CHECK (owner_kind IN ('person')),
				acting_user_id TEXT,
				parent_profile_id TEXT REFERENCES profiles (id),
				name TEXT NOT NULL,
				depth INTEGER NOT NULL CHECK (depth BETWEEN 1 AND 5),
				expires_at TEXT,
				revoked_at TEXT,
				revoked_by_user_id TEXT,
				created_by_user_id TEXT NOT NULL,
				created_by_profile_id TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				assigned_team_id TEXT,
				package_app_id TEXT,
				site_role TEXT,
				CHECK (owner_kind <> 'person' OR acting_user_id IS NOT NULL),
				CHECK ((parent_profile_id IS NULL) = (depth = 1))
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS grant_permissions (
				grant_id TEXT NOT NULL,
				permission TEXT NOT NULL,
				PRIMARY KEY (grant_id, permission)
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS invites (
				id TEXT PRIMARY KEY NOT NULL,
				org_id TEXT NOT NULL,
				kind TEXT NOT NULL,
				role TEXT,
				team_ids_json TEXT,
				staged_grants_json TEXT,
				role_authorized_by_user_id TEXT,
				resource_type TEXT,
				resource_id TEXT,
				permissions_json TEXT,
				preset TEXT,
				invitee_email TEXT,
				invitee_username TEXT,
				token_hash TEXT NOT NULL UNIQUE,
				status TEXT NOT NULL,
				invited_by_user_id TEXT NOT NULL,
				accepted_by_user_id TEXT,
				expires_at TEXT NOT NULL,
				created_at TEXT NOT NULL,
				accepted_at TEXT
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS enablements (
				id TEXT PRIMARY KEY NOT NULL,
				revision INTEGER NOT NULL DEFAULT 0,
				org_id TEXT NOT NULL,
				package_id TEXT NOT NULL,
				trigger_kind TEXT NOT NULL,
				trigger_name TEXT NOT NULL,
				instance_id TEXT NOT NULL,
				enabler_user_id TEXT NOT NULL,
				enabler_scopes_json TEXT,
				enabler_profile_id TEXT,
				state TEXT NOT NULL DEFAULT 'on',
				paused_reason TEXT,
				profile_pause_reason TEXT,
				paused_permission TEXT,
				paused_resource_type TEXT,
				paused_resource_id TEXT,
				paused_credential_id TEXT,
				paused_at TEXT,
				credential_mapping_json TEXT,
				origin TEXT NOT NULL,
				sender_kind TEXT,
				sender_value TEXT,
				enabled_at TEXT NOT NULL,
				disabled_at TEXT,
				updated_at TEXT NOT NULL
			)`,
		)
		.run()
	for (const statement of [
		`ALTER TABLE enablements ADD COLUMN sender_kind TEXT`,
		`ALTER TABLE enablements ADD COLUMN sender_value TEXT`,
		`ALTER TABLE enablements ADD COLUMN revision INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE enablements ADD COLUMN profile_pause_reason TEXT`,
	]) {
		try {
			await db.prepare(statement).run()
		} catch (error) {
			// Column already present on fuller schemas / re-runs.
			if (!isDuplicateColumnError(error)) throw error
		}
	}
	await db
		.prepare(
			`CREATE TRIGGER IF NOT EXISTS enablements_advance_revision
			 AFTER UPDATE OF state, paused_reason, profile_pause_reason, paused_permission, paused_resource_type,
			   paused_resource_id, paused_credential_id, paused_at, enabled_at, disabled_at,
			   org_id, package_id, trigger_kind, trigger_name, instance_id, enabler_user_id,
			   enabler_scopes_json, enabler_profile_id, sender_kind, sender_value,
			   credential_mapping_json ON enablements
			 BEGIN
			   UPDATE enablements SET revision = OLD.revision + 1 WHERE id = NEW.id;
			 END`,
		)
		.run()
	for (const statement of [
		'CREATE TABLE IF NOT EXISTS credential_provider_defaults (org_id TEXT, person_id TEXT, provider TEXT, credential_id TEXT, PRIMARY KEY(org_id,person_id,provider))',
		'CREATE TABLE IF NOT EXISTS package_credential_picks (org_id TEXT, person_id TEXT, package_id TEXT, need_key TEXT, provider TEXT, credential_id TEXT, PRIMARY KEY(org_id,person_id,package_id,need_key,provider))',
		'CREATE TABLE IF NOT EXISTS credential_mapping_decisions (org_id TEXT,package_id TEXT,need_key TEXT,kind TEXT,decided_at TEXT,PRIMARY KEY(org_id,package_id,need_key,kind))',
	])
		await db.prepare(statement).run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS credential_mappings (
				id TEXT PRIMARY KEY NOT NULL,
				org_id TEXT NOT NULL,
				package_id TEXT NOT NULL,
				need_key TEXT NOT NULL,
				target TEXT NOT NULL,
				person_user_id TEXT NOT NULL DEFAULT '',
				enablement_id TEXT NOT NULL DEFAULT '',
				credential_ids_json TEXT NOT NULL DEFAULT '[]',
				updated_by_user_id TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS credential_mapping_proposals (
				id TEXT PRIMARY KEY NOT NULL,
				org_id TEXT NOT NULL,
				package_id TEXT NOT NULL,
				person_user_id TEXT NOT NULL,
				agent_credential_kind TEXT NOT NULL,
				agent_credential_id TEXT NOT NULL,
				proposal_json TEXT NOT NULL,
				approved_picks_json TEXT,
				approved_at TEXT,
				created_at TEXT NOT NULL
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS approval_bundles (
				id TEXT PRIMARY KEY NOT NULL,
				org_id TEXT NOT NULL,
				person_user_id TEXT NOT NULL,
				agent_credential_kind TEXT,
				agent_credential_id TEXT,
				note TEXT,
				items_json TEXT NOT NULL,
				created_at TEXT NOT NULL
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS approval_bundle_decisions (
				bundle_id TEXT NOT NULL,
				item_key TEXT NOT NULL,
				decision TEXT NOT NULL CHECK (decision IN ('approved', 'denied')),
				decided_by_user_id TEXT NOT NULL,
				decided_at TEXT NOT NULL,
				finalized_at TEXT,
				PRIMARY KEY (bundle_id, item_key)
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS org_invite_links (
				id TEXT PRIMARY KEY NOT NULL,
				org_id TEXT NOT NULL,
				token_hash TEXT NOT NULL UNIQUE,
				kind TEXT NOT NULL DEFAULT 'membership',
				role TEXT,
				team_id TEXT,
				resource_type TEXT,
				resource_id TEXT,
				preset TEXT,
				team_ids_json TEXT,
				label TEXT,
				allowed_email_domains_json TEXT,
				max_uses INTEGER,
				use_count INTEGER NOT NULL DEFAULT 0,
				last_used_at TEXT,
				status TEXT NOT NULL,
				created_by_user_id TEXT NOT NULL,
				expires_at TEXT NOT NULL,
				created_at TEXT NOT NULL,
				revoked_at TEXT
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS org_invite_link_redemptions (
				link_id TEXT NOT NULL,
				user_id TEXT NOT NULL,
				created_at TEXT NOT NULL,
				PRIMARY KEY (link_id, user_id)
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS org_invite_link_pending (
				link_id TEXT NOT NULL,
				user_id TEXT NOT NULL,
				created_at TEXT NOT NULL,
				PRIMARY KEY (link_id, user_id)
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS access_cache (
				org_id TEXT NOT NULL,
				user_id TEXT NOT NULL,
				epoch INTEGER NOT NULL,
				compiled_json TEXT NOT NULL,
				computed_at TEXT NOT NULL,
				valid_until TEXT,
				PRIMARY KEY (org_id, user_id)
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS org_user_budgets (
				org_id TEXT NOT NULL,
				user_id TEXT NOT NULL,
				monthly_budget_micro_usd INTEGER NOT NULL,
				set_by_user_id TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				deleted_at TEXT,
				PRIMARY KEY (org_id, user_id)
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS billing_promo_claims (
				user_id TEXT NOT NULL,
				claim_key TEXT NOT NULL DEFAULT 'lifetime',
				promotion_code_id TEXT NOT NULL,
				org_id TEXT NOT NULL,
				status TEXT NOT NULL CHECK (status IN ('reserved', 'claimed')),
				checkout_session_id TEXT,
				reserved_at TEXT NOT NULL,
				claimed_at TEXT,
				PRIMARY KEY (user_id, claim_key)
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS org_audit_outbox (
				id TEXT PRIMARY KEY NOT NULL,
				org_id TEXT NOT NULL,
				payload_json TEXT NOT NULL,
				created_at TEXT NOT NULL
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE INDEX IF NOT EXISTS idx_org_audit_outbox_created_at
			 ON org_audit_outbox (created_at)`,
		)
		.run()
	// Org binding checks that a package or app grant's package still exists.
	await ensureSavedPackagesTestSchema(db)
}

export async function ensureSavedPackagesTestSchema(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS saved_packages (
				id TEXT PRIMARY KEY NOT NULL,
				user_id TEXT,
				name TEXT,
				kody_id TEXT,
				description TEXT,
				tags_json TEXT NOT NULL DEFAULT '[]',
				search_text TEXT,
				source_id TEXT,
				has_app INTEGER NOT NULL DEFAULT 0,
				created_at TEXT,
				updated_at TEXT,
				hidden INTEGER NOT NULL DEFAULT 0,
				is_private INTEGER NOT NULL DEFAULT 1,
				locked_at TEXT,
				has_skills INTEGER NOT NULL DEFAULT 0,
				deleted_at TEXT,
				deleting_at TEXT,
				is_internet_visible INTEGER NOT NULL DEFAULT 0,
				codemods_opted_out_at TEXT,
				redirect_page_to_app INTEGER NOT NULL DEFAULT 0
			)`,
		)
		.run()
}
