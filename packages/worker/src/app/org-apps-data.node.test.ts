import { beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	loadOrgAppListData: vi.fn(),
	resolvePackageAppLinks: vi.fn(),
}))
vi.mock('#app/org-repositories-data.ts', () => ({
	loadOrgAppListData: mocks.loadOrgAppListData,
}))
vi.mock('#app/package-repo-actions.ts', () => ({
	resolvePackageAppLinks: mocks.resolvePackageAppLinks,
}))

const { loadOrgAppsData, loadOrgOpenableAppsData } =
	await import('./org-apps-data.ts')

const env = {} as Env
const viewer = { userId: 'person-ada', username: 'ada' }
const user = { mcpUser: viewer } as never
const binding = {
	org: { id: 'org-acme', slug: 'acme' },
	role: 'member',
} as never

function pkg(kodyId: string, hasApp: boolean) {
	return { kodyId, name: kodyId, hasApp }
}

beforeEach(() => {
	vi.clearAllMocks()
	mocks.loadOrgAppListData.mockResolvedValue({
		username: 'acme',
		executableApps: new Set(['newest-app', 'older-app']),
		apps: [
			pkg('newest-app', true),
			pkg('shared-app', true),
			pkg('older-app', true),
		],
	})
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
	const result = await loadOrgOpenableAppsData({ env, user, binding, limit: 2 })
	expect(result.apps.map((app) => app.kodyId)).toEqual([
		'newest-app',
		'older-app',
	])
	expect(mocks.resolvePackageAppLinks).toHaveBeenCalledTimes(3)
})

test('the Overview list stops resolving links once it is full', async () => {
	const result = await loadOrgOpenableAppsData({ env, user, binding, limit: 1 })
	expect(result.apps.map((app) => app.kodyId)).toEqual(['newest-app'])
	expect(mocks.resolvePackageAppLinks).toHaveBeenCalledTimes(1)
})
