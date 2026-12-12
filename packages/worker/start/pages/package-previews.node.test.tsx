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

test('preview rows label readiness and keep the expiry label with its UTC timestamp', () => {
	const preview = {
		preview_id: 'preview',
		source_package_id: 'site',
		name: 'site',
		kind: 'static' as const,
		expires_at: '2026-12-18T22:57:00.000Z',
		url: 'https://example.test/',
		deployment_digest: null,
	}
	const html = renderToStaticMarkup(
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
					previews: [
						preview,
						{ ...preview, preview_id: 'ready', deployment_digest: 'digest' },
					],
				}}
			/>
		</QueryClientProvider>,
	)

	expect(html).toContain('>Upload pending</span>')
	expect(html).toContain('>Ready to review</span>')
	expect(
		html.match(/Expires <time[^>]*>Dec 18, 2026, 22:57 UTC<\/time>/g),
	).toHaveLength(2)
	expect(html).not.toContain('· Expires')
	expect(html.match(/>Open preview<\/a>/g)).toHaveLength(1)
})
