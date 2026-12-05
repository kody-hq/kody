import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { createFixtureGrantDb } from '#worker/test-support/resource-grant-fixture.ts'
import { seedActivatedPermissionCoverage } from '#worker/test-support/activated-permission-coverage.ts'
import { repoDiscardSessionCapability } from './repo-discard-session.ts'

const mocks = vi.hoisted(() => ({
	getRepoSessionById: vi.fn(),
	getEntitySourceByIdForUser: vi.fn(),
	discardSession: vi.fn(),
}))

vi.mock('#worker/repo/repo-sessions.ts', () => ({
	getRepoSessionById: mocks.getRepoSessionById,
}))
vi.mock('#worker/repo/entity-sources.ts', () => ({
	getEntitySourceByIdForUser: mocks.getEntitySourceByIdForUser,
}))
vi.mock('#worker/repo/repo-session-rpc.ts', () => ({
	repoSessionRpc: () => ({ discardSession: mocks.discardSession }),
}))

async function discard(resourceId: string) {
	const db = createFixtureGrantDb({
		orgId: 'user-1',
		personId: 'user-1',
		resourceType: 'package',
		resourceId,
		permissions: ['package:write'],
	})
	await seedActivatedPermissionCoverage(db, 'user-1')
	return repoDiscardSessionCapability.handler(
		{ session_id: 'session-1' },
		{
			env: {
				APP_DB: db,
			} as Env,
			callerContext: createMcpCallerContext({
				source: { kind: 'mcp-oauth' },
				baseUrl: 'https://example.com',
				orgBinding: {
					org: { id: ownerIdFromStored('user-1'), slug: 'acme' },
					role: 'member',
				},
				user: {
					userId: personIdFromStored('user-1'),
					email: 'user@example.com',
					displayName: 'User Example',
				},
			}),
		},
	)
}

test('discard does not distinguish missing, expired, or inaccessible sessions', async () => {
	mocks.discardSession.mockClear()
	mocks.getEntitySourceByIdForUser.mockResolvedValue({
		entity_kind: 'package',
		entity_id: 'package-1',
		user_id: 'user-1',
	})
	mocks.getRepoSessionById
		.mockResolvedValueOnce(null)
		.mockResolvedValueOnce({
			source_id: 'source-1',
			expires_at: '2000-01-01T00:00:00.000Z',
		})
		.mockResolvedValueOnce({ source_id: 'source-1', expires_at: null })
	for (let attempt = 0; attempt < 3; attempt++) {
		await expect(discard('other-package')).resolves.toEqual({
			ok: true,
			session_id: 'session-1',
			deleted: false,
		})
	}
	expect(mocks.discardSession).not.toHaveBeenCalled()
})

test('discard removes a session when the caller can write its package', async () => {
	mocks.getRepoSessionById.mockResolvedValueOnce({
		source_id: 'source-1',
		expires_at: null,
	})
	mocks.getEntitySourceByIdForUser.mockResolvedValue({
		entity_kind: 'package',
		entity_id: 'package-1',
		user_id: 'user-1',
	})
	mocks.discardSession.mockResolvedValueOnce({
		sessionId: 'session-1',
		deleted: true,
	})
	await expect(discard('package-1')).resolves.toEqual({
		ok: true,
		session_id: 'session-1',
		deleted: true,
	})
	expect(mocks.discardSession).toHaveBeenCalledWith({
		sessionId: 'session-1',
		userId: 'user-1',
	})
})
