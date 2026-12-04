import { DatabaseSync } from 'node:sqlite'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { expect, test } from 'vitest'
import {
	createProfileForUser,
	createProfileTokenForUser,
	grantProfileAccessForUser,
} from '#app/handlers/profiles.ts'
import { accessGrantCapability } from '#mcp/capabilities/access/access-grants.ts'
import { profileCreateCapability } from '#mcp/capabilities/profiles/capabilities.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { findCredentialIdsByLegacyName } from '#worker/credentials/credential-ids.ts'
import { saveSecret } from '#worker/mcp/secrets/service.ts'
import { createApiInvocationContext } from '#worker/open-api/context.ts'
import { invokeApiOperation } from '#worker/open-api/invoke.ts'
import { upsertGrant } from '#worker/orgs/access-writes.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import {
	createAuditTestDb,
	createTestOrgAuditWriter,
} from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import {
	profileTestCaller,
	profileTestOrgId,
	profileTestUserId,
	seedProfileTestOrg,
} from './caller.test-support.ts'
import { createProfile } from './service.ts'

test.each([
	{
		label: 'Owner without a grant',
		role: 'owner',
		permissions: [],
		allowed: false,
	},
	{
		label: 'Admin with Reveal',
		role: 'admin',
		permissions: ['secret:read'],
		allowed: true,
	},
	{
		label: 'Admin without a grant',
		role: 'admin',
		permissions: [],
		allowed: false,
	},
	{
		label: 'Admin with finite Reveal',
		role: 'admin',
		permissions: ['secret:read'],
		finite: true,
		allowed: false,
	},
	{
		label: 'Member with Reveal',
		role: 'member',
		permissions: ['secret:read'],
		allowed: true,
	},
	{
		label: 'Member with only Modify',
		role: 'member',
		permissions: ['secret:manage_access'],
		allowed: false,
	},
	{
		label: 'Member with finite Reveal',
		role: 'member',
		permissions: ['secret:read'],
		finite: true,
		allowed: false,
	},
	{
		label: 'outside collaborator with Reveal',
		role: null,
		permissions: ['secret:read'],
		allowed: false,
	},
] as const)(
	'website and MCP agree on profile create and grant for $label',
	async ({ role, permissions, allowed, ...options }) => {
		const sqlite = new DatabaseSync(':memory:', {
			enableForeignKeyConstraints: false,
		})
		applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
		seedProfileTestOrg(sqlite, role ?? 'member')
		if (role === null)
			sqlite
				.prepare('DELETE FROM org_memberships WHERE user_id = ?')
				.run(profileTestUserId)
		const db = createD1FromSqlite(sqlite)
		const env = {
			APP_DB: db,
			AUDIT_DB: createAuditTestDb(),
			...createInMemoryUserMeterEnv().env,
			SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
		} as unknown as Env
		await saveSecret({
			env,
			userId: profileTestOrgId,
			scope: 'user',
			name: 'test-key',
			value: 'synthetic-fixture-value',
			audit: null,
		})
		const [resourceId] = await findCredentialIdsByLegacyName(
			db,
			profileTestOrgId,
			{ type: 'secret', name: 'test-key' },
		)
		if (!resourceId) throw new Error('Missing fixture credential')
		const expiry = new Date(Date.now() + 3600_000).toISOString()
		if (permissions.length)
			await upsertGrant({
				db,
				orgId: profileTestOrgId,
				resourceType: 'credential',
				resourceId,
				family: 'secret',
				subject: { type: 'user', id: profileTestUserId },
				preset: null,
				permissions: [...permissions],
				expiresAt: 'finite' in options ? expiry : undefined,
				createdByUserId: profileTestUserId,
				audit: createTestOrgAuditWriter(),
			})
		const mcpUser = {
			userId: profileTestUserId,
			email: 'kent@example.com',
			username: 'kent',
			displayName: 'Kent',
		}
		const callerContext = createMcpCallerContext({
			user: mcpUser,
			baseUrl: 'https://kody.test',
			source: { kind: 'mcp-oauth' },
			orgBinding: { org: { id: profileTestOrgId, slug: 'acme' }, role },
		})
		const ctx = { env, callerContext }
		const web = {
			env,
			user: { mcpUser } as Parameters<typeof createProfileForUser>[0]['user'],
			request: new Request('https://kody.test/@acme/-/profiles'),
			orgSlug: 'acme',
		}
		const grant = {
			resourceType: 'credential',
			resourceId,
			permissions: ['secret:read'],
		}
		const mcpGrant = {
			resource_type: 'credential',
			resource_id: resourceId,
			permissions: grant.permissions,
		}
		const attempt = (p: Promise<unknown>) =>
			p.then(
				() => true,
				(error: unknown) => {
					if (!(error instanceof AuthorizationError))
						expect(error).toMatchObject({ status: 403 })
					return false
				},
			)
		expect(
			(
				await createProfileForUser({
					...web,
					name: 'website',
					grants: [grant],
					parentProfileId: null,
					expiresAt: null,
				})
			).ok,
		).toBe(allowed)
		expect(
			await attempt(
				profileCreateCapability.handler(
					{ name: 'mcp', grants: [mcpGrant] },
					ctx,
				),
			),
		).toBe(allowed)
		const empty = await createProfileForUser({
			...web,
			name: 'empty',
			grants: [],
			parentProfileId: null,
			expiresAt: null,
		})
		if (!role) {
			expect(empty.ok).toBe(false)
			const foreign = await createProfile(
				profileTestCaller(db, { userId: 'user_cole' }),
				{ name: 'foreign' },
			)
			expect(
				(
					await grantProfileAccessForUser({
						...web,
						profileId: foreign.id,
						grant,
					})
				).ok,
			).toBe(false)
			expect(
				await attempt(
					accessGrantCapability.handler(
						{
							...mcpGrant,
							subject_type: 'profile',
							subject_id: foreign.id,
						},
						ctx,
					),
				),
			).toBe(false)
			expect(
				(
					await createProfileTokenForUser({
						...web,
						name: 'website-token',
						profileId: foreign.id,
						scopes: ['secret:read'],
						lifetime: 'short',
					})
				).ok,
			).toBe(false)
			await expect(
				invokeApiOperation({
					operationId: 'tokenCreate',
					params: {
						name: 'mcp-token',
						profile_id: foreign.id,
						scopes: ['secret:read'],
						lifetime: 'short',
					},
					ctx: createApiInvocationContext({
						env,
						callerContext: { ...callerContext, user: mcpUser },
						principal: { kind: 'mcp' },
					}),
				}),
			).rejects.toMatchObject({ status: 404 })
			return
		}
		if (!empty.ok || !empty.profileId)
			throw new Error('Missing fixture profile')
		expect(
			(
				await grantProfileAccessForUser({
					...web,
					profileId: empty.profileId,
					grant,
				})
			).ok,
		).toBe(allowed)
		expect(
			await attempt(
				accessGrantCapability.handler(
					{
						...mcpGrant,
						subject_type: 'profile',
						subject_id: empty.profileId,
					},
					ctx,
				),
			),
		).toBe(allowed)

		const grantCount = () =>
			sqlite
				.prepare(
					"SELECT count(*) AS n FROM grants WHERE subject_type = 'profile'",
				)
				.get()?.n
		const beforeMint = grantCount()
		const scopes: Array<OrgPermission> = ['secret:read']
		const websiteToken = await createProfileTokenForUser({
			...web,
			name: 'website-token',
			profileId: empty.profileId,
			scopes,
			lifetime: 'short',
		})
		expect(websiteToken.ok).toBe(true)
		const apiToken = await invokeApiOperation({
			operationId: 'tokenCreate',
			params: {
				name: 'mcp-token',
				profile_id: empty.profileId,
				scopes,
				lifetime: 'short',
			},
			ctx: createApiInvocationContext({
				env,
				callerContext: { ...callerContext, user: mcpUser },
				principal: { kind: 'mcp' },
			}),
		})
		expect(apiToken).toMatchObject({ scopes })
		expect(grantCount()).toBe(beforeMint)
	},
)
