import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { beforeEach, expect, test, vi } from 'vitest'
const mocks = vi.hoisted(() => ({
	scope: vi.fn(),
	create: vi.fn<(...args: Array<any>) => any>(() => Effect.succeed(undefined)),
	revoke: vi.fn<(...args: Array<any>) => any>(() => Effect.succeed(undefined)),
	list: vi.fn<(...args: Array<any>) => any>(() => Effect.succeed(undefined)),
}))
vi.mock('#app/handlers/package-collaborators.ts', () => ({
	loadCollaboratorsScope: (...args: Array<unknown>) =>
		Effect.tryPromise(() => mocks.scope(...args)),
}))
vi.mock('#worker/orgs/org-audit.ts', () => ({
	orgAuditWriterFromRequest: () => ({}),
}))
vi.mock('#worker/orgs/invite-links.ts', async (original) => ({
	...(await original<Record<string, unknown>>()),
	createOrgInviteLink: mocks.create,
	revokeOrgInviteLink: mocks.revoke,
	listActiveOrgInviteLinks: mocks.list,
	generateInviteLinkToken: () => 'one-time-token',
	hashInviteLinkToken: () =>
		Effect.tryPromise({
			try: async () => 'token-hash',
			catch: (error) => error as never,
		}),
}))
import {
	createPackageInviteLink,
	revokePackageInviteLink,
} from './package-invite-links.ts'
const input = {
	env: { APP_DB: {} },
	request: new Request('https://kody.test'),
	user: {
		mcpUser: { userId: 'actor' },
		request: new Request('https://kody.test'),
	},
	username: 'team',
	kodyId: 'package',
	preset: 'use',
} as unknown as Parameters<typeof createPackageInviteLink>[0]
beforeEach(() => {
	vi.resetAllMocks()
	mocks.scope.mockResolvedValue({
		kind: 'ready',
		scope: { org: { id: 'org' }, savedPackage: { id: 'package' } },
	})
	mocks.create.mockReturnValue(
		Effect.succeed({ id: 'link', expiresAt: null, maxUses: 1 }),
	)
	mocks.list.mockReturnValue(
		Effect.fail(new Error('List read unavailable')) as never,
	)
})
test('accepted creation returns its one-time link without a postwrite list read', async () => {
	const result = await runEdge(createPackageInviteLink(input))
	expect(result.data).toMatchObject({
		ok: true,
		inviteLink: {
			id: 'link',
			preset: 'use',
			url: expect.stringContaining('one-time-token'),
		},
	})
	expect(result.data).not.toHaveProperty('links')
	expect(mocks.list).not.toHaveBeenCalled()
	expect(mocks.create).toHaveBeenCalledWith(
		expect.objectContaining({
			orgId: 'org',
			createdByUserId: 'actor',
			tokenHash: 'token-hash',
			target: {
				kind: 'resource',
				resourceType: 'package',
				resourceId: 'package',
				preset: 'use',
			},
		}),
	)
})
test('revoke stays scoped to the authorized package and does not reload a page', async () => {
	const result = await runEdge(
		revokePackageInviteLink({ ...input, linkId: 'link' }),
	)
	expect(result.data).toEqual({ ok: true, linkId: 'link' })
	expect(mocks.revoke).toHaveBeenCalledWith(
		expect.objectContaining({
			orgId: 'org',
			linkId: 'link',
			scope: {
				kind: 'resource',
				resourceType: 'package',
				resourceId: 'package',
			},
		}),
	)
	expect(mocks.list).not.toHaveBeenCalled()
})
test.each(['not_found', 'forbidden'])(
	'both writes reject %s package access',
	async (kind) => {
		mocks.scope.mockResolvedValue({ kind })
		expect((await runEdge(createPackageInviteLink(input))).status).toBe(
			kind === 'forbidden' ? 403 : 404,
		)
		expect(
			(await runEdge(revokePackageInviteLink({ ...input, linkId: 'link' })))
				.status,
		).toBe(kind === 'forbidden' ? 403 : 404)
		expect(mocks.create).not.toHaveBeenCalled()
		expect(mocks.revoke).not.toHaveBeenCalled()
	},
)
