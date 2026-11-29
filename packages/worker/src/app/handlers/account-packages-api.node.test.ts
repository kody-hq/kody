import * as Effect from 'effect/Effect'
import { expect, test, vi } from 'vitest'

const state = vi.hoisted(() => ({
	user: null as null | { mcpUser: { userId: string } },
	auth: { user: null as null | { accountDeleting?: boolean } },
	leaseWrite: vi.fn(async (write: () => Promise<Response>) => write()),
	lock: vi.fn(() =>
		Effect.tryPromise({
			try: async () => ({
				data: { ok: true, packageId: 'pkg-1' },
				status: 200,
			}),
			catch: (error) => error as never,
		}),
	),
}))

vi.mock('#app/authenticated-user.ts', () => ({
	readAuthenticatedAppUser: () =>
		Effect.tryPromise({
			try: async () => state.user,
			catch: (error) => error as never,
		}),
}))
vi.mock('#app/request-auth-cache.ts', () => ({
	loadResolvedRequestAuth: () =>
		Effect.tryPromise({
			try: async () => state.auth,
			catch: (error) => error as never,
		}),
}))
vi.mock('#worker/account/deletion-state.ts', () => ({
	withAccountWriteLease: (input: { write: () => Promise<Response> }) =>
		Effect.tryPromise({
			try: async () => state.leaseWrite(input.write),
			catch: (error) => error as never,
		}),
}))
vi.mock('#worker/orgs/personal-org-id.ts', () => ({
	personalOrgIdForPerson: () => 'stable-user-1',
}))
vi.mock('#app/account-packages-data.ts', () => ({
	loadAccountPackagesData: () =>
		Effect.tryPromise({
			try: async () => ({ ok: true, packages: [] }),
			catch: (error) => error as never,
		}),
}))
vi.mock('#app/account-package-publish-lock.ts', () => ({
	lockAccountPackage: state.lock,
	unlockAccountPackage: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
	approveAccountPackagePublish: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
}))
vi.mock('#app/account-package-visibility.ts', () => ({
	setAccountPackageVisibility: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
}))
vi.mock('#app/account-package-capability-approval.ts', () => ({
	setAccountPackageInternetVisible: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
	approveAccountPackageCapabilities: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
	approveAccountPackageCapabilitiesAndGoPublic: vi.fn<
		(...args: Array<any>) => any
	>(() => Effect.succeed(undefined)),
	approveAccountPackageCredentialNeeds: vi.fn<(...args: Array<any>) => any>(
		() => Effect.succeed(undefined),
	),
	approveAccountPackageWentPublic: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
}))
vi.mock('#app/account-package-delete.ts', () => ({
	deleteAccountPackage: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
}))
vi.mock('#app/account-package-adopt.ts', () => ({
	adoptAccountPackageFork: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
}))
vi.mock('#app/account-package-write-access.ts', () => ({
	loadWritableAccountSavedPackage: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
}))
vi.mock('#worker/community/service.ts', () => ({
	absorbCommunityForkUpstream: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
}))

const { createAccountPackagesApiHandler } =
	await import('./account-packages.ts')

test('unauthenticated POST /account/packages.json returns JSON 401', async () => {
	state.user = null
	const handler = createAccountPackagesApiHandler({} as Env)
	const response = await handler({
		request: new Request('https://example.com/account/packages.json', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{}',
		}),
	})
	expect(response.status).toBe(401)
	await expect(response.json()).resolves.toEqual({
		ok: false,
		error: 'Unauthorized.',
	})
})

test('authenticated lock action reaches the typed package operation', async () => {
	state.user = { mcpUser: { userId: 'person-1' } }
	state.auth = { user: { accountDeleting: false } }
	state.lock.mockClear()
	const handler = createAccountPackagesApiHandler({ APP_DB: {} } as Env)
	const response = await handler({
		request: new Request('https://example.com/account/packages.json', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ action: 'lock', packageId: 'pkg-1' }),
		}),
	})
	expect(response.status).toBe(200)
	await expect(response.json()).resolves.toEqual({
		ok: true,
		packageId: 'pkg-1',
	})
	expect(state.lock).toHaveBeenCalledWith(
		expect.objectContaining({ packageId: 'pkg-1' }),
	)
})
