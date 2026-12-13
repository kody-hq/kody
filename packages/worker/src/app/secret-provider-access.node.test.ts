import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import {
	bindAccountSecretProvider,
	grantAccountSecretProvider,
	revokeAccountSecretProvider,
	unbindAccountSecretProvider,
} from '#app/handlers/account-secret-providers.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { canReadOrgSecretProviders } from './secret-provider-access.ts'

type Role = 'owner' | 'admin' | 'member' | 'billing'

async function setup() {
	const db = createD1FromSqlite(new DatabaseSync(':memory:'))
	await ensureOrgsTestSchema(db)
	const ownerId = testStableUserIdFromEmail('owner@example.com')
	const memberId = testStableUserIdFromEmail('member@example.com')
	const orgSlug = `u${ownerId.slice(0, 8)}`
	await provisionPersonalOrg(db, { stableUserId: ownerId, username: orgSlug })
	const env = { APP_DB: db } as unknown as Env
	function personFor(userId: string) {
		return {
			userId: personIdFromStored(userId),
			email: `${userId}@example.com`,
			displayName: 'Person',
		}
	}
	function requestFor(userId: string, role: Role) {
		return createMcpCallerContext({
			source: { kind: 'session' },
			baseUrl: 'https://kody.example',
			user: personFor(userId),
			orgBinding: {
				org: { id: ownerIdFromStored(ownerId), slug: orgSlug },
				role,
			},
		}).request
	}
	function userFor(userId: string, role: Role) {
		return {
			request: requestFor(userId, role),
			mcpUser: personFor(userId),
			email: `${userId}@example.com`,
		} as unknown as Parameters<typeof bindAccountSecretProvider>[0]['user']
	}
	return { env, ownerId, memberId, requestFor, userFor }
}

test('only roles with org-wide secret:use can read secret providers', async () => {
	const { env, ownerId, memberId, requestFor } = await setup()
	await expect(
		canReadOrgSecretProviders({ env, request: requestFor(ownerId, 'owner') }),
	).resolves.toBe(true)
	for (const role of ['member', 'billing'] as const) {
		await expect(
			canReadOrgSecretProviders({ env, request: requestFor(memberId, role) }),
		).resolves.toBe(false)
	}
	await expect(canReadOrgSecretProviders({ env, request: null })).resolves.toBe(
		false,
	)
})

test.each(['member', 'billing'] as const)(
	'%s cannot bind, unbind, grant, or revoke secret providers',
	async (role) => {
		const { env, memberId, userFor } = await setup()
		const user = userFor(memberId, role)
		const target = {
			env,
			user,
			provider: 'vault',
			packageId: 'pkg-provider',
			ref: 'i/00000000-0000-4000-8000-000000000001/password',
		}
		await expect(
			bindAccountSecretProvider({
				...target,
				doorCredentialId: 'door-credential',
				config: {},
				requestUrl: 'https://kody.example/',
			}),
		).rejects.toMatchObject({ permission: 'secret:write' })
		await expect(grantAccountSecretProvider(target)).rejects.toMatchObject({
			permission: 'secret:write',
		})
		await expect(unbindAccountSecretProvider(target)).rejects.toMatchObject({
			permission: 'secret:delete',
		})
		await expect(revokeAccountSecretProvider(target)).rejects.toBeInstanceOf(
			AuthorizationError,
		)
	},
)
