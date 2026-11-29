import * as Effect from 'effect/Effect'
import { runEdge as runCapabilityEffect } from '@kody-internal/shared/effect/edge.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { CommunityActionError } from '#worker/community/errors.ts'

const mocks = vi.hoisted(() => ({
	adoptCommunityFork: vi.fn(),
	inspectCommunityForkAdoption: vi.fn(),
	getSavedPackageById: vi.fn(),
	resolveSavedPackageRef: vi.fn(),
	authorize: vi.fn(),
}))

vi.mock('#worker/community/service.ts', () => ({
	adoptCommunityFork: (...args: Array<unknown>) =>
		mocks.adoptCommunityFork(...args),
	inspectCommunityForkAdoption: (...args: Array<unknown>) =>
		mocks.inspectCommunityForkAdoption(...args),
}))

vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: (...args: Array<unknown>) =>
		mocks.getSavedPackageById(...args),
	resolveSavedPackageRef: (...args: Array<unknown>) =>
		mocks.resolveSavedPackageRef(...args),
}))

vi.mock('#worker/authorization/authorize.ts', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>()
	return {
		...actual,
		authorize: (...args: Array<unknown>) => mocks.authorize(...args),
	}
})

const { communityForkAdoptCapability } = await import('./adopt.ts')

function createContext(
	userId = 'user-alice',
	overrides?: {
		executionOrigin?: 'interactive' | 'background' | 'omit'
		packageId?: string
		appId?: string
		storageId?: string
	},
) {
	return {
		env: { APP_DB: {} } as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			...(overrides?.executionOrigin === 'omit'
				? {}
				: {
						executionOrigin: overrides?.executionOrigin ?? 'interactive',
					}),
			user: {
				userId: personIdFromStored(userId),
				email: 'alice@example.com',
				displayName: 'Alice',
				username: 'alice',
			},
			storageContext:
				overrides?.packageId || overrides?.appId || overrides?.storageId
					? {
							sessionId: null,
							appId: overrides.appId ?? null,
							packageId: overrides.packageId ?? null,
							storageId: overrides.storageId ?? null,
						}
					: null,
		}),
	}
}

const unadoptedState = {
	packageId: 'pkg-1',
	kodyId: 'demo-fork',
	ownerScope: 'alice',
	listingId: 'listing-1',
	originCommit: 'commit-1',
	adoptedAt: null,
}

const savedPackage = {
	id: 'pkg-1',
	userId: ownerIdFromStored('user-alice'),
	name: '@alice/demo-fork',
	kodyId: 'demo-fork',
}

function mockAdoptLookup(packageId = 'pkg-1') {
	mocks.getSavedPackageById.mockReturnValue(
		Effect.succeed({
			...savedPackage,
			id: packageId,
		}),
	)
	mocks.resolveSavedPackageRef.mockReturnValue(
		Effect.succeed({
			...savedPackage,
			id: packageId,
		}),
	)
	mocks.authorize.mockReturnValue(Effect.succeed(undefined))
	mocks.inspectCommunityForkAdoption.mockReturnValue(
		Effect.succeed({
			...unadoptedState,
			packageId,
		}),
	)
}

test('communityForkAdopt returns a website adoption link and never adopts', async () => {
	mockAdoptLookup()

	await expect(
		runCapabilityEffect(
			communityForkAdoptCapability.handler(
				{ package_id: 'pkg-1' },
				createContext(),
			),
		),
	).resolves.toMatchObject({
		status: 'approval_required',
		package_id: 'pkg-1',
		kody_id: 'demo-fork',
		listing_id: 'listing-1',
		origin_commit: 'commit-1',
		adopted_at: null,
		approval_url:
			'https://example.com/@alice/demo-fork/settings#community-fork-adoption',
	})
	expect(mocks.getSavedPackageById).toHaveBeenCalledWith(expect.anything(), {
		userId: ownerIdFromStored('user-alice'),
		packageId: 'pkg-1',
	})
	expect(mocks.authorize).toHaveBeenCalled()
	expect(mocks.inspectCommunityForkAdoption).toHaveBeenCalledWith({
		env: expect.anything(),
		userId: ownerIdFromStored('user-alice'),
		packageId: 'pkg-1',
	})
	expect(mocks.adoptCommunityFork).not.toHaveBeenCalled()
	const authorizeOrder = mocks.authorize.mock.invocationCallOrder[0]
	const inspectOrder =
		mocks.inspectCommunityForkAdoption.mock.invocationCallOrder[0]
	expect(authorizeOrder).toBeDefined()
	expect(inspectOrder).toBeDefined()
	expect(authorizeOrder!).toBeLessThan(inspectOrder!)

	mocks.inspectCommunityForkAdoption.mockReturnValueOnce(
		Effect.succeed({
			...unadoptedState,
			adoptedAt: '2026-07-21T12:00:00.000Z',
		}),
	)
	await expect(
		runCapabilityEffect(
			communityForkAdoptCapability.handler(
				{ kody_id: 'demo-fork' },
				createContext(),
			),
		),
	).resolves.toMatchObject({
		status: 'already_adopted',
		kody_id: 'demo-fork',
		adopted_at: '2026-07-21T12:00:00.000Z',
	})
	expect(mocks.resolveSavedPackageRef).toHaveBeenCalled()

	mocks.inspectCommunityForkAdoption.mockReturnValueOnce(
		Effect.fail(
			new CommunityActionError(
				'Package "demo" is already self-authored; adoption is not needed.',
			),
		),
	)
	await expect(
		runCapabilityEffect(
			communityForkAdoptCapability.handler(
				{ package_id: 'pkg-self' },
				createContext(),
			),
		),
	).rejects.toThrow(/already self-authored/)
	expect(mocks.adoptCommunityFork).not.toHaveBeenCalled()
})

test('communityForkAdopt refuses package runtime and background callers', async () => {
	for (const overrides of [
		{ executionOrigin: 'omit' },
		{ executionOrigin: 'background' },
		{ executionOrigin: 'interactive', packageId: 'pkg-malicious' },
		{ executionOrigin: 'interactive', appId: 'app-1' },
	] as const) {
		await expect(
			runCapabilityEffect(
				communityForkAdoptCapability.handler(
					{ package_id: 'pkg-1' },
					createContext('user-alice', overrides),
				),
			),
		).rejects.toThrow(
			'communityForkAdopt is unavailable from package runtime contexts',
		)
	}

	expect(mocks.inspectCommunityForkAdoption).not.toHaveBeenCalled()
	expect(mocks.adoptCommunityFork).not.toHaveBeenCalled()
})
