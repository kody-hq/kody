/**
 * The closed set of metered usage event types.
 *
 * Kept dependency-free (no `cloudflare:workers` import) so other universal
 * modules — most notably the feature-flag registry, which declares success
 * metrics against these types — can import it from the browser bundle.
 * The write path and event schema live in `record-usage.ts`.
 */

export const usageEventTypes = [
	'run_created',
	'execute',
	'package_export',
	'package_static_call',
	'job_run',
	'workflow_run',
	'realtime_session',
	'outbound_fetch',
	'email_send',
	'email_received',
	'dynamic_worker_day',
	'dynamic_worker_invoke',
	'package_app_dispatch',
	'dynamic_worker_cpu',
	'durable_object_gb_seconds',
	'durable_object_rows_read',
	'durable_object_platform_rows_read',
	'durable_object_rows_written',
	'api_call',
	'git_push',
	'search_followup_entity_lookup',
	'capability_proxy_cpu',
] as const

export type UsageEventType = (typeof usageEventTypes)[number]

/**
 * High-volume rollup metrics. They still count for admin drill-down
 * and monthly overage math (customer CPU and rows read) but must not drive fleet
 * event-count rankings or entitlement-pressure candidate selection.
 * Rows-read warnings use a dedicated compute-include sweep, not this
 * exclusion list. Duration and platform rows-read are never billed.
 */
export const observeOnlyUsageEventTypes = [
	'customer_code_cpu_ms',
	'dynamic_worker_invoke',
	'package_app_dispatch',
	'dynamic_worker_cpu',
	'durable_object_gb_seconds',
	'durable_object_rows_read',
	'durable_object_platform_rows_read',
	'durable_object_rows_written',
	'api_call',
	'git_push',
	'search_followup_entity_lookup',
	'capability_proxy_cpu',
	'run_created',
	'durable_object_platform_rows_written',
] as const satisfies ReadonlyArray<
	| UsageEventType
	| 'customer_code_cpu_ms'
	| 'durable_object_platform_rows_written'
>

// Customer code writes package storage and app state through StorageRunner.
// New bookkeeping classes default to platform cost.
export const customerWriteClass = 'StorageRunner'

/**
 * Only the trusted Loader tail sets these surfaces. Untagged observations
 * from before CPU billing stay in the original admin-only rollup.
 */
export const customerCpuSurfaces = [
	'sandbox',
	'app_fetch',
	'app_realtime',
] as const

export function usageRollupMetric(
	eventType: UsageEventType,
	surface?: string | null,
) {
	return eventType === 'dynamic_worker_cpu' &&
		customerCpuSurfaces.some((s) => s === surface)
		? 'customer_code_cpu_ms'
		: eventType
}

/**
 * Analytics Engine points that store a coalesced unit count in `double3`
 * instead of bytes. Hourly rollups sum that count (weighted by
 * `_sample_interval`) into `usage_rollups.event_count`.
 */
export const coalescedCountUsageEventTypes = [
	'durable_object_gb_seconds',
	'durable_object_rows_read',
	'durable_object_platform_rows_read',
	'durable_object_rows_written',
] as const satisfies ReadonlyArray<UsageEventType>

export function isCoalescedCountUsageEventType(
	eventType: UsageEventType,
): eventType is (typeof coalescedCountUsageEventTypes)[number] {
	return (coalescedCountUsageEventTypes as ReadonlyArray<string>).includes(
		eventType,
	)
}

/**
 * Entitlement-pressure sweep and the usage-entitlement alert lane share this
 * bound so fleet reads stay O(1) regardless of user-table size.
 */
export const adminFleetEntitlementSweepUserLimit = 15
