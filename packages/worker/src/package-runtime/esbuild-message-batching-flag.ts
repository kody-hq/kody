import { executeBundleMessageBatchingFlagKey } from '#universal/feature-flags/registry.ts'
import { isOrgRoutingFeatureEnabled } from '#worker/feature-flags/service.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'
import { isolateCollection } from '@kody-internal/shared/isolate-state.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'

const flagCacheTtlMs = 30_000
const flagReadTimeoutMs = 2_000
const maxCachedOrgs = 256

/**
 * One answer per org, kept for 30 seconds from when its read began. Calls
 * that overlap share the read; a caller whose shared read has not settled
 * within the read's own deadline (its request ended) reads for itself.
 */
const isolateFlagCache = isolateCollection(
	new PromiseLruCache<boolean>({
		ttlMs: flagCacheTtlMs,
		limit: maxCachedOrgs,
		inFlightWaitMs: flagReadTimeoutMs,
	}),
)

/** Test-only reset for the isolate-scoped flag cache. */
export function resetExecuteBundleMessageBatchingFlagCache() {
	isolateFlagCache.clear()
}

/**
 * Whether this org's ad hoc execute builds batch their esbuild messages (see
 * `esbuild-message-batching.ts`). A missing database, a failed read or a slow
 * one means off.
 *
 * The answer is kept for 30 seconds in each isolate, and calls that overlap
 * share one read, so an org costs one read every 30 seconds in an isolate.
 * The one exception: the cache holds 256 orgs, and an isolate that serves
 * more than that within 30 seconds reads again for an org it had to drop.
 */
export async function shouldBatchExecuteBundleMessages(input: {
	env: { APP_DB?: D1Database }
	orgId: string
}): Promise<boolean> {
	const database = input.env.APP_DB
	if (!input.orgId || !database) return false
	return await isolateFlagCache.getOrCreate({
		cacheKey: input.orgId,
		create: () => readFlag(database, input.orgId),
	})
}

/** Never rejects: a failed or slow read is off. */
async function readFlag(database: D1Database, orgId: string) {
	try {
		return await withDeadline(
			{
				label: 'feature_flag.execute_bundle_message_batching',
				timeoutMs: flagReadTimeoutMs,
			},
			() =>
				isOrgRoutingFeatureEnabled(
					database,
					executeBundleMessageBatchingFlagKey,
					orgId,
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
		return false
	}
}
