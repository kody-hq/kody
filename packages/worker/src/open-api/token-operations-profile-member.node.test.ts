import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { mintApiToken } from '#worker/api-tokens/service.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { createApiInvocationContext } from './context.ts'
import { invokeApiOperation } from './invoke.ts'

const migrationsDirectory = new URL('../../migrations/', import.meta.url)
const now = '2026-10-10T00:00:00.000Z'

async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrationsDirectory)
	const db = createD1FromSqlite(sqlite)
	const orgId = ownerIdFromStored(
		testStableUserIdFromEmail('owner@example.com'),
	)
	const memberStableId = testStableUserIdFromEmail('member@example.com')
	await provisionPersonalOrg(db, {
		stableUserId: orgId,
		username: 'owner',
		createdAt: now,
	})
	await provisionPersonalOrg(db, {
		stableUserId: memberStableId,
		username: 'member',
		createdAt: now,
	})
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.bind(orgId, memberStableId, now)
		.run()
	const memberId = personIdFromStored(memberStableId)
	const env = {
		APP_DB: db,
		AUDIT_DB: createAuditTestDb(),
		COOKIE_SECRET: 'test-cookie-secret',
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
		SENTRY_ENVIRONMENT: 'test',
		...createInMemoryUserMeterEnv().env,
	} as unknown as Env
	const request = deriveRequestContext({
		user: { userId: memberId, username: 'member' },
		source: { kind: 'session' },
		orgBinding: { org: { id: orgId, slug: 'owner' }, role: 'member' },
	})
	await db
		.prepare(
			`INSERT INTO profiles (id, org_id, owner_kind, acting_user_id, parent_profile_id, name, depth, created_by_user_id, created_at, updated_at)
			 VALUES ('prf_mine', ?, 'person', ?, NULL, 'agent', 1, ?, ?, ?)`,
		)
		.bind(orgId, request.actor?.userId, request.actor?.userId, now, now)
		.run()
	const call = (operationId: string, params: Record<string, unknown>) =>
		invokeApiOperation({
			operationId,
			params,
			ctx: createApiInvocationContext({
				env,
				callerContext: {
					baseUrl: 'https://kody.test',
					user: { userId: memberId, email: 'member@example.com' },
					request,
					storageContext: null,
				} as never,
				principal: { kind: 'mcp' },
			}),
		}) as Promise<Record<string, unknown>>
	return { db, memberId, call }
}

test('a plain member lists and revokes the profile tokens they mint, and nothing else', async () => {
	const { db, memberId, call } = await setup()
	const minted = await call('tokenCreate', {
		name: 'agent-token',
		profile_id: 'prf_mine',
		scopes: ['search:read'],
		lifetime: 'short',
	})
	const personal = await mintApiToken({
		db,
		userId: memberId,
		name: 'personal',
		scopes: ['org:read'],
		idleTtlSeconds: 3600,
		maxLifetimeSeconds: 86_400,
		createdVia: 'api',
	})

	const listed = await call('tokenList', {})
	expect(
		(listed['tokens'] as Array<{ id: string }>).map((token) => token.id),
	).toEqual([minted['id']])

	await expect(call('tokenGet', { token_id: personal.id })).rejects.toThrow(
		/token:read/,
	)
	await expect(call('tokenRevoke', { token_id: personal.id })).rejects.toThrow(
		/token:delete/,
	)

	await expect(
		call('tokenGet', { token_id: minted['id'] }),
	).resolves.toMatchObject({
		id: minted['id'],
		profile_id: 'prf_mine',
	})
	await expect(
		call('tokenRevoke', { token_id: minted['id'] }),
	).resolves.toEqual({ id: minted['id'], revoked: true })
})
