import { expect, test } from 'vitest'
import { diffCapabilityReview } from './capability-review-diff.ts'
import type { CapabilitySetEntry } from './capability-set.ts'
import { filterProfileGrantsForAppGraph } from './compute-package-capability-set.ts'
import { capabilityGrantLines } from '#worker/approval-bundles/item-views.ts'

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

test('only declared folder read grants reach approval, where their live scope is visible', () => {
	const grants =
		filterProfileGrantsForAppGraph({
			hasApp: true,
			grants: [
				{
					resourceType: 'file',
					resourceId: 'folder-id',
					permissions: ['file:read', 'file:write'],
				},
				{
					resourceType: 'file',
					resourceId: 'old-folder-id',
					permissions: ['file:read'],
				},
			],
			dependencies: [],
			entries: [],
			readFolderIds: new Set(['folder-id']),
		}) ?? []
	expect(grants).toEqual([
		{
			resourceType: 'file',
			resourceId: 'folder-id',
			permissions: ['file:read'],
		},
	])
	const [grant] = grants
	if (!grant) throw new Error('expected a folder grant')
	const entry: CapabilitySetEntry = {
		kind: 'profile-grant',
		name: 'Projects / Reports',
		hosts: [],
		via: ['demo'],
		profileGrant: { ...grant, permissions: [...grant.permissions] },
	}
	expect(diffCapabilityReview({ before: [], after: [entry] })).toMatchObject([
		{ after: expect.stringContaining('Projects / Reports') },
	])
	expect(capabilityGrantLines([], [entry])).toMatchObject([
		{
			after: expect.stringContaining(
				'including files added later and descendants that inherit access',
			),
		},
	])
})
