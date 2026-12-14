import { expect, test } from 'vitest'
import {
	featureFlagDefinitions,
	getFeatureFlagDefaultAudience,
	getFeatureFlagDefinition,
	type FeatureFlagDefinition,
} from './registry.ts'

test('desktop-install-package-apps starts off and targets the everyone audience', () => {
	const definition = getFeatureFlagDefinition('desktop-install-package-apps')
	expect(definition.defaultEnabled).toBe(false)
	expect(getFeatureFlagDefaultAudience('desktop-install-package-apps')).toBe(
		'everyone',
	)
})

test('declared successMetric targets are finite non-negative numbers in measure units', () => {
	const problems = featureFlagDefinitions.flatMap(
		(definition: FeatureFlagDefinition) => {
			const metric = definition.successMetric
			if (!metric || metric.target === undefined) return []
			if (!Number.isFinite(metric.target) || metric.target < 0) {
				return [
					`${definition.key}: successMetric.target must be a finite non-negative number`,
				]
			}
			if (metric.measure === 'error_rate' && metric.target > 1) {
				return [
					`${definition.key}: error_rate target must be a 0-1 rate, got ${metric.target}`,
				]
			}
			return []
		},
	)
	expect(problems).toEqual([])
})
