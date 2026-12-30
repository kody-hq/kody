export type AccountRetentionDisposition =
	| { table: string; kind: 'scheduled_policy' }
	| { table: string; kind: 'alternate_cleanup'; reason: string }
	| { table: string; kind: 'durable_forever'; reason: string }

export const accountRetentionDispositions: ReadonlyArray<AccountRetentionDisposition> =
	[
		{ table: 'mcp_tasks', kind: 'scheduled_policy' },
		{ table: 'mcp_tasks_revoked_grants', kind: 'scheduled_policy' },
		{
			table: 'oauth_org_access_lifecycle',
			kind: 'durable_forever',
			reason:
				'Removing these records could restore access on older connections after rejoining a workspace.',
		},
		{
			table: 'mcp_memory_conversation_suppressions',
			kind: 'scheduled_policy',
		},
		{ table: 'platform_feedback', kind: 'scheduled_policy' },
		{ table: 'published_bundle_artifacts', kind: 'scheduled_policy' },
		{ table: 'usage_rollups', kind: 'scheduled_policy' },
		{ table: 'feature_flag_exposure_rollups', kind: 'scheduled_policy' },
		{ table: 'client_installs', kind: 'scheduled_policy' },
		{ table: 'stripe_webhook_events', kind: 'scheduled_policy' },
		{ table: 'credential_local_read_events', kind: 'scheduled_policy' },
		{ table: 'credential_raw_signing_events', kind: 'scheduled_policy' },
		{
			table: 'agent_package_conversation_uses',
			kind: 'scheduled_policy',
		},
		{ table: 'credential_attribution_log', kind: 'scheduled_policy' },
		{
			table: 'credential_attribution_callers',
			kind: 'alternate_cleanup',
			reason: 'Cascades when credential attribution rollups are pruned.',
		},
		{ table: 'usage_attribution_daily', kind: 'scheduled_policy' },
		{ table: 'durable_object_duration_daily', kind: 'scheduled_policy' },
		{
			table: 'durable_object_duration_coverage_daily',
			kind: 'scheduled_policy',
		},
		{
			table: 'package_app_visitor_attribution_daily',
			kind: 'scheduled_policy',
		},
		{
			table: 'email_delivery_alert_events',
			kind: 'alternate_cleanup',
			reason:
				'Hashed provider bounce and complaint rows feed the delivery alert window; the email delivery alert lane prunes rows older than 7 days.',
		},
		{
			table: 'community_activity_events',
			kind: 'durable_forever',
			reason:
				'Community profile activity feeds read these rows on the request path; they are removed with the listing or the actor account, not by age.',
		},
		{
			table: 'package_merge_requests',
			kind: 'durable_forever',
			reason:
				'Package merge request history stays with its package until account deletion; requests are not age-pruned.',
		},
		{
			table: 'system_email_delivery_events',
			kind: 'alternate_cleanup',
			reason:
				'Operator-owned D1 delivery events are excluded from account retention; the dedicated system-email retention lane applies its 90-day policy.',
		},
		{
			table: 'system_email_messages',
			kind: 'alternate_cleanup',
			reason:
				'Operator-owned D1 messages are excluded from account retention; the dedicated authority enforces the 90-day age and 5,000-message cap with R2-before-row deletion.',
		},
		{
			table: 'system_email_attachments',
			kind: 'alternate_cleanup',
			reason:
				'Operator-owned D1 attachment metadata follows dedicated system messages; referenced R2 objects are deleted before authority metadata.',
		},
		{
			table: 'system_email_threads',
			kind: 'alternate_cleanup',
			reason:
				'Operator-owned D1 threads are pruned from the dedicated authority when orphaned.',
		},
		{
			table: 'usage_connection_daily',
			kind: 'alternate_cleanup',
			reason:
				'The hourly usage aggregation lane prunes per-connection usage rows older than 14 days.',
		},
		{
			table: 'mcp_memories',
			kind: 'durable_forever',
			reason:
				'Memories are durable user-curated content removed by explicit user action or account deletion, not by time-based retention.',
		},
		{
			table: 'user_storage_buckets',
			kind: 'durable_forever',
			reason:
				'Per-user durable storage bucket ownership is current state for backup, export, and deletion enumeration; it is removed only by account deletion.',
		},
		{
			table: 'chat_sections',
			kind: 'durable_forever',
			reason:
				'Section order and default access rules belong to the hosting workspace until removed or purged.',
		},
		{
			table: 'chat_rooms',
			kind: 'durable_forever',
			reason:
				'Room ids locate the authoritative ChatRoom history and media. Owner purge needs the directory, including tombstones, until every room has been cleared.',
		},
		{
			table: 'recap_monthly_rollups',
			kind: 'durable_forever',
			reason:
				'Per person and per org monthly recap summaries (counts, active days, own package and integration names) feed the yearly recap and are kept until account deletion. The raw activity behind them lives in the RECAP_ARCHIVE R2 bucket for the current calendar year only.',
		},
		{
			table: 'usage_credit_payments',
			kind: 'durable_forever',
			reason:
				'Payment reservations and their outcomes prevent duplicate credit purchases and are removed at account deletion.',
		},
		{
			table: 'credit_wallets',
			kind: 'durable_forever',
			reason:
				'Prepaid credit balances and wallet settings are current billing state removed only by account deletion.',
		},
		{
			table: 'org_subscription_switches',
			kind: 'durable_forever',
			reason:
				'One replaceable subscription quote and cancellation receipt per organization prevent duplicate wallet conversions. Account deletion anonymizes the owner.',
		},
		{
			table: 'org_plan_transfers',
			kind: 'durable_forever',
			reason:
				'Plan moves between orgs are the billing record for the Stripe credit note, cancellation, and customer balance credit; the requesting owner is anonymized on account deletion.',
		},
		{
			table: 'credit_ledger_entries',
			kind: 'durable_forever',
			reason:
				'Credit top-ups, auto-refills, admin grants, and debits are the billing and audit record for the balance; removed only by account deletion.',
		},
		{
			table: 'credit_debit_progress',
			kind: 'durable_forever',
			reason:
				'Per-month debit progress keeps hourly debits idempotent; removed only by account deletion.',
		},
		{
			table: 'tracked_usage_checkpoints',
			kind: 'durable_forever',
			reason:
				'Monthly usage checkpoints restore the organization meter until account deletion.',
		},
	] as const
