import { beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	loadOrgRepositoriesData: vi.fn(),
	resolvePackageAppLinks: vi.fn(),
}))
vi.mock('#app/org-repositories-data.ts', () => ({
	loadOrgRepositoriesData: mocks.loadOrgRepositoriesData,
}))
vi.mock('#app/package-repo-actions.ts', () => ({
	resolvePackageAppLinks: mocks.resolvePackageAppLinks,
}))

const { loadOrgAppsData } = await import('./org-apps-data.ts')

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
	mocks.loadOrgRepositoriesData.mockResolvedValue({
		profile: { username: 'acme' },
		packages: [
			pkg('newest-app', true),
			pkg('plain-repo', false),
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

test('lists only apps the viewer can see, with app grants, in updated order', async () => {
	const result = await loadOrgAppsData({ env, user, binding })
	expect(mocks.loadOrgRepositoriesData).toHaveBeenCalledWith({
		env,
		user,
		binding,
		query: '',
		includeAppGrants: true,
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
			viewer,
			ownerUserId: 'org-acme',
		}),
	)
})

test('a limit keeps the most recent apps and resolves links only for them', async () => {
	const result = await loadOrgAppsData({ env, user, binding, limit: 2 })
	expect(result.apps.map((app) => app.kodyId)).toEqual([
		'newest-app',
		'shared-app',
	])
	expect(mocks.resolvePackageAppLinks).toHaveBeenCalledTimes(2)
})
