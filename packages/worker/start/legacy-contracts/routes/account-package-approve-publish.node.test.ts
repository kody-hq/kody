import type { ReactElement } from 'react'
import { jsx } from 'react/jsx-runtime'
import { renderStartPage as renderToString } from '../../test-support/render-start-page.ts'
import { expect, test, vi } from 'vitest'
import { Route } from '../../routes/_app.@{$username}_.$kodyId_.approve-publish.tsx'
import { AccountPackageApprovePublishRoute } from '../../pages/account-package-approve-publish.tsx'
import { PublishChecksPanel } from '../../pages/account-package-publish-checks.tsx'
import type { AccountPackageApprovePublishLoaderData } from '#universal/loader-data.ts'

const approvePublishHref =
	'/@kodykoala/gmail-drafts/approve-publish?commit=34f338c19f91c698c3a28edd2992e0ab87dcb4e0'

const loaderData: AccountPackageApprovePublishLoaderData = {
	ok: true,
	email: 'owner@example.com',
	package: {
		id: '1c43570a-b9ab-46c9-86ec-6c9f02926944',
		name: '@kodykoala/gmail-drafts',
		kodyId: 'gmail-drafts',
		sourceId: 'source-1',
		lockedAt: '2026-08-31T18:00:00.000Z',
	},
	publishedCommit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
	pendingCommit: '34f338c19f91c698c3a28edd2992e0ab87dcb4e0',
	alreadyPublished: false,
	pendingIsDefaultHead: true,
	filesHref: '/@kodykoala/gmail-drafts/tree/main',
	packageHref: '/@kodykoala/gmail-drafts',
	listing: null,
	secretMountCompatNotice: null,
	allowedPackagesPublishNotice: null,
	diff: {
		files: [
			{
				path: 'README.md',
				status: 'modified',
				patch:
					'--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-# Drafts\n+# Gmail drafts\n',
			},
		],
		omittedCount: 0,
	},
}

test('a changed pin or refreshed HEAD cannot inherit the last publish receipt', () => {
	using params = vi.spyOn(Route, 'useParams')
	params.mockReturnValue({ username: 'kodykoala', kodyId: 'gmail-drafts' })
	using loader = vi.spyOn(Route, 'useLoaderData')
	const page = Route.options.component as () => ReactElement
	function review(payload: AccountPackageApprovePublishLoaderData) {
		loader.mockReturnValue({ payload } as ReturnType<
			typeof Route.useLoaderData
		>)
		return page().key
	}

	const head = review(loaderData)
	const next = { ...loaderData, pendingCommit: 'b'.repeat(40) }
	expect(review({ ...loaderData, alreadyPublished: true })).toBe(head)
	expect(review(next)).not.toBe(head)
	const pin = review({ ...loaderData, pendingIsDefaultHead: false })
	expect(pin).not.toBe(head)
	expect(review({ ...next, pendingIsDefaultHead: false })).not.toBe(pin)
	expect(
		review({ ...loaderData, package: { ...loaderData.package, id: 'new' } }),
	).not.toBe(head)
})

test('approve publish renders the existing oidc-jwt webhook warning as a publish notice', async () => {
	const notice =
		'Warning: Pin the claim that identifies the token sender. See https://kody.codes/docs/credentials#webhook-verification.'
	const html = await renderToString(
		jsx(AccountPackageApprovePublishRoute, {
			payload: {
				...loaderData,
				package: {
					...loaderData.package,
					name: '@acme/push',
					kodyId: 'push',
					lockedAt: null,
				},
				oidcWebhookPublishNotice: notice,
			},
			username: 'acme',
			kodyId: 'push',
		}),
		'/@acme/push/approve-publish',
	)
	expect(html).toContain('data-testid="oidc-webhook-publish-notice"')
	expect(html).toContain(notice)
})

test('protected package approval URL directs owners to merge requests', async () => {
	// Workers SSR has no `location` global. The previous setup-phase read of
	// `location.pathname` threw and streamed a blank document for the
	// documented locked-package approval_url.
	expect(typeof globalThis.location).toBe('undefined')

	const html = await renderToString(
		jsx(AccountPackageApprovePublishRoute, {
			payload: loaderData,
			username: 'kodykoala',
			kodyId: 'gmail-drafts',
		}),
		approvePublishHref,
	)

	expect(html).toContain('Review merge requests')
	expect(html).toContain('data-testid="package-approve-publish-card"')
	expect(html).toContain('@kodykoala/gmail-drafts')
	// Commit ids live in a collapsed Details disclosure; the slug is gone.
	const detailsIndex = html.indexOf(
		'data-testid="package-approve-publish-details"',
	)
	expect(detailsIndex).toBeGreaterThan(-1)
	const details = html.slice(detailsIndex)
	expect(details.slice(0, details.indexOf('>'))).not.toContain(' open')
	expect(details).toContain('<summary>Details</summary>')
	expect(details).toContain('34f338c19f91c698c3a28edd2992e0ab87dcb4e0')
	expect(details).toContain('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
	expect(html.slice(0, detailsIndex)).not.toContain(
		'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
	)
	expect(html).not.toContain('Kody id')
	expect(html).toContain('Push changes to a branch and open a merge request.')
	expect(html).not.toContain('data-testid="approve-package-publish"')
	expect(html).toContain('Browse published files')
	expect(html).toContain('data-testid="package-publish-diff"')
	expect(html).toContain('README.md')
	expect(html).toContain('# Gmail drafts')
})

test('unlocked approve-publish SSR offers Publish HEAD', async () => {
	const html = await renderToString(
		jsx(AccountPackageApprovePublishRoute, {
			payload: {
				...loaderData,
				package: { ...loaderData.package, lockedAt: null },
			},
			username: 'kodykoala',
			kodyId: 'gmail-drafts',
		}),
		approvePublishHref,
	)

	expect(html).toContain('Publish HEAD')
	expect(html).toContain('data-testid="approve-package-publish"')
})

test('an unpublished commit pin is labeled as a pinned commit, not HEAD', async () => {
	const html = await renderToString(
		jsx(AccountPackageApprovePublishRoute, {
			payload: {
				...loaderData,
				pendingIsDefaultHead: false,
				package: { ...loaderData.package, lockedAt: null },
			},
			username: 'kodykoala',
			kodyId: 'gmail-drafts',
		}),
		approvePublishHref,
	)
	expect(html).toContain('Publish pinned commit')
	expect(html).toContain('Pinned commit to publish')
	expect(html).not.toContain('Publish HEAD')
})

test('approve-publish with nothing pending uses a plain up-to-date title', async () => {
	const html = await renderToString(
		jsx(AccountPackageApprovePublishRoute, {
			payload: {
				...loaderData,
				package: { ...loaderData.package, lockedAt: null },
				pendingCommit: loaderData.publishedCommit,
				alreadyPublished: true,
				pendingIsDefaultHead: true,
				diff: { files: [], omittedCount: 0 },
			},
			username: 'kodykoala',
			kodyId: 'gmail-drafts',
		}),
		'/@kodykoala/gmail-drafts/approve-publish',
	)

	expect(html).toContain(
		'Nothing to publish: the public version is up to date at aaaaaaa',
	)
	expect(html).toContain('No unpublished commit is waiting')
	expect(html).toContain('data-testid="approve-publish-empty-state"')
	expect(html).toContain('You are all caught up.')
	expect(html).not.toContain('Current published commit')
	expect(html).not.toContain('HEAD to publish')
	expect(html).not.toContain('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
	expect(html).toContain('Back to package')
	expect(html).not.toContain('data-testid="approve-package-publish"')
})

test('approve-publish for an already-published commit pin does not claim HEAD is up to date', async () => {
	const html = await renderToString(
		jsx(AccountPackageApprovePublishRoute, {
			payload: {
				...loaderData,
				pendingCommit: loaderData.publishedCommit,
				alreadyPublished: true,
				pendingIsDefaultHead: false,
				diff: { files: [], omittedCount: 0 },
			},
			username: 'kodykoala',
			kodyId: 'gmail-drafts',
		}),
		'/@kodykoala/gmail-drafts/approve-publish?commit=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
	)

	expect(html).toContain('This commit is already published at aaaaaaa')
	expect(html).toContain('Open Approve without a commit pin')
	expect(html).not.toContain('the public version is up to date')
	expect(html).not.toContain('No unpublished commit is waiting')
})

test('approve-publish holds Publish HEAD while checks run for an unlocked commit', async () => {
	const html = await renderToString(
		jsx(AccountPackageApprovePublishRoute, {
			payload: {
				...loaderData,
				package: { ...loaderData.package, lockedAt: null },
			},
			username: 'kodykoala',
			kodyId: 'gmail-drafts',
		}),
		approvePublishHref,
	)
	expect(html).toContain('data-testid="approve-publish-checks-running"')
	const actionIndex = html.indexOf('data-testid="approve-package-publish"')
	const publish = html.slice(html.lastIndexOf('<button', actionIndex))
	expect(publish.slice(0, publish.indexOf('>'))).toContain('disabled')
})

test('approve-publish lists each publish check failure for a commit that cannot publish', async () => {
	const failure =
		'Credential stamp publish gate (issue #3836 phase 1):\nsrc/index.ts uses |scope=package.'
	const html = await renderToString(
		jsx(PublishChecksPanel, {
			state: {
				status: 'failed',
				failedChecks: [{ kind: 'credentials', message: failure }],
			},
			locked: false,
		}),
		approvePublishHref,
	)
	expect(html).toContain('data-testid="approve-publish-checks-failed"')
	expect(html).toContain('Publish checks failed for this commit')
	expect(html).toContain('credentials')
	expect(html).toContain('Credential stamp publish gate')
})

test('protected merge-request checks explain when checks run and preserve real results', async () => {
	const mergeRequestsUrl = 'https://kody.test/merge-requests'
	const protectedRefusal = await renderToString(
		jsx(PublishChecksPanel, {
			state: {
				status: 'unavailable',
				error: `This package is protected. Push changes to a branch and open a merge request: ${mergeRequestsUrl}`,
			},
			locked: true,
		}),
		approvePublishHref,
	)
	expect(protectedRefusal).toContain(
		'data-testid="approve-publish-checks-protected"',
	)
	expect(protectedRefusal).toContain(
		'Checks run on the merge result when you merge.',
	)

	const realFailure = await renderToString(
		jsx(PublishChecksPanel, {
			state: {
				status: 'failed',
				failedChecks: [{ kind: 'credentials', message: 'Check failed.' }],
			},
			locked: true,
		}),
		approvePublishHref,
	)
	expect(realFailure).toContain('data-testid="approve-publish-checks-failed"')
	expect(realFailure).toContain('Check failed.')
})
