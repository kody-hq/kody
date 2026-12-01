import { jsx } from 'react/jsx-runtime'
import { expect, test } from 'vitest'
import { renderStartPage } from '../test-support/render-start-page.ts'
import type { PackageMergeRequestDetailLoaderData } from '#universal/loader-data.ts'
import { PackageMergeRequestDetailRoute } from './package-merge-request.tsx'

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
	diff: { files: [], omittedCount: 0 },
	diffAvailable: true,
	viewerCanPublish: false,
	viewerCanReject: true,
}

async function renderDetail() {
	return await renderStartPage(
		jsx(PackageMergeRequestDetailRoute, {
			username: 'owner',
			kodyId: 'package',
			data,
		}),
		'/@owner/package/merge-requests/mr-1',
	)
}

test('description heading stays visible while its field label is visually hidden', async () => {
	const html = await renderDetail()
	const label = html.match(
		/<label[^>]*for="package-merge-request-description-input"[^>]*>Description<\/label>/u,
	)?.[0]

	expect(html).toContain('<h2')
	expect(label).toContain('class=')
})

test('merge request detail does not add a nested main landmark', async () => {
	const html = await renderDetail()

	expect(html).toMatch(/<div[^>]*data-testid="package-merge-request-detail"/u)
	expect(html).not.toMatch(
		/<main[^>]*data-testid="package-merge-request-detail"/u,
	)
})
