import { expect, test, vi } from 'vitest'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import type { EffectivePermissions } from '#worker/authorization/authorize.ts'

const mocks = vi.hoisted(() => ({ access: null as unknown }))

vi.mock('#worker/authorization/authorize.ts', async (importOriginal) => ({
	...(await importOriginal<
		typeof import('#worker/authorization/authorize.ts')
	>()),
	computeEffectivePermissions: async () => mocks.access,
}))

const { orgContextAccess } = await import('./service.ts')

const contextPermissions: Array<OrgPermission> = [
	'execution_context:read',
	'execution_context:write',
	'execution_context:manage_access',
]

test('org authority over one context follows the profile scope, never a share', async () => {
	mocks.access = {
		orgId: 'org_acme',
		permissions: new Set(contextPermissions),
		isOwner: true,
		resourcePermissions: new Map(),
		credentialScopes: null,
		profileChain: {
			layers: [
				{
					name: 'agent',
					self: true,
					orgPermissions: new Set(),
					resourcePermissions: new Map([
						['execution_context:ctx_1', new Set(['execution_context:read'])],
					]),
				},
			],
		},
	} as unknown as EffectivePermissions
	const caller = {
		env: {} as Env,
		request: { org: { id: 'org_acme', slug: 'acme' } } as never,
	}
	const none = { reads: false, writes: false, managesAccess: false }

	await expect(orgContextAccess(caller, 'ctx_1')).resolves.toEqual({
		...none,
		reads: true,
	})
	await expect(orgContextAccess(caller, 'ctx_2')).resolves.toEqual(none)
	await expect(orgContextAccess(caller)).resolves.toEqual(none)

	// A Member's share on a context is not org authority over it.
	mocks.access = {
		orgId: 'org_acme',
		permissions: new Set(),
		isOwner: false,
		resourcePermissions: new Map([
			['execution_context:ctx_1', new Set(contextPermissions)],
		]),
		credentialScopes: null,
	} as unknown as EffectivePermissions
	await expect(orgContextAccess(caller, 'ctx_1')).resolves.toEqual(none)
})
