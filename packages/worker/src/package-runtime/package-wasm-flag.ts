import { packageWasmModulesFlagKey } from '#universal/feature-flags/registry.ts'
import { isFeatureEnabledForAnonymousOrg } from '#worker/feature-flags/service.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import {
	outbound,
	type OutboundCallError,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'

/**
 * Whether the org that owns a package may publish `.wasm` imports. Keyed on
 * the owner, not the publisher, so every publisher of an org's package gets
 * the same answer. Fails closed.
 */
export const isPackageWasmModulesEnabledForOwner = Effect.fn(
	'package-wasm-flag.isPackageWasmModulesEnabledForOwner',
)(function* (db: D1Database, ownerId: string) {
	return yield* outbound(
		'feature_flags.package_wasm_modules',
		() =>
			isFeatureEnabledForAnonymousOrg(db, packageWasmModulesFlagKey, ownerId),
		{ timeout: Duration.millis(outboundTimeoutMs.d1) },
	).pipe(
		Effect.catch((error: OutboundCallError) =>
			Effect.sync(() => {
				reportHandledError('package_wasm_modules_flag', outboundCause(error))
				return false
			}),
		),
	)
})
