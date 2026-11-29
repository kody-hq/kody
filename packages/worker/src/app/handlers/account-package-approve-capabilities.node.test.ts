import * as Effect from 'effect/Effect'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'

const mockModule = vi.hoisted(() => ({
	getSavedPackageByIdInAnyOrg: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
	loadAccountPackageApproveCapabilitiesData: vi.fn<
		(...args: Array<any>) => any
	>(() => Effect.succeed(undefined)),
	loadPackagePage: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
	readAuthenticatedAppUser: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),

	requireAuthenticatedPageUser: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
}))

vi.mock('#app/account-package-capability-approval.ts', () => ({
	loadAccountPackageApproveCapabilitiesData: (...args: Array<unknown>) =>
		mockModule.loadAccountPackageApproveCapabilitiesData(...args),
}))
vi.mock('#app/package-page.ts', () => ({
	loadPackagePage: (...args: Array<unknown>) =>
		mockModule.loadPackagePage(...args),
}))
vi.mock('#app/authenticated-user.ts', () => ({
	readAuthenticatedAppUser: (...args: Array<unknown>) =>
		mockModule.readAuthenticatedAppUser(...args),
}))
vi.mock('#app/page-auth.ts', () => ({
	requireAuthenticatedPageUser: (...args: Array<unknown>) =>
		mockModule.requireAuthenticatedPageUser(...args),
}))
vi.mock('#app/package-viewer-access.ts', () => ({
	viewerCanManageSavedPackage: vi.fn(() =>
		Effect.tryPromise({
			try: async () => true,
			catch: (error) => error as never,
		}),
	),
	viewerCanReadSavedPackage: vi.fn(() =>
		Effect.tryPromise({
			try: async () => true,
			catch: (error) => error as never,
		}),
	),
}))

vi.mock('#worker/orgs/repo.ts', () => ({
	loadOrgBindingForOrg: vi.fn(() =>
		Effect.tryPromise({
			try: async () => ({
				org: { id: ownerIdFromStored('user-1'), slug: 'kentcdodds' },
				role: 'owner' as const,
			}),
			catch: (error) => error as never,
		}),
	),
}))

vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageByIdInAnyOrg: (...args: Array<unknown>) =>
		mockModule.getSavedPackageByIdInAnyOrg(...args),
}))

const { loadCapabilityReview } =
	await import('../../../start/server/package-capability-review.ts')
const { loadAccountPackageAlias } =
	await import('../../../start/server/package-alias.ts')

const native = vi.hoisted(() => ({
	env: {} as Env,
	request: new Request('https://example.com/login'),
	setResponseHeader: vi.fn(),
}))
vi.mock('@tanstack/react-start', () => ({
	createServerOnlyFn: <T>(fn: T) => fn,
	createServerFn: () => {
		let validate = (data: unknown) => data
		const builder = {
			validator: (fn: typeof validate) => {
				validate = fn
				return builder
			},
			handler:
				(fn: (input: { data: unknown }) => unknown) =>
				(input: { data: unknown }) =>
					fn({ data: validate(input.data) }),
		}
		return builder
	},
}))
vi.mock('cloudflare:workers', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	get env() {
		return native.env
	},
}))
vi.mock('@tanstack/react-start/server', () => ({
	getRequest: () => native.request,
	setResponseHeader: native.setResponseHeader,
}))
vi.mock('#app/env.ts', () => ({ getEnv: () => native.env }))

const user = {
	username: 'kentcdodds',
	email: 'kent@example.com',
	mcpUser: { userId: ownerIdFromStored('user-1') },
}

test('legacy package approval links redirect and the canonical owner URL renders', async () => {
	mockModule.requireAuthenticatedPageUser.mockReturnValue(Effect.succeed(user))
	mockModule.getSavedPackageByIdInAnyOrg.mockReturnValue(
		Effect.succeed({
			id: 'pkg-1',
			userId: ownerIdFromStored('user-1'),
			kodyId: 'github-triage',
		}),
	)
	native.env = {
		APP_DB: {},
		COOKIE_SECRET: 'test-cookie-secret-0123456789abcdef0123456789',
	} as Env
	await expect(
		loadAccountPackageAlias({
			data: {
				packageId: 'pkg-1',
				approval: 'capabilities',
				search: '?commit=abc1234',
			},
		}),
	).rejects.toMatchObject({
		status: 302,
		options: {
			href: '/@kentcdodds/github-triage/approve-capabilities?commit=abc1234',
		},
	})

	const ownerPackage = {
		id: 'pkg-1',
		kodyId: 'github-triage',
		name: '@kentcdodds/github-triage',
	}
	const requestApproval = () =>
		loadCapabilityReview({
			data: {
				username: 'kentcdodds',
				kodyId: 'github-triage',
				search: '?fingerprint=abc1234',
			},
		})
	mockModule.loadAccountPackageApproveCapabilitiesData.mockReturnValue(
		Effect.succeed({
			ok: true,
			package: ownerPackage,
		}),
	)

	mockModule.loadPackagePage.mockReturnValue(
		Effect.succeed({
			kind: 'page',
			viewerIsOwner: true,
			viewerCanManage: false,
			ownerPackage,
		}),
	)
	await expect(requestApproval()).rejects.toMatchObject({ isNotFound: true })
	expect(
		mockModule.loadAccountPackageApproveCapabilitiesData,
	).not.toHaveBeenCalled()

	mockModule.loadPackagePage.mockReturnValue(
		Effect.succeed({
			kind: 'page',
			viewerIsOwner: true,
			viewerCanManage: true,
			ownerPackage,
		}),
	)
	const canonical = await requestApproval()
	expect(canonical.payload.ok).toBe(true)
	expect(mockModule.requireAuthenticatedPageUser).toHaveBeenLastCalledWith(
		native.request,
		native.env,
		{
			redirectTo:
				'/@kentcdodds/github-triage/approve-capabilities?fingerprint=abc1234',
		},
	)
	expect(mockModule.loadPackagePage.mock.lastCall?.[0].request).toBe(
		native.request,
	)
	expect(
		mockModule.loadAccountPackageApproveCapabilitiesData.mock.lastCall?.[0]
			.request,
	).toBe(native.request)
	expect(native.setResponseHeader).toHaveBeenCalledWith(
		'Cache-Control',
		'private, no-store',
	)
	expect(
		mockModule.loadAccountPackageApproveCapabilitiesData,
	).toHaveBeenCalledWith({
		env: expect.any(Object),
		request: expect.any(Request),
		user,
		packageId: 'pkg-1',
	})
})

test('capability review preserves the review fingerprint across a canonical rename', async () => {
	mockModule.requireAuthenticatedPageUser.mockReturnValue(Effect.succeed(user))
	mockModule.loadPackagePage.mockReturnValue(
		Effect.succeed({
			kind: 'redirect',
			to: '/@team/new-name',
		}),
	)
	await expect(
		loadCapabilityReview({
			data: {
				username: 'team',
				kodyId: 'old-name',
				search: '?fingerprint=reviewed&from=settings',
			},
		}),
	).rejects.toMatchObject({
		status: 302,
		options: {
			href: 'https://example.com/@team/new-name/approve-capabilities?fingerprint=reviewed&from=settings',
		},
	})
	expect(native.setResponseHeader).toHaveBeenCalledWith(
		'Cache-Control',
		'private, no-store',
	)
})
