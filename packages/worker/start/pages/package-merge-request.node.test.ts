import { jsx } from 'react/jsx-runtime'
import { expect, test } from 'vitest'
import { renderStartPage } from '../test-support/render-start-page.ts'
import type { PackageMergeRequestDetailLoaderData } from '#universal/loader-data.ts'
import {
	PackageMergeRequestDetailRoute,
	PackageMergeRequestListRoute,
} from './package-merge-request.tsx'

const data: PackageMergeRequestDetailLoaderData = {
	package: {
		id: 'package-1',
		name: '@owner/package',
		lockedAt: null,
		publishedCommit: null,
	},
	request: {
		id: 'mr-1',
		packageId: 'package-1',
		ownerUserId: 'owner-1',
		branch: 'feature/a',
		baseCommit: 'base-1',
		headCommit: 'head-1',
		absorbedUpstreamCommit: null,
		title: 'Change',
		description: 'Details',
		requestedByUserId: 'owner-1',
		requestedByLabel: 'Owner',
		codemodId: null,
		kody_migration: null,
		status: 'open',
		rejectReason: null,
		resolvedByUserId: null,
		mergedCommit: null,
		createdAt: '2026-01-01T00:00:00.000Z',
		resolvedAt: null,
		canEditDescription: true,
	},
	currentBaseCommit: 'base-1',
	viewerCanPublish: false,
	viewerCanReject: true,
}

test('authors can edit the description but need publish permission to merge', async () => {
	function render(viewerCanPublish: boolean) {
		return renderStartPage(
			jsx(PackageMergeRequestDetailRoute, {
				username: 'owner',
				kodyId: 'package',
				data: { ...data, viewerCanPublish },
				diff: null,
				onChanged: async () => {},
			}),
			'/@owner/package/merge-requests/mr-1',
		)
	}

	const html = await render(false)
	expect(html).toContain('data-testid="package-merge-request-detail"')
	expect(html).not.toMatch(
		/<main[^>]*data-testid="package-merge-request-detail"/u,
	)
	expect(html).toMatch(
		/<label[^>]*for="package-merge-request-description-input"[^>]*>Description<\/label>/u,
	)
	expect(html).toContain('id="package-merge-request-description-input"')
	expect(html).not.toContain('data-testid="package-merge-request-merge"')
	expect(await render(true)).toContain(
		'data-testid="package-merge-request-merge"',
	)
})

test('merge request review shows the upstream commit the owner will absorb', async () => {
	const html = await renderStartPage(
		jsx(PackageMergeRequestDetailRoute, {
			username: 'owner',
			kodyId: 'package',
			data: {
				...data,
				request: { ...data.request, absorbedUpstreamCommit: 'upstream-pin' },
			},
			diff: null,
			onChanged: async () => {},
		}),
		'/@owner/package/merge-requests/mr-1',
	)
	expect(html).toContain('Upstream commit to absorb on merge')
	expect(html).toContain('upstream-pin')
})

test('merge request history formats created dates in UTC so hydration matches across timezones', async () => {
	const html = await renderStartPage(
		jsx(PackageMergeRequestListRoute, {
			username: 'owner',
			kodyId: 'package',
			data: {
				shell: {
					username: 'owner',
					kodyId: 'package',
					name: '@owner/package',
					description: '',
					isPrivate: false,
					isListed: false,
					listingId: null,
					defaultBranch: 'main',
					publishedCommit: null,
					iconUrl: null,
					ownerProfilePublic: true,
					viewerIsOwner: true,
					viewerCanManage: true,
					viewerCanManageAccess: true,
					viewerCanSeeConnectedPeople: true,
				},
				package: { id: 'package-1', name: '@owner/package' },
				requests: [
					{
						...data.request,
						status: 'merged',
						createdAt: '2026-12-19T00:29:00.000Z',
						resolvedAt: '2026-12-19T00:30:00.000Z',
					},
				],
				branchesWithoutRequests: [],
			},
			onOpened: async () => {},
		}),
		'/@owner/package/merge-requests',
	)
	expect(html).toContain('12/19/2026')
	expect(html).not.toContain('12/18/2026')
})
