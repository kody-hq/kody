import { executeBundleMessageBatchingFlagKey } from '#universal/feature-flags/registry.ts'
import { isFeatureEnabledForAnonymousOrg } from '#worker/feature-flags/service.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'

const flagCacheTtlMs = 30_000
const flagReadTimeoutMs = 2_000
const maxCachedOrgs = 256

type CachedFlag = { enabled: boolean; expiresAt: number }

const isolateFlagCache = new Map<string, CachedFlag>()

/** Test-only reset for the isolate-scoped flag cache. */
export function resetExecuteBundleMessageBatchingFlagCache() {
	isolateFlagCache.clear()
}

/**
 * Whether this org's ad hoc execute builds batch their esbuild messages (see
 * `esbuild-message-batching.ts`). Read at most once per org every 30 seconds
 * in each isolate. A missing database, a failed read or a slow one means off.
 */
export async function shouldBatchExecuteBundleMessages(input: {
	env: { APP_DB?: D1Database }
	orgId: string
	now?: number
}): Promise<boolean> {
	if (!input.orgId || !input.env.APP_DB) return false
	const now = input.now ?? Date.now()
	const cached = isolateFlagCache.get(input.orgId)
	if (cached && now < cached.expiresAt) return cached.enabled
	const database = input.env.APP_DB
	let enabled = false
	try {
		enabled = await withDeadline(
			{
				label: 'feature_flag.execute_bundle_message_batching',
				timeoutMs: flagReadTimeoutMs,
			},
			() =>
				isFeatureEnabledForAnonymousOrg(
					database,
					executeBundleMessageBatchingFlagKey,
					input.orgId,
				),
		)
	} catch (error) {
		// A database without the flags table (a test or preview database
		// created without migrations) has no flag; that is not a failed read.
		if (!String(error).includes('no such table: feature_flags')) {
			console.warn('execute-bundle-message-batching-flag-read-failed', {
				error: error instanceof Error ? error.message : String(error),
			})
		}
	}
	if (
		isolateFlagCache.size >= maxCachedOrgs &&
		!isolateFlagCache.has(input.orgId)
	) {
		const oldest = isolateFlagCache.keys().next().value
		if (oldest !== undefined) isolateFlagCache.delete(oldest)
	}
	isolateFlagCache.set(input.orgId, {
		enabled,
		expiresAt: now + flagCacheTtlMs,
	})
	return enabled
}
