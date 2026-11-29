import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { isolateState } from '@kody-internal/shared/isolate-state.ts'
import { memoizeForFeatureFlagExecution } from '#worker/feature-flags/execution-scope.ts'
import {
	evaluateFeatureFlag,
	isMissingFeatureFlagsTable,
} from '#worker/feature-flags/service.ts'
import { packageCredentialSuppliersFlagKey } from '#universal/feature-flags/registry.ts'
import {
	createCredentialEffectLru,
	memoizeCredentialEffect,
} from './credential-effect-cache.ts'

const enabledByRequest = new WeakMap<
	object,
	Map<string, Effect.Effect<boolean, unknown>>
>()

const evaluateForOrg = Effect.fn('credential-suppliers-flag.evaluateForOrg')(
	function* (input: {
		db: D1Database
		orgId: string
	}): Effect.fn.Return<boolean, unknown> {
		const owner = yield* memoizeForFeatureFlagExecution(
			`org-owner:${input.orgId}`,
			() =>
				d1('credential-suppliers-flag.owner', () =>
					input.db
						.prepare(
							`SELECT u.id
					 FROM org_memberships m
					 INNER JOIN users u ON u.stable_user_id = m.user_id
					 WHERE m.org_id = ? AND m.role = 'owner'
					   AND m.deleted_at IS NULL AND u.deleted_at IS NULL
					 ORDER BY u.id
					 LIMIT 1`,
						)
						.bind(input.orgId)
						.first<{ id: number }>(),
				).pipe(Effect.mapError(outboundCause)),
		)
		// Two round trips on a cache miss: the owner, then one batch for the flag.
		return yield* Effect.gen(function* () {
			return (yield* evaluateFeatureFlag(
				input.db,
				packageCredentialSuppliersFlagKey,
				owner?.id ?? null,
				{ orgId: input.orgId },
			)).enabled
		}).pipe(
			Effect.catchCauseIf(
				(cause) => !Cause.hasInterruptsOnly(cause),
				(cause) =>
					Effect.gen(function* () {
						const error = Cause.squash(cause)

						if (isMissingFeatureFlagsTable(error)) return false
						return yield* Effect.fail(error)
					}),
			),
		)
	},
)

/**
 * How long one org's supplier-flag answer is reused across requests. Same
 * 15 s window as `callerFeatureFlagEvaluationTtlMs` and the package freshness
 * tier, so a flag flip reaches package apps within one freshness window.
 */
export const packageCredentialSuppliersFlagTtlMs = 15_000

/**
 * The answer depends only on `orgId` (evaluated as the org's owner), never on
 * the viewer, so an org-keyed cache cannot leak one visitor's answer to
 * another. Failures are not cached.
 */
function createEnabledByOrgCache() {
	return createCredentialEffectLru<boolean>({
		ttlMs: packageCredentialSuppliersFlagTtlMs,
		limit: 1000,
	})
}

const enabledByOrg = isolateState(createEnabledByOrgCache)

/**
 * Reused across requests per `orgId` for {@link packageCredentialSuppliersFlagTtlMs}
 * (package-app serve calls this on every request), and memoized on the
 * caller's `request` object so one request never sees two answers. Callers
 * that load many packages for one org can still pass a precomputed
 * `supplierSemanticsEnabled` (see credential-detail listUsage / KODY-BV).
 */
export const isPackageCredentialSuppliersEnabled = Effect.fn(
	'credential-suppliers-flag.isPackageCredentialSuppliersEnabled',
)(function* (input: {
	db: D1Database
	orgId: string
	request?: object | null
}): Effect.fn.Return<boolean, unknown> {
	const evaluate = enabledByOrg.current.getOrCreate(
		input.orgId,
		evaluateForOrg(input),
	)
	if (!input.request) return yield* evaluate
	let flags = enabledByRequest.get(input.request)
	if (!flags) {
		flags = new Map()
		enabledByRequest.set(input.request, flags)
	}
	return yield* memoizeCredentialEffect(flags, input.orgId, evaluate)
})
