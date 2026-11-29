import { packageWasmModulesFlagKey } from '#universal/feature-flags/registry.ts'
import { isFeatureEnabledForAnonymousOrg } from '#worker/feature-flags/service.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import * as Effect from 'effect/Effect'
import {
	OutboundCallError,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'

/**
 * Whether the org that owns a package may publish `.wasm` imports. Keyed on
 * the owner, not the publisher, so every publisher of an org's package gets
 * the same answer. Fails closed.
 */
export const isPackageWasmModulesEnabledForOwner = Effect.fn(
	'package-wasm-flag.isPackageWasmModulesEnabledForOwner',
)(function* (db: D1Database, ownerId: string) {
	return yield* isFeatureEnabledForAnonymousOrg(
		db,
		packageWasmModulesFlagKey,
		ownerId,
	).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				reportHandledError(
					'package_wasm_modules_flag',
					error instanceof OutboundCallError ? outboundCause(error) : error,
				)
				return false
			}),
		),
	)
})
