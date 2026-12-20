import type { ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { ProfileContent } from './profile-content.tsx'

vi.mock('@tanstack/react-query', () => ({
	useQueries: () => [],
}))
vi.mock('#start/server/org-management', () => ({
	loadOrgRepositoryCounts: vi.fn(),
}))
vi.mock('./site-link.tsx', () => ({
	SiteLink: ({
		children,
		resetScroll: _resetScroll,
		...props
	}: ComponentProps<'a'> & { resetScroll?: boolean }) => (
		<a {...props}>{children}</a>
	),
}))

test.each([false, true])(
	'profile facet and sort links are nofollow (owner: %s)',
	(isSelf) => {
		const html = renderToStaticMarkup(
			<ProfileContent
				profile={{
					username: 'owner',
					displayName: 'Owner',
					bio: null,
					avatarUrl: null,
					visibility: 'public',
					joinedAt: '2026-01-01T00:00:00Z',
					publicPackageCount: 0,
					listingCount: 0,
				}}
				packages={[]}
				activity={null}
				query="example"
				isSelf={isSelf}
			/>,
		)
		const controls = Array.from(
			html.matchAll(/<nav\b[^>]*>(.*?)<\/nav>/g),
			([, markup]) => markup,
		)
		expect(controls).toHaveLength(isSelf ? 7 : 5)
		for (const control of controls) {
			const anchors = control!.match(/<a\b[^>]*>/g) ?? []
			expect(anchors.length).toBeGreaterThan(0)
			expect(anchors.every((anchor) => anchor.includes('rel="nofollow"'))).toBe(
				true,
			)
		}
		expect(html).toContain('listing=unpublished')
	},
)
