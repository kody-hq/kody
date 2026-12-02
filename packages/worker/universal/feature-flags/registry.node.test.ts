import { expect, test } from 'vitest'
import {
	featureFlagDefinitions,
	getFeatureFlagDefaultAudience,
	getFeatureFlagDefinition,
	type FeatureFlagDefinition,
} from './registry.ts'

const reviewDatePattern = /^\d{4}-\d{2}-\d{2}$/

test('every feature flag says how it ends', () => {
	const missing = featureFlagDefinitions
		.filter((definition: FeatureFlagDefinition) => {
			const removeWhen = definition.removeWhen?.trim() ?? ''
			return !removeWhen && !definition.reviewBy
		})
		.map((definition) => definition.key)
	expect(missing).toEqual([])
})

test('every reviewBy is a real date that has not passed', () => {
	const today = new Date().toISOString().slice(0, 10)
	const problems = featureFlagDefinitions.flatMap(
		(definition: FeatureFlagDefinition) => {
			const reviewBy = definition.reviewBy
			if (!reviewBy) return []
			const valid =
				reviewDatePattern.test(reviewBy) &&
				new Date(`${reviewBy}T00:00:00Z`).toISOString().startsWith(reviewBy)
			if (!valid)
				return [`${definition.key}: reviewBy ${reviewBy} is not a date`]
			if (reviewBy < today) {
				return [
					`${definition.key}: reviewBy ${reviewBy} has passed. Remove the flag, or set a new reviewBy and update removeWhen.`,
				]
			}
			return []
		},
	)
	expect(problems).toEqual([])
})

test('desktop-install-package-apps starts off and targets the everyone audience', () => {
	const definition = getFeatureFlagDefinition('desktop-install-package-apps')
	expect(definition.defaultEnabled).toBe(false)
	expect(getFeatureFlagDefaultAudience('desktop-install-package-apps')).toBe(
		'everyone',
	)
	expect(definition.reviewBy).toBe('2027-02-25')
	expect(definition.removeWhen).toMatch(/every gate site/)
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
