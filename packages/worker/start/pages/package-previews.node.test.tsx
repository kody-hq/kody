import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { PackagePreviewsPage } from './package-previews.tsx'

vi.mock('#start/server/package-previews', () => ({
	managePackagePreview: vi.fn(),
}))
vi.mock('../components/package-repo-nav.tsx', () => ({
	PackageRepoTabPanel: ({ children }: { children: React.ReactNode }) =>
		children,
	renderPackageRepoChrome: () => null,
}))
vi.mock('../components/text-link.tsx', () => ({ TextLink: 'a' }))
vi.mock('../use-submitter-scope.ts', () => ({ useSubmitterScope: vi.fn() }))

function renderPreviews(unavailableReason: string | null) {
	const preview = {
		preview_id: 'preview',
		source_package_id: 'site',
		name: 'site',
		kind: 'static' as const,
		expires_at: '2026-12-18T22:57:00.000Z',
		url: 'https://example.test/',
		deployment_digest: null,
	}
	return renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			<PackagePreviewsPage
				queryKey={['previews']}
				data={{
					username: 'workspace',
					kodyId: 'site',
					isPrivate: true,
					isListed: false,
					viewerIsOwner: true,
					viewerCanManage: true,
					viewerCanManagePreviews: true,
					viewerCanSeeConnectedPeople: true,
					viewerCanManageAccess: true,
					openMergeRequestCount: 0,
					description: undefined,
					ownerProfilePublic: false,
					listingId: null,
					defaultBranch: null,
					unavailableReason,
					previews: [
						preview,
						{ ...preview, preview_id: 'ready', deployment_digest: 'digest' },
					],
				}}
			/>
		</QueryClientProvider>,
	)
}

test('preview rows label readiness and keep the expiry label with its UTC timestamp', () => {
	const html = renderPreviews(null)
	expect(html).toContain('>Upload pending</span>')
	expect(html).toContain('>Ready to review</span>')
	expect(
		html.match(/Expires <time[^>]*>Dec 18, 2026, 22:57 UTC<\/time>/g),
	).toHaveLength(2)
	expect(html).not.toContain('· Expires')
	expect(html.match(/>Open preview<\/a>/g)).toHaveLength(1)
})

test('an unsupported app shows the refusal instead of preview actions or upload guidance', () => {
	const reason = 'Full-stack package app previews are not supported yet.'
	const html = renderPreviews(reason)
	expect(html).toContain(reason)
	expect(html).not.toContain('Open preview')
	expect(html).not.toContain('Promote')
	expect(html).not.toContain('kody preview --from')
})
