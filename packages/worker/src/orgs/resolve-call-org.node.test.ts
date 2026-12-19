import { expect, test } from 'vitest'
import {
	loadInboundMcpConnectionState,
	revokeConnectedMcpAgent,
} from '#worker/connected-mcp-agents.ts'
import { createOpenApiTestHarness } from '#worker/test-support/open-api-http.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { resolveCallOrg } from './resolve-call-org.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	bindMcpSessionWorkspace,
	mcpWorkspaceRejection,
	resolveMcpCallWorkspace,
} from '#mcp/call-workspace.ts'

test('MCP discovery stays workspace-neutral and calls resolve without a personal fallback', async () => {
	const { db, sqlite, userId } = await createOpenApiTestHarness()
	sqlite.exec(
		"INSERT INTO orgs (id, slug, created_at, updated_at) VALUES ('team-id', 'team', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
	)
	sqlite
		.prepare(
			"INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES ('team-id', ?, 'member', CURRENT_TIMESTAMP)",
		)
		.run(userId)
	const env = { APP_DB: db } as Env
	const caller = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://kody.test',
		user: {
			userId: personIdFromStored(userId),
			email: 'api@example.test',
			displayName: 'API User',
		},
		orgRouting: { mode: 'all' },
	})
	expect(caller.request).toBeNull()
	await expect(bindMcpSessionWorkspace(env, caller)).resolves.toBe(caller)
	for (const orgRouting of [
		{ mode: 'all', pinnedSlug: 'team' },
		{ mode: 'selected', orgIds: ['team-id'], version: 0 },
	] satisfies Array<NonNullable<typeof caller.orgRouting>>) {
		await expect(
			bindMcpSessionWorkspace(
				env,
				createMcpCallerContext({
					...caller,
					source: { kind: 'mcp-oauth' },
					orgRouting,
				}),
			),
		).resolves.toMatchObject({
			request: { org: { id: 'team-id' }, membership: { role: 'member' } },
		})
	}
	for (const method of ['initialize', 'tools/list']) {
		await expect(
			mcpWorkspaceRejection(env, caller, {
				jsonrpc: '2.0',
				id: 1,
				method,
				params: {},
			}),
		).resolves.toBeNull()
	}
	const execute = await mcpWorkspaceRejection(env, caller, {
		jsonrpc: '2.0',
		id: 2,
		method: 'tools/call',
		params: { name: 'execute', arguments: { code: 'export default () => 1' } },
	})
	expect(execute?.status).toBe(400)
	await expect(execute?.json()).resolves.toMatchObject({
		result: {
			structuredContent: {
				errorCode: 'org_required',
				errorDetails: { orgs: ['api-user', 'team'] },
			},
		},
	})
	const eventsList = { jsonrpc: '2.0', id: 3, method: 'events/list' }
	await expect(
		mcpWorkspaceRejection(env, caller, eventsList),
	).resolves.toMatchObject({ status: 400 })
	await expect(
		mcpWorkspaceRejection(env, caller, {
			...eventsList,
			params: { org: 'team' },
		}),
	).resolves.toBeNull()
	await expect(
		resolveMcpCallWorkspace(env, caller, '@team'),
	).resolves.toMatchObject({
		request: { org: { id: 'team-id' }, membership: { role: 'member' } },
	})
	await expect(
		resolveMcpCallWorkspace(
			env,
			caller,
			undefined,
			true,
			"import 'kody:@team/pkg'",
		),
	).resolves.toMatchObject({ request: { org: { id: 'team-id' } } })
	await expect(
		resolveMcpCallWorkspace(
			env,
			caller,
			undefined,
			true,
			"import 'kody:@team/pkg'; import 'kody:@api-user/pkg'",
		),
	).rejects.toMatchObject({ code: 'org_required' })
	await expect(
		resolveMcpCallWorkspace(env, caller, undefined, false),
	).resolves.toBe(caller)
})

test('all grants resolve live memberships and policy without changing the user role', async () => {
	const { db, sqlite, userId } = await createOpenApiTestHarness()
	sqlite.exec(`INSERT INTO orgs (id, slug, created_at, updated_at)
		VALUES ('team-id', 'team', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`)
	sqlite
		.prepare(`INSERT INTO org_memberships (org_id, user_id, role, created_at)
		VALUES ('team-id', ?, 'member', CURRENT_TIMESTAMP)`)
		.run(userId)
	const input = { db, personId: userId, claim: { mode: 'all' } as const }
	await expect(resolveCallOrg(input)).resolves.toEqual({
		code: 'org_required',
		orgs: ['api-user', 'team'],
	})
	await expect(
		resolveCallOrg({ ...input, explicitOrg: '@team' }),
	).resolves.toMatchObject({
		binding: { org: { id: 'team-id' }, role: 'member' },
	})
	sqlite.exec(
		"UPDATE orgs SET require_dedicated_connection = 1 WHERE id = 'team-id'",
	)
	await expect(
		resolveCallOrg({ ...input, pinnedSlug: 'team' }),
	).resolves.toEqual({
		code: 'org_requires_dedicated_connection',
	})
	await expect(resolveCallOrg(input)).resolves.toMatchObject({
		binding: { org: { slug: 'api-user' } },
	})
	const single = {
		...input,
		claim: { mode: 'single', orgId: 'team-id' } as const,
	}
	await expect(resolveCallOrg(single)).resolves.toMatchObject({
		binding: { org: { slug: 'team' } },
	})
	await expect(
		resolveCallOrg({ ...single, explicitOrg: 'api-user' }),
	).resolves.toEqual({ code: 'org_mismatch' })
})

test('Connected Agents lists and revokes whole eligible multi-workspace grants', async () => {
	const { db, env, sqlite, userId } = await createOpenApiTestHarness()
	const ownerId = ownerIdFromStored(userId)
	sqlite.exec(
		"INSERT INTO orgs (id, slug, created_at, updated_at) VALUES ('team-id', 'team', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
	)
	sqlite
		.prepare(
			"INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES ('team-id', ?, 'member', CURRENT_TIMESTAMP)",
		)
		.run(userId)
	const grants = [
		{
			id: 'all',
			clientId: 'client',
			scope: [],
			metadata: { orgAccess: { mode: 'all' } },
		},
		{
			id: 'selected',
			clientId: 'client',
			scope: [],
			metadata: {
				orgAccess: { mode: 'selected', orgIds: [userId, 'team-id'] },
				orgAccessVersion: 0,
			},
		},
	]
	const revoked: Array<string> = []
	const helpers = {
		listUserGrants: async () => ({ items: grants }),
		revokeGrant: async (grantId: string) => {
			revoked.push(grantId)
			grants.splice(
				grants.findIndex(({ id }) => id === grantId),
				1,
			)
		},
	}
	const options = { orgId: ownerId, orgSlug: 'api-user', env }
	const before = await loadInboundMcpConnectionState(helpers, ownerId, options)
	expect(before.agents).toMatchObject([
		{ grantScopes: [{ mode: 'all' }, { mode: 'selected', count: 2 }] },
	])
	await db
		.prepare(
			'INSERT INTO oauth_org_access_lifecycle (person_id, org_id, at) VALUES (?, ?, CURRENT_TIMESTAMP)',
		)
		.bind(userId, userId)
		.run()
	const after = await loadInboundMcpConnectionState(helpers, ownerId, options)
	expect(after.agents).toMatchObject([{ grantScopes: [{ mode: 'all' }] }])
	sqlite
		.prepare('UPDATE orgs SET require_dedicated_connection = 1 WHERE id = ?')
		.run(userId)
	const excluded = await loadInboundMcpConnectionState(
		helpers,
		ownerId,
		options,
	)
	expect(excluded.agents).toEqual([])
	const revoke = { helpers, userId: ownerId, clientId: 'client', ...options }
	await expect(revokeConnectedMcpAgent(revoke)).resolves.toEqual({
		error: 'not_found',
		clientRemains: true,
	})
	expect(revoked).toEqual([])
	await expect(
		revokeConnectedMcpAgent({
			...revoke,
			orgId: ownerIdFromStored('team-id'),
			orgSlug: 'team',
		}),
	).resolves.toEqual({
		revoked: 2,
		clientRemains: false,
		revokedGrantIds: ['all', 'selected'],
	})
	expect(revoked).toEqual(['all', 'selected'])
	expect(grants).toEqual([])
})
