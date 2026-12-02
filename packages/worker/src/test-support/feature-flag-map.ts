import {
	featureFlagDefinitions,
	type FeatureFlagKey,
} from '#universal/feature-flags/registry.ts'

type FeatureFlagMap = Record<FeatureFlagKey, boolean>

/**
 * Every registry flag at its `defaultEnabled` value, with `overrides` on top.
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
				definition.defaultEnabled,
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
