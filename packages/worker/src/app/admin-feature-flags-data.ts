import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import type { AdminFeatureFlagsLoaderData } from '#universal/loader-data.ts'
import { listFeatureFlagsForAdmin } from '#worker/feature-flags/service.ts'
import { attachFeatureFlagMetricReadouts } from '#worker/feature-flags/success-metric-readout.ts'

export const loadAdminFeatureFlagsData = Effect.fn(
	'admin-feature-flags-data.loadAdminFeatureFlagsData',
)(function* (env: Env): Effect.fn.Return<AdminFeatureFlagsLoaderData, unknown> {
	const featureFlags = yield* legacy(
		'admin-feature-flags-data.listFeatureFlagsForAdmin',
		() => listFeatureFlagsForAdmin(env.APP_DB),
	)
	yield* legacy(
		'admin-feature-flags-data.attachFeatureFlagMetricReadouts',
		() => attachFeatureFlagMetricReadouts(env, featureFlags),
	)
	return {
		ok: true,
		featureFlags,
	}
})
