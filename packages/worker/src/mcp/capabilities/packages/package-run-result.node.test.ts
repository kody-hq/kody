import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'

const resolvePackageOwnerContextMock = vi.fn()
const getPackageRunForUserMock = vi.fn()

vi.mock('#worker/package-registry/package-owner.ts', () => ({
	resolvePackageOwnerContext: (...args: Array<unknown>) =>
		resolvePackageOwnerContextMock(...args),
}))

vi.mock('#worker/package-runtime/package-workflows.ts', () => ({
	getPackageRunForUser: (...args: Array<unknown>) =>
		getPackageRunForUserMock(...args),
}))

const { packageRunResultCapability } = await import('./package-run-result.ts')

beforeEach(() => {
	vi.clearAllMocks()
})

test('packageRunResult retries transient D1 storage errors on owner lookup and run lookup', async () => {
	resolvePackageOwnerContextMock
		.mockRejectedValueOnce(new Error('D1_ERROR: database is locked'))
		.mockResolvedValue({ ownerUserId: 'org-1', ownerScope: 'acme' })

	getPackageRunForUserMock
		.mockRejectedValueOnce(new Error('D1_ERROR: Network connection lost.'))
		.mockResolvedValue({
			status: 'complete',
			progress: null,
			lastError: null,
		})

	const storedPayload = {
		kind: 'packagePublishExternalPush',
		result: { status: 'published', published_commit: 'abc123' },
	}
	const env = {
		REPO_SESSION_BLOBS: {
			get: vi.fn().mockResolvedValue({
				json: async () => storedPayload,
			}),
		},
	} as unknown as Env

	const out = await packageRunResultCapability.handler(
		{ workflow_id: 'wf-123' },
		{
			env,
			callerContext: createMcpCallerContext({
				source: { kind: 'mcp-oauth' },
				baseUrl: 'https://kody.test',
				user: {
					userId: personIdFromStored('user-1'),
					email: 'dev@example.com',
					displayName: 'Dev',
				},
				orgBinding: {
					org: { id: ownerIdFromStored('org-1'), slug: 'acme' },
					role: 'owner',
				},
			}),
		},
	)

	expect(resolvePackageOwnerContextMock).toHaveBeenCalledTimes(2)
	expect(getPackageRunForUserMock).toHaveBeenCalledTimes(2)
	expect(out.available).toBe(true)
	expect(out.status).toBe('complete')
	expect(out.result).toEqual({
		status: 'published',
		published_commit: 'abc123',
	})
})
