import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'

const mockModule = vi.hoisted(() => {
	class MockAuthorizationError extends Error {}
	return {
		MockAuthorizationError,
		authorize: vi.fn(async (_context: unknown, _permission: string) => {}),
		getSavedPackageByIdInAnyOrg: vi.fn(),
		getPackageMergeRequestForPackage: vi.fn(),
		rejectPackageMergeRequest: vi.fn(),
		closePackageMergeRequest: vi.fn(),
	}
})

vi.mock('#worker/authorization/authorize.ts', () => ({
	AuthorizationError: mockModule.MockAuthorizationError,
	authorize: (context: unknown, permission: string) =>
		mockModule.authorize(context, permission),
	authorizeSurface: vi.fn(async () => undefined),
	packageResource: () => ({}),
}))
vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageByIdInAnyOrg: (...args: Array<unknown>) =>
		mockModule.getSavedPackageByIdInAnyOrg(...args),
}))
vi.mock('#worker/app/package-merge-requests.ts', () => ({
	closePackageMergeRequest: (...args: Array<unknown>) =>
		mockModule.closePackageMergeRequest(...args),
	getPackageMergeRequestForPackage: (...args: Array<unknown>) =>
		mockModule.getPackageMergeRequestForPackage(...args),
	rejectPackageMergeRequest: (...args: Array<unknown>) =>
		mockModule.rejectPackageMergeRequest(...args),
}))

const {
	packageMergeRequestCloseCapability,
	packageMergeRequestRejectCapability,
} = await import('./package-merge-requests.ts')

function context(userId: string) {
	return {
		env: { APP_DB: {} } as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored(userId),
				email: `${userId}@example.com`,
				displayName: userId,
			},
		}),
	}
}

beforeEach(() => {
	vi.clearAllMocks()
	mockModule.getSavedPackageByIdInAnyOrg.mockResolvedValue({
		id: 'pkg-1',
		userId: ownerIdFromStored('owner-1'),
	})
	mockModule.getPackageMergeRequestForPackage.mockResolvedValue({
		requestedByUserId: 'opener-1',
	})
	mockModule.authorize.mockImplementation(async (_context, permission) => {
		if (permission === 'package:publish') {
			throw new mockModule.MockAuthorizationError()
		}
	})
})

test('a write-only token cannot reject another opener request', async () => {
	await expect(
		packageMergeRequestRejectCapability.handler(
			{ package_id: 'pkg-1', request_id: 'mr-1' },
			context('actor-1'),
		),
	).rejects.toThrow('Package not found.')
	expect(mockModule.getPackageMergeRequestForPackage).toHaveBeenCalled()
	expect(mockModule.rejectPackageMergeRequest).not.toHaveBeenCalled()
})

test('a write-only token can close its own request', async () => {
	mockModule.getPackageMergeRequestForPackage.mockResolvedValue({
		requestedByUserId: 'actor-1',
	})
	await packageMergeRequestCloseCapability.handler(
		{ package_id: 'pkg-1', request_id: 'mr-1' },
		context('actor-1'),
	)
	expect(mockModule.closePackageMergeRequest).toHaveBeenCalled()
	expect(mockModule.authorize).not.toHaveBeenCalledWith(
		expect.anything(),
		'package:publish',
		expect.anything(),
	)
})
