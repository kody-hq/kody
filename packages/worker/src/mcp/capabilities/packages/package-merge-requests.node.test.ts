import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'

const mockModule = vi.hoisted(() => {
	class MockAuthorizationError extends Error {}
	return {
		MockAuthorizationError,
		authorize: vi.fn(async (_context: unknown, _permission: string) => {}),
		getPackageMergeRequestForPackage: vi.fn(),
		listPackageMergeRequestsForPackage: vi.fn(),
		mergePackageMergeRequest: vi.fn(),
		openPackageMergeRequest: vi.fn(),
		packageBranchList: vi.fn(),
		rejectPackageMergeRequest: vi.fn(),
		closePackageMergeRequest: vi.fn(),
		updatePackageMergeRequest: vi.fn(),
	}
})

vi.mock('#worker/authorization/authorize.ts', () => ({
	AuthorizationError: mockModule.MockAuthorizationError,
	authorize: (context: unknown, permission: string) =>
		mockModule.authorize(context, permission),
	authorizeSurface: vi.fn(async () => undefined),
	packageResource: () => ({}),
}))
vi.mock('#worker/package-capabilities/package-merge-requests.ts', () => ({
	closePackageMergeRequest: (...args: Array<unknown>) =>
		mockModule.closePackageMergeRequest(...args),
	getPackageMergeRequestForPackage: (...args: Array<unknown>) =>
		mockModule.getPackageMergeRequestForPackage(...args),
	listPackageMergeRequestsForPackage:
		mockModule.listPackageMergeRequestsForPackage,
	mergePackageMergeRequest: mockModule.mergePackageMergeRequest,
	openPackageMergeRequest: mockModule.openPackageMergeRequest,
	packageBranchList: mockModule.packageBranchList,
	rejectPackageMergeRequest: (...args: Array<unknown>) =>
		mockModule.rejectPackageMergeRequest(...args),
	updatePackageMergeRequest: mockModule.updatePackageMergeRequest,
}))

const {
	packageBranchListCapability,
	packageMergeRequestCloseCapability,
	packageMergeRequestGetCapability,
	packageMergeRequestListCapability,
	packageMergeRequestMergeCapability,
	packageMergeRequestOpenCapability,
	packageMergeRequestRejectCapability,
	packageMergeRequestUpdateCapability,
} = await import('./package-merge-requests.ts')

let sqlite: DatabaseSync
const ownerId = ownerIdFromStored('owner-1')
const packageName = '@owner/leaf'

function context(userId: string, orgId = ownerId) {
	return {
		env: { APP_DB: createD1FromSqlite(sqlite) } as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			orgBinding: { org: { id: orgId, slug: 'owner' }, role: 'member' },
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
	sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(
		sqlite,
		new URL('../../../../migrations/', import.meta.url),
	)
	sqlite
		.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description,
			tags_json, source_id, has_app, hidden, is_private, created_at, updated_at)
		VALUES ('pkg-1', ?, ?, 'leaf', '', '[]', 'source-1', 0, 0, 1, '', '')`,
		)
		.run(ownerId, packageName)
	mockModule.getPackageMergeRequestForPackage.mockResolvedValue({
		requestedByUserId: 'opener-1',
	})
	mockModule.authorize.mockImplementation(async (_context, permission) => {
		if (permission === 'package:publish') {
			throw new mockModule.MockAuthorizationError()
		}
	})
})

afterEach(() => sqlite.close())

test.each([packageName, 'pkg-1'])(
	'list and show resolve %s to the saved package ID',
	async (ref) => {
		const ctx = context('owner-1')
		await packageMergeRequestListCapability.handler({ package_id: ref }, ctx)
		await packageMergeRequestGetCapability.handler(
			{ package_id: ref, request_id: 'mr-1' },
			ctx,
		)
		expect(mockModule.listPackageMergeRequestsForPackage).toHaveBeenCalledWith(
			expect.objectContaining({ packageId: 'pkg-1', ownerUserId: ownerId }),
		)
		expect(mockModule.getPackageMergeRequestForPackage).toHaveBeenCalledWith(
			expect.objectContaining({
				packageId: 'pkg-1',
				ownerUserId: ownerId,
				requestId: 'mr-1',
			}),
		)
	},
)

test.each([packageName, 'pkg-1'])(
	'list and show hide %s when package read is denied',
	async (ref) => {
		mockModule.authorize.mockRejectedValueOnce(
			new mockModule.MockAuthorizationError(),
		)
		mockModule.authorize.mockRejectedValueOnce(
			new mockModule.MockAuthorizationError(),
		)
		const ctx = context('actor-1')
		await expect(
			packageMergeRequestListCapability.handler({ package_id: ref }, ctx),
		).rejects.toThrow('Package not found.')
		await expect(
			packageMergeRequestGetCapability.handler(
				{ package_id: ref, request_id: 'mr-1' },
				ctx,
			),
		).rejects.toThrow('Package not found.')
		expect(mockModule.listPackageMergeRequestsForPackage).not.toHaveBeenCalled()
		expect(mockModule.getPackageMergeRequestForPackage).not.toHaveBeenCalled()
	},
)

test('a scoped name is looked up in the bound org and an ID still reaches package authorization', async () => {
	const ctx = context('actor-1', ownerIdFromStored('other-org'))
	await expect(
		packageMergeRequestListCapability.handler({ package_id: packageName }, ctx),
	).rejects.toThrow('Package not found.')
	expect(mockModule.authorize).not.toHaveBeenCalled()
	mockModule.authorize.mockRejectedValueOnce(
		new mockModule.MockAuthorizationError(),
	)
	await expect(
		packageMergeRequestListCapability.handler({ package_id: 'pkg-1' }, ctx),
	).rejects.toThrow('Package not found.')
	expect(mockModule.authorize).toHaveBeenCalledOnce()
	expect(mockModule.listPackageMergeRequestsForPackage).not.toHaveBeenCalled()
})

test('branch list and merge request writes use the saved ID for a scoped name', async () => {
	mockModule.authorize.mockResolvedValue(undefined)
	const ctx = context('owner-1')
	const pkg = { package_id: packageName }
	const request = { ...pkg, request_id: 'mr-1' }
	await packageBranchListCapability.handler(pkg, ctx)
	await packageMergeRequestOpenCapability.handler(
		{ ...pkg, branch: 'feature', title: 'Feature' },
		ctx,
	)
	await packageMergeRequestUpdateCapability.handler(
		{ ...request, title: 'Updated', description: '' },
		ctx,
	)
	await packageMergeRequestMergeCapability.handler(
		{ ...request, expected_head_commit: 'head', expected_base_commit: 'base' },
		ctx,
	)
	await packageMergeRequestRejectCapability.handler(request, ctx)
	await packageMergeRequestCloseCapability.handler(request, ctx)
	for (const operation of [
		mockModule.packageBranchList,
		mockModule.openPackageMergeRequest,
		mockModule.updatePackageMergeRequest,
		mockModule.mergePackageMergeRequest,
		mockModule.rejectPackageMergeRequest,
		mockModule.closePackageMergeRequest,
	]) {
		expect(operation).toHaveBeenCalledWith(
			expect.objectContaining({ packageId: 'pkg-1', ownerUserId: ownerId }),
		)
	}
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
