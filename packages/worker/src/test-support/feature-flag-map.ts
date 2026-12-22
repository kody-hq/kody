import {
	featureFlagDefinitions,
	type FeatureFlagKey,
} from '#universal/feature-flags/registry.ts'

type FeatureFlagMap = Record<FeatureFlagKey, boolean>

/**
 * Default evaluations for a user outside the experiments audience, with
 * `overrides` on top.
 * Fixtures name only the flags a test cares about, so registering a flag
 * touches the registry and nothing else.
 */
export function featureFlagMap(
	overrides: Partial<FeatureFlagMap> = {},
): FeatureFlagMap {
	return {
		...(Object.fromEntries(
			featureFlagDefinitions.map((definition) => [
				definition.key,
				definition.defaultEnabled &&
					!(
						'defaultAudience' in definition &&
						definition.defaultAudience === 'experiments_opt_in'
					),
			]),
		) as FeatureFlagMap),
		...overrides,
	}
}

/** Every registry flag set to `value`, with `overrides` on top. */
export function everyFeatureFlag<T>(
	value: T,
	overrides: Partial<Record<FeatureFlagKey, T>> = {},
): Record<FeatureFlagKey, T> {
	return {
		...(Object.fromEntries(
			featureFlagDefinitions.map((definition) => [definition.key, value]),
		) as Record<FeatureFlagKey, T>),
		...overrides,
	}
}
