import { beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	loadOrgAppListData: vi.fn(),
	resolvePackageAppLinks: vi.fn(),
	loadPackageAppLastOpened: vi.fn(),
}))
vi.mock('#app/org-repositories-data.ts', () => ({
	loadOrgAppListData: mocks.loadOrgAppListData,
}))
vi.mock('#app/package-repo-actions.ts', () => ({
	resolvePackageAppLinks: mocks.resolvePackageAppLinks,
}))
vi.mock('#app/package-app-last-opened.ts', () => ({
	loadPackageAppLastOpened: mocks.loadPackageAppLastOpened,
}))

const { loadOrgAppsData, loadOrgOpenableAppsData } =
	await import('./org-apps-data.ts')

const env = { APP_DB: {} } as Env
const viewer = { userId: 'person-ada', username: 'ada' }
const user = { mcpUser: viewer } as never
const binding = {
	org: { id: 'org-acme', slug: 'acme' },
	role: 'member',
} as never

function pkg(kodyId: string, hasApp: boolean) {
	return { kodyId, name: kodyId, hasApp, appId: null as string | null }
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.loadOrgAppListData.mockResolvedValue({
		username: 'acme',
		namedAppIds: new Map(),
		executableApps: new Set(['newest-app', 'older-app']),
		apps: [
			pkg('newest-app', true),
			pkg('shared-app', true),
			pkg('older-app', true),
		],
	})
	mocks.loadPackageAppLastOpened.mockResolvedValue(new Map())
	mocks.resolvePackageAppLinks.mockImplementation(
		async ({ kodyId }: { kodyId: string }) => ({
			packageAppHref:
				kodyId === 'shared-app' ? null : `/@acme/packages/${kodyId}/open`,
			packageAppOriginHref: null,
		}),
	)
})

test('uses the visible apps and execute permissions from the same inventory read', async () => {
	const result = await loadOrgAppsData({ env, user, binding })
	expect(mocks.loadOrgAppListData).toHaveBeenCalledWith({
		env,
		user,
		binding,
	})
	expect(result).toEqual({
		username: 'acme',
		apps: [
			{
				...pkg('newest-app', true),
				appHref: '/@acme/packages/newest-app/open',
			},
			{ ...pkg('shared-app', true), appHref: null },
			{ ...pkg('older-app', true), appHref: '/@acme/packages/older-app/open' },
		],
	})
	expect(mocks.resolvePackageAppLinks).toHaveBeenCalledWith(
		expect.objectContaining({
			username: 'acme',
			kodyId: 'newest-app',
			viewerMayRun: true,
			ownerUserId: 'org-acme',
		}),
	)
})

test('the Overview list fills its limit with apps the viewer may open', async () => {
	const result = await loadOrgOpenableAppsData({
		env,
		user,
		binding,
		limit: 2,
	})
	expect(result.apps.map((app) => app.kodyId)).toEqual([
		'newest-app',
		'older-app',
	])
	expect(mocks.resolvePackageAppLinks).toHaveBeenCalledTimes(3)
})

test('the Overview list stops resolving links once it is full', async () => {
	const result = await loadOrgOpenableAppsData({
		env,
		user,
		binding,
		limit: 1,
	})
	expect(result.apps.map((app) => app.kodyId)).toEqual(['newest-app'])
	expect(mocks.resolvePackageAppLinks).toHaveBeenCalledTimes(1)
})

test('the Overview list puts apps the viewer opened first, newest open first', async () => {
	mocks.loadOrgAppListData.mockResolvedValue({
		username: 'acme',
		namedAppIds: new Map(),
		executableApps: new Set([
			'newest-app',
			'middle-app',
			'older-app',
			'oldest-app',
		]),
		apps: [
			pkg('newest-app', true),
			pkg('middle-app', true),
			pkg('older-app', true),
			pkg('oldest-app', true),
		],
	})
	mocks.loadPackageAppLastOpened.mockResolvedValue(
		new Map([
			['oldest-app', '2026-12-04T10:00:00.000Z'],
			['middle-app', '2026-12-04T12:00:00.000Z'],
		]),
	)
	const result = await loadOrgOpenableAppsData({
		env,
		user,
		binding,
		limit: 12,
	})
	expect(mocks.loadPackageAppLastOpened).toHaveBeenCalledWith(env.APP_DB, {
		orgId: 'org-acme',
		personId: 'person-ada',
	})
	expect(result.apps.map((app) => app.kodyId)).toEqual([
		'middle-app',
		'oldest-app',
		'newest-app',
		'older-app',
	])
})

test('opened apps the viewer can no longer see or open stay off the Overview list', async () => {
	mocks.loadPackageAppLastOpened.mockResolvedValue(
		new Map([
			['revoked-app', '2026-12-04T13:00:00.000Z'],
			['shared-app', '2026-12-04T12:00:00.000Z'],
			['older-app', '2026-12-04T11:00:00.000Z'],
		]),
	)
	const result = await loadOrgOpenableAppsData({
		env,
		user,
		binding,
		limit: 12,
	})
	expect(result.apps.map((app) => app.kodyId)).toEqual([
		'older-app',
		'newest-app',
	])
})

test('a package with named apps lists each app with its own link', async () => {
	mocks.loadOrgAppListData.mockResolvedValue({
		username: 'acme',
		executableApps: new Set(['newsletter']),
		namedAppIds: new Map([['newsletter', ['admin']]]),
		apps: [{ kodyId: 'newsletter', name: 'newsletter', hasApp: true }],
	})
	mocks.resolvePackageAppLinks.mockImplementation(
		async ({ kodyId, appId }: { kodyId: string; appId: string | null }) => ({
			packageAppHref: `/open/${kodyId}${appId ? `@${appId}` : ''}`,
			packageAppOriginHref: null,
		}),
	)
	const result = await loadOrgAppsData({ env, user, binding })
	expect(result.apps.map((app) => [app.name, app.appId, app.appHref])).toEqual([
		['newsletter', null, '/open/newsletter'],
		['newsletter (admin)', 'admin', '/open/newsletter@admin'],
	])
})
