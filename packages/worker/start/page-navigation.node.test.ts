import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { expect, test } from 'vitest'
import {
	createRouter,
	createMemoryHistory,
	createRootRoute,
	createRoute,
	RouterContextProvider,
	Match,
	Outlet,
	useRouteContext,
} from '@tanstack/react-router'
import { QueryClient } from '@tanstack/react-query'
import {
	adminNavItems,
	accountRailGroups,
	workspaceRailGroups,
} from '#client/routes/account-rail.ts'
import { linkNavigation } from './link-navigation.ts'
import { routeTree } from './routeTree.gen.ts'
import { isSectionRoot, pageNavigationForMatches } from './page-navigation.ts'
const router = createRouter({
	routeTree,
	history: createMemoryHistory(),
	context: { queryClient: new QueryClient(), getCommittedPage: () => null },
})
function resolve(path: string, search?: Record<string, unknown>) {
	const [routes, params] = router.getMatchedRoutes(path)
	return pageNavigationForMatches(
		routes.map((route) => ({
			staticData: route.options.staticData ?? {},
			params,
			search,
		})),
	)
}
test('every workspace page has a link or a parent in the visible navigation', () => {
	const pages = [true, false].flatMap((personal) =>
		workspaceRailGroups({
			orgSlug: 'acme',
			personal,
			role: 'owner',
			chat: true,
			files: true,
		})
			.flatMap((group) => group.items)
			.flatMap((item) => [item, ...(item.tabs ?? [])]),
	)
	const paths = new Set(pages.map((page) => page.href))
	const sections = new Set(pages.map((page) => page.id))
	const prefix = '/@{$orgSlug}/-/'
	const redirects = new Set([
		'overview',
		'connections',
		'mcp-servers',
		'packages',
		'secrets',
	])
	for (const route of Object.values(router.routesById)) {
		if (!route.fullPath.startsWith(prefix)) continue
		const section = route.fullPath
			.slice(prefix.length)
			.replace('/{-$workflowId}', '')
		if (!section.includes('/') && !redirects.has(section)) {
			expect(paths).toContain('/@acme/-/' + section)
		}
		const nav = route.options.staticData?.navigation
		if (!nav || redirects.has(section) || section.startsWith('dev-mockups/'))
			continue
		expect(sections).toContain(nav.item)
	}
	for (const page of pages) {
		if (page.id !== 'public-profile')
			expect(resolve(page.href)).toMatchObject({
				rail: 'workspace',
				item: page.id,
			})
	}
})

test('each admin screen is linked by the admin menu or belongs to one of its sections', () => {
	for (const page of adminNavItems) {
		if (page.id === 'insights') {
			expect(page.href).toBe('/@kody-ops/packages/admin-insights/open')
			expect(linkNavigation(router, page.href).reloadDocument).toBe(true)
			continue
		}
		expect(resolve(page.href)).toMatchObject({
			rail: 'admin',
			item: page.id,
		})
	}
	for (const route of Object.values(router.routesById)) {
		const nav = route.options.staticData?.navigation
		if (nav?.rail === 'admin')
			expect(adminNavItems.map((page) => page.id)).toContain(nav.item)
	}
})

test('personal settings and their detail pages have an account navigation entry', () => {
	const account = accountRailGroups({ chat: true }).flatMap(
		(group) => group.items,
	)
	expect(
		accountRailGroups({ chat: false }).flatMap((group) =>
			group.items.map((page) => page.href),
		),
	).not.toContain('/account/chat')
	for (const page of account)
		expect(resolve(page.href)).toMatchObject({
			rail: 'account',
			item: page.id,
		})
	for (const route of Object.values(router.routesById)) {
		const nav = route.options.staticData?.navigation
		if (nav?.rail === 'account')
			expect(account.map((page) => page.id)).toContain(nav.item)
	}
})

test.each([
	['/@acme/-/home', 'workspace', 'home', 'acme'],
	['/@acme/-/library', 'workspace', 'library', 'acme'],
	['/account', 'account', 'profile', null],
	['/@acme/-/credentials/key', 'workspace', 'credentials', 'acme'],
	['/@acme/-/secrets/user/key', 'workspace', 'credentials', 'acme'],
	[
		'/@acme/-/secret-providers/approve',
		'workspace',
		'secret-providers',
		'acme',
	],
	['/account/passkeys', 'account', 'security', null],
	['/account/two-factor', 'account', 'security', null],
	['/account/connected-apps', 'account', 'connected-apps', null],
	['/account/mcp-oauth-clients', 'workspace', 'agents', null],
	['/@acme/-/integrations/apps/google', 'workspace', 'integrations', 'acme'],
	[
		'/@acme/-/integrations/built-in/google',
		'workspace',
		'integrations',
		'acme',
	],
	['/@acme/-/mcp-servers/server/authorize', 'workspace', 'credentials', 'acme'],
	['/@acme/-/workflows/run', 'workspace', 'workflows', 'acme'],
	['/@acme/-/waiting', 'workspace', 'waiting', 'acme'],
	['/@acme/-/approvals/bundle', 'workspace', 'waiting', 'acme'],
	['/@acme/-/grants', 'workspace', 'grants', 'acme'],
	['/@acme/-/credits', 'workspace', 'credits', 'acme'],
	['/admin/users/person', 'admin', 'users', null],
	['/admin/orgs/blue-team', 'admin', 'orgs', 'blue-team'],
	[
		'/admin/platform-integrations/google',
		'admin',
		'platform-integrations',
		null,
	],
] as const)(
	'native selection for %s owns rail, item, and workspace',
	(path, rail, item, orgSlug) => {
		expect(resolve(path)).toMatchObject({ rail, item, orgSlug })
	},
)
test('workflow list and detail share a route while retaining separate workspace destinations', () => {
	const [list] = router.getMatchedRoutes('/@acme/-/workflows')
	const [detail] = router.getMatchedRoutes('/@acme/-/workflows/run')
	expect(list.at(-1)?.id).toBe(detail.at(-1)?.id)
	expect(resolve('/@acme/-/workflows')?.workspaceSwitch).toEqual({
		section: 'workflows',
		rest: undefined,
	})
	expect(resolve('/@acme/-/workflows/run')?.workspaceSwitch).toEqual({
		section: 'workflows',
		rest: 'run',
	})
})
test('workspace mockups highlight the rail item named by ?rail=', () => {
	expect(resolve('/@acme/-/dev-mockups/x', { rail: 'settings' })).toMatchObject(
		{ rail: 'workspace', item: 'settings', orgSlug: 'acme' },
	)
	expect(resolve('/@acme/-/dev-mockups/x')).toMatchObject({ item: 'overview' })
	expect(resolve('/@acme/-/dev-mockups/x', { rail: 'nope' })).toMatchObject({
		item: 'overview',
	})
	expect(resolve('/@acme/-/settings', { rail: 'files' })).toMatchObject({
		item: 'settings',
	})
})
test('retained page reads its own route context while destination loader is pending', async () => {
	let release: () => void = () => {}
	let started: () => void = () => {}
	const waiting = new Promise<void>((resolve) => {
		release = resolve
	})
	const entered = new Promise<void>((resolve) => {
		started = resolve
	})
	const root = createRootRoute({
		beforeLoad: ({ matches }) => ({
			pageNavigation: pageNavigationForMatches(matches),
		}),
		component: () => createElement(Outlet),
	})
	function Page() {
		const context = useRouteContext({ strict: false })
		return createElement(
			'p',
			null,
			context.pageNavigation?.rail + ':' + context.pageNavigation?.item,
		)
	}
	const jobs = createRoute({
		getParentRoute: () => root,
		path: '/jobs',
		staticData: { navigation: { rail: 'workspace', item: 'jobs' } },
		component: Page,
	})
	const security = createRoute({
		getParentRoute: () => root,
		path: '/security',
		staticData: { navigation: { rail: 'account', item: 'security' } },
		loader: async () => {
			started()
			await waiting
			return null
		},
		component: Page,
	})
	const pendingRouter = createRouter({
		routeTree: root.addChildren([jobs, security]),
		history: createMemoryHistory({ initialEntries: ['/jobs'] }),
		origin: 'https://kody.test',
		isServer: false,
		defaultPendingMs: 60_000,
	})
	await pendingRouter.load()
	// Snapshot the real match tree without mounting the browser transition adapter.
	// Its layout-effect acknowledgment cannot run in renderToString.
	const render = () =>
		renderToString(
			createElement(
				RouterContextProvider,
				{ router: pendingRouter } as Parameters<
					typeof RouterContextProvider
				>[0],
				createElement(Match, { routeId: root.id }),
			),
		)
	expect(render()).toContain('workspace:jobs')
	const navigation = pendingRouter.navigate({ to: '/security' } as never)
	await entered
	expect(pendingRouter.latestLocation.pathname).toBe('/security')
	expect(render()).toContain('workspace:jobs')
	release()
	await navigation
	expect(render()).toContain('account:security')
})
test('profile identity stays distinct from an explicitly scoped workspace', () => {
	expect(resolve('/@acme')).toEqual({
		rail: 'workspace',
		item: 'public-profile',
		orgSlug: null,
		profileSlug: 'acme',
	})
	expect(resolve('/@acme/pkg/approve-publish')).toEqual({
		rail: 'workspace',
		item: 'packages',
		orgSlug: null,
		profileSlug: 'acme',
	})
	expect(resolve('/admin')).toEqual({
		rail: 'admin',
		item: 'users',
		orgSlug: null,
	})
	expect(resolve('/missing-page')).toBeUndefined()
})

test.each([
	['/@acme', undefined],
	['/@acme/-/secrets/user/token', { section: 'secrets', rest: 'user/token' }],
	['/@acme/-/credentials/token', { section: 'credentials', rest: 'token' }],
	[
		'/@acme/-/integrations/apps/google',
		{ section: 'integrations', rest: 'apps/google' },
	],
	[
		'/@acme/-/integrations/built-in/google',
		{ section: 'integrations', rest: 'built-in/google' },
	],
	[
		'/@acme/-/mcp-servers/server/authorize',
		{ section: 'mcp-servers', rest: 'server/authorize' },
	],
	['/@acme/-/secrets/new', { section: 'secrets', rest: 'new' }],
	['/@acme/-/billing/success', { section: 'billing', rest: undefined }],
	['/@acme/-/overview', { section: 'home', rest: undefined }],
])(
	'native switch destination preserves the matched family and suffix: %s',
	(path, target) => {
		expect(resolve(path)?.workspaceSwitch).toEqual(target)
	},
)

test('switch suffix encodes matched identifiers as single path segments', () => {
	const navigation = pageNavigationForMatches([
		{
			staticData: {
				navigation: { rail: 'workspace', item: 'credentials' },
				workspaceSwitch: {
					section: 'secrets',
					suffix: ['user', { param: 'secretName' }],
				},
			},
			params: { orgSlug: 'acme', secretName: 'literal%2F/part' },
		},
	])
	expect(navigation?.workspaceSwitch).toEqual({
		section: 'secrets',
		rest: 'user/literal%252F%2Fpart',
	})
})

test('a section page is a root screen and a page opened from it is not', () => {
	expect(
		[
			'/account',
			'/account/billing',
			'/account/packages/',
			'/@acme/-/jobs',
			'/@acme',
			'/admin/users',
		].map(isSectionRoot),
	).toEqual([true, true, true, true, true, true])
	expect(
		[
			'/account/packages/pkg_1',
			'/@acme/-/jobs/123',
			'/@acme/-/secrets/new',
			'/@acme/package',
			'/@acme/package/files',
			'/admin/users/u_1',
		].map(isSectionRoot),
	).toEqual([false, false, false, false, false, false])
})
