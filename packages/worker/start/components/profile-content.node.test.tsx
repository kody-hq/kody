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

function renderProfile(isSelf: boolean) {
	return renderToStaticMarkup(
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
			visibility={isSelf ? 'private' : undefined}
			isSelf={isSelf}
		/>,
	)
}

test.each([false, true])(
	'profile filters and sort are named fields of one GET form (owner: %s)',
	(isSelf) => {
		const html = renderProfile(isSelf)
		const form = /<form\b[^>]*>/.exec(html)?.[0] ?? ''
		expect(form).toContain('method="get"')
		expect(form).toContain('role="search"')

		const names = Array.from(
			html.matchAll(/<select\b[^>]*\bname="([^"]+)"/g),
			([, name]) => name,
		)
		expect(names).toEqual(
			isSelf
				? ['visibility', 'package', 'listing', 'app', 'hidden', 'sort', 'dir']
				: ['package', 'listing', 'app', 'sort', 'dir'],
		)
		// Without scripts the selects need a submit button to apply.
		expect(html).toMatch(/<noscript>.*type="submit".*<\/noscript>/s)
		expect(html).toContain('value="unpublished"')
	},
)

test('the link that clears filters keeps the search and is nofollow', () => {
	const html = renderProfile(true)
	const clear = /<a\b[^>]*>Clear all<\/a>/.exec(html)?.[0] ?? ''
	expect(clear).toContain('rel="nofollow"')
	expect(clear).toContain('q=example')
	expect(clear).not.toContain('visibility=')
})
