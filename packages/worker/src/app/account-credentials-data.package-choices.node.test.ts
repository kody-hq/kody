import { expect, test, vi } from 'vitest'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'

const mocks = vi.hoisted(() => ({
	visible: new Set<string>(),
}))

vi.mock('#worker/package-registry/repo.ts', () => ({
	listSavedPackagesByIds: async () => [],
	listSavedPackagesByUserId: async () => [
		{ id: 'pkg_open', kodyId: '@acme/open', name: 'open', userId: 'org_acme' },
		{
			id: 'pkg_private',
			kodyId: '@acme/private',
			name: 'private',
			userId: 'org_acme',
		},
	],
}))
vi.mock('#worker/authorization/authorize.ts', () => ({
	computeEffectivePermissions: async () => ({}),
	packageResource: (pkg: { id: string }) => ({ type: 'package', id: pkg.id }),
	canSeeResource: (_access: unknown, resource: { id: string }) =>
		mocks.visible.has(resource.id),
}))

const { loadCredentialPackageChoices } =
	await import('./account-credentials-data.ts')

const user = {
	request: { org: { id: 'org_acme' } },
	mcpUser: { userId: 'u_member' },
} as unknown as AuthenticatedAppUser

test('package choices omit packages the caller cannot see', async () => {
	mocks.visible = new Set(['pkg_open'])
	await expect(
		loadCredentialPackageChoices({ env: {} as Env, user }),
	).resolves.toEqual([{ id: 'pkg_open', kodyId: '@acme/open', name: 'open' }])

	mocks.visible = new Set(['pkg_open', 'pkg_private'])
	const all = await loadCredentialPackageChoices({ env: {} as Env, user })
	expect(all.map((pkg) => pkg.id)).toEqual(['pkg_open', 'pkg_private'])
})
