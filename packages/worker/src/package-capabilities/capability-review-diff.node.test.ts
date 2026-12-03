import { expect, test } from 'vitest'
import { diffCapabilityReview } from './capability-review-diff.ts'
import type { CapabilitySetEntry } from './capability-set.ts'

test('app grant changes preserve the target from each side of the diff', () => {
	const grant = (resourceId: string): CapabilitySetEntry => ({
		kind: 'profile-grant',
		hosts: [],
		via: ['demo'],
		profileGrant: {
			resourceType: 'package',
			resourceId,
			permissions: ['package:execute'],
		},
	})
	expect(
		diffCapabilityReview({
			before: [grant('package-a')],
			after: [grant('package-b')],
			beforeDependencies: [
				{
					packageId: 'package-a',
					kodyId: 'chart-a',
					sourceId: 'source-a',
					publishedCommit: 'commit-a',
				},
			],
			afterDependencies: [
				{
					packageId: 'package-b',
					kodyId: 'chart-b',
					sourceId: 'source-b',
					publishedCommit: 'commit-b',
				},
			],
		}),
	).toMatchObject([
		{
			change: 'added',
			grantTarget: { resourceId: 'package-b', name: 'Chart b' },
		},
		{
			change: 'removed',
			grantTarget: { resourceId: 'package-a', name: 'Chart a' },
		},
	])
})
