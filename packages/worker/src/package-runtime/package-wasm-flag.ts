import { packageWasmModulesFlagKey } from '#universal/feature-flags/registry.ts'
import { isFeatureEnabledForAnonymousOrg } from '#worker/feature-flags/service.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

/**
 * Whether the org that owns a package may publish `.wasm` imports. Keyed on
 * the owner, not the publisher, so every publisher of an org's package gets
 * the same answer. Fails closed.
 */
export async function isPackageWasmModulesEnabledForOwner(
	db: D1Database,
	ownerId: string,
) {
	try {
		return await withDeadline(
			{
				label: 'feature_flags.package_wasm_modules',
				timeoutMs: outboundTimeoutMs.d1,
			},
			() =>
				isFeatureEnabledForAnonymousOrg(db, packageWasmModulesFlagKey, ownerId),
		)
	} catch (error) {
		reportHandledError('package_wasm_modules_flag', error)
		return false
	}
}
