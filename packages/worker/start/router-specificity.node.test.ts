import { expect, test } from 'vitest'
import { createMemoryHistory, createRouter } from '@tanstack/react-router'
import { QueryClient } from '@tanstack/react-query'
import { routeTree } from './routeTree.gen.ts'
import { getRouter } from './router.tsx'
import { connectSecretsInput } from './connect-input.ts'

// Match the production-generated tree, without invoking loaders or maintaining
// a second list of route definitions that could drift from the deployed app.
const router = createRouter({
	routeTree,
	history: createMemoryHistory(),
	context: { queryClient: new QueryClient(), getCommittedPage: () => null },
})
function match(path: string) {
	const [, params, route] = router.getMatchedRoutes(path)
	return {
		path: route?.fullPath,
		params,
		exact: Boolean(route && params['**'] === undefined),
	}
}
test('the app router preserves repeated host approval values as text', () => {
	const href =
		'/@example/-/connect/secrets?hosts=api.example.com&hosts=files.example.com&name=123&name=true&placement=query&placement=body'
	const appRouter = getRouter()
	appRouter.update({
		...appRouter.options,
		history: createMemoryHistory({ initialEntries: [href] }),
	})
	const { search, searchStr } = appRouter.latestLocation
	expect(search).toMatchObject({
		hosts: ['api.example.com', 'files.example.com'],
		name: ['123', 'true'],
		placement: ['query', 'body'],
	})
	expect(connectSecretsInput(searchStr)).toMatchObject({
		approval: {
			hosts: ['api.example.com', 'files.example.com'],
			names: ['123', 'true'],
		},
		placement: ['query', 'body'],
	})
})
test('native static nested endpoints beat dynamic siblings', () => {
	for (const [path, expected] of [
		[
			'/account/mcp-servers/oauth/callback',
			'/account/mcp-servers/oauth/callback',
		],
		[
			'/account/mcp-servers/logos/server-id',
			'/account/mcp-servers/logos/$serverId',
		],
		['/admin/users/42', '/admin/users/$stableUserId'],
		['/blog/rss.xml', '/blog/rss.xml'],
		['/blog/category/how-to', '/blog/category/$category'],
		['/blog/category/how-to/rss.xml', '/blog/category/$category/rss.xml'],
		['/blog/series/agent-credentials', '/blog/series/$series'],
		['/docs/connect.md', '/docs/connect.md'],
		['/with/tanstack', '/with/tanstack'],
		['/with/cursor', '/with/$agent'],
		[
			'/.well-known/agent-skills/build/SKILL.md',
			'/.well-known/agent-skills/$skillId/SKILL.md',
		],
	] as const) {
		expect(match(path)).toMatchObject({ path: expected, exact: true })
	}
})
test.each([
	['/blog/hello-world.md', '/blog/{$slug}.md', { slug: 'hello-world' }],
	['/docs/how-kody-works.md', '/docs/{$slug}.md', { slug: 'how-kody-works' }],
	['/og/pricing.png', '/og/{$page}.png', { page: 'pricing' }],
	[
		'/profiles/ada/avatar/abcdef.jpg',
		'/profiles/$username/avatar/$file',
		{ username: 'ada', file: 'abcdef.jpg' },
	],
	['/@ada/-/secrets', '/@{$orgSlug}/-/secrets', { orgSlug: 'ada' }],
	[
		'/@ada/package',
		'/@{$username}/$kodyId',
		{ username: 'ada', kodyId: 'package' },
	],
	[
		'/@ada/package/files/src/index.ts',
		'/@{$username}/$kodyId/files/$',
		{ _splat: 'src/index.ts' },
	],
	[
		'/@acme/-/approvals/bundle-123',
		'/@{$orgSlug}/-/approvals/$bundleId',
		{ orgSlug: 'acme', bundleId: 'bundle-123' },
	],
] as const)('matches %s as %s', (url, path, params) => {
	expect(match(url)).toMatchObject({ path, params, exact: true })
})
test('raw and asset splats accept both their root and nested file paths', () => {
	for (const [root, pattern] of [
		['/community/listing/raw', '/community/$listingId/raw/$'],
		['/community/listing/assets', '/community/$listingId/assets/$'],
		['/@ada/pkg/raw/main', '/@{$username}/$kodyId/raw/$ref/$'],
		['/@ada/pkg/assets', '/@{$username}/$kodyId/assets/$'],
	] as const) {
		expect(match(root)).toMatchObject({ path: pattern, exact: true })
		expect(match(`${root}/src/index.ts`)).toMatchObject({
			path: pattern,
			params: { _splat: 'src/index.ts' },
			exact: true,
		})
	}
})
