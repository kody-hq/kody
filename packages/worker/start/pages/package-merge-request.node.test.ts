import { jsx } from 'react/jsx-runtime'
import { expect, test } from 'vitest'
import { renderStartPage } from '../test-support/render-start-page.ts'
import type {
	PackageMergeRequestDetailLoaderData,
	PackageMergeRequestsLoaderData,
} from '#universal/loader-data.ts'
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

function renderList(
	requests: PackageMergeRequestsLoaderData['requests'],
	seedQueries?: Parameters<typeof renderStartPage>[3],
) {
	return renderStartPage(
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
				requests,
				branchesWithoutRequests: [],
			},
			onOpened: async () => {},
		}),
		'/@owner/package/merge-requests',
		null,
		seedQueries,
	)
}

test('merge request history formats created dates in UTC so hydration matches across timezones', async () => {
	const html = await renderList([
		{
			...data.request,
			status: 'merged',
			createdAt: '2026-12-19T00:29:00.000Z',
			resolvedAt: '2026-12-19T00:30:00.000Z',
		},
	])
	expect(html).toContain('12/19/2026')
	expect(html).not.toContain('12/18/2026')
})

test('an active merge replaces the open badge with a spinner', async () => {
	const html = await renderList([{ ...data.request, merging: true }])
	expect(html).toMatch(
		/data-testid="package-merge-request-merging-badge"[^>]*>.*?<span aria-hidden="true"[^>]*><\/span>Merging\.\.\./u,
	)
	expect(html).not.toMatch(/<span[^>]*>Open<\/span>/u)
})

test.each([
	['running', 'Checks running', 'open'],
	['passed', 'Checks passed', 'merged'],
	['failed', 'Checks failed', 'open'],
] as const)(
	'a tile shows %s check status',
	async (checkStatus, label, status) => {
		const html = await renderList([{ ...data.request, checkStatus, status }])
		const badge = html.match(
			/data-testid="package-merge-request-check-status-badge"[^>]*>.*?<\/span>(?:[^<]*<\/span>)?/u,
		)?.[0]
		expect(badge).toContain(`data-check-status="${checkStatus}"`)
		expect(badge).toContain(label)
		if (checkStatus === 'running') expect(badge).toContain('aria-hidden="true"')
	},
)

test('idle requests and an empty list do not show check or merging badges', async () => {
	const idle = await renderList([data.request])
	expect(idle).toMatch(/<span[^>]*>Open<\/span>/u)
	expect(idle).not.toContain('package-merge-request-check-status-badge')
	expect(idle).not.toContain('package-merge-request-merging-badge')
	expect(await renderList([])).toContain('package-merge-requests-empty')
})

test('the list reuses in-flight merge and cached preview state after navigation', async () => {
	const html = await renderList([data.request], (client) => {
		void client
			.getMutationCache()
			.build(client, {
				mutationKey: [
					'package-merge-request-merge',
					data.package.id,
					data.request.id,
				],
				mutationFn: () => new Promise(() => {}),
			})
			.execute(undefined)
		client.setQueryData(
			['publish-commit-checks', data.package.id, data.request.headCommit],
			{ status: 'failed', failedChecks: [] },
		)
	})
	expect(html).toContain('package-merge-request-merging-badge')
	expect(html).toContain('Checks failed')
})

test('a cached preview cannot replace the merge candidate result', async () => {
	const html = await renderList(
		[{ ...data.request, checkStatus: 'passed', checkStatusSource: 'merge' }],
		(client) => {
			client.setQueryData(
				['publish-commit-checks', data.package.id, data.request.headCommit],
				{ status: 'failed', failedChecks: [] },
			)
		},
	)
	expect(html).toContain('Checks passed')
	expect(html).not.toContain('Checks failed')
})
