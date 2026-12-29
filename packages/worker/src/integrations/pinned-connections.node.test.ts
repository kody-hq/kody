/**
 * ADR 0068 amendment 2026-10-29: a member's own connection through an org's
 * OAuth app lives in the app's org and ends
 * when an admin revokes it, the member leaves, or the app is deleted.
 */
import type * as CloudflareWorkersModule from 'cloudflare:workers'
import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	brandPersonKeyedOwner,
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { afterEach, expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { resolveCredential } from '#worker/credentials/resolve-credential.ts'
import { accessGrantCapability } from '#mcp/capabilities/access/access-grants.ts'
import { integrationSaveCapability } from '#mcp/capabilities/integrations/integration-save.ts'
import { loadPinnedConnectionPermissions } from '#worker/authorization/pinned-connection-policy.ts'
import {
	integrationMemberConnectionListCapability,
	integrationMemberConnectionRevokeCapability,
} from '#mcp/capabilities/integrations/integration-member-connections.ts'
import {
	grantPersonalCredentialToOrg,
	listPersonalCredentialCandidates,
	loadPinnedOrgId,
} from '#worker/credentials/personal-credentials.ts'
import { createOrganization } from '#worker/orgs/create-organization.ts'
import { offboardOrgMember } from '#worker/orgs/offboarding.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import {
	consoleWarn,
	silenceExpectedConsoleErrors,
} from '#worker/test-support/console-spies.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import {
	createAuditTestDb,
	createTestOrgAuditWriter,
} from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { integrationUsableInOrgSql } from './connected.ts'
import {
	persistUserOauthAppClientSecret,
	persistIntegrationTokens,
	renameIntegrationConnection,
} from './credentials.ts'
import {
	resolvePinnedConnectTarget,
	savePinnedConnection,
	pinnedConnectionName,
	pinnedReconnectHref,
} from './pinned-connect.ts'
import {
	listPinnedConnectionsForOrg,
	pinnedConnectionAuditActions,
	planPinnedConnectionWipes,
	wipePinnedConnectionsForMember,
} from './pinned-connections.ts'
import { upsertOauthApp } from './repo.ts'
import { deleteOauthAppWithConnections } from './service.ts'
import {
	migratePinnedConnections,
	scanPinnedConnectionNameReferences,
} from './pinned-connection-migration.ts'

vi.mock('cloudflare:workers', async (importOriginal) => ({
	...(await importOriginal<typeof CloudflareWorkersModule>()),
	waitUntil: () => {},
}))

const now = '2026-10-29T00:00:00.000Z'
const people = ['ann', 'bea', 'cy'] as const
type Person = (typeof people)[number]
const fixtureTokens = {
	access_token: 'fixture-access-token',
	refresh_token: 'fixture-refresh-token',
	scope: 'read:user',
	token_type: 'bearer',
}

afterEach(() => {
	vi.unstubAllGlobals()
})

function stubUpstream(result: number | Error) {
	const fetchMock = vi.fn(async () => {
		if (result instanceof Error) throw result
		return new Response(null, { status: result })
	})
	vi.stubGlobal('fetch', fetchMock)
	return fetchMock
}

async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const auditDb = createAuditTestDb()
	const env = {
		APP_DB: db,
		AUDIT_DB: auditDb,
		...createInMemoryUserMeterEnv().env,
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as unknown as Env
	const ids = Object.fromEntries(
		people.map((username) => [
			username,
			testStableUserIdFromEmail(`${username}@example.com`),
		]),
	) as Record<Person, string>
	for (const [index, username] of people.entries()) {
		await db
			.prepare(
				`INSERT INTO users (id, username, email, password_hash, created_at, updated_at, stable_user_id)
				 VALUES (?, ?, ?, 'h', ?, ?, ?)`,
			)
			.bind(
				index + 1,
				username,
				`${username}@example.com`,
				now,
				now,
				ids[username],
			)
			.run()
		await provisionPersonalOrg(db, {
			stableUserId: ids[username],
			username,
			createdAt: now,
		})
	}
	// Bea owns Acme, Cy owns the other team org; Ann is a member of both.
	const team = async (slug: string, owner: Person) => {
		const created = await createOrganization(
			db,
			{} as Pick<Env, 'BUNDLE_ARTIFACTS_KV'>,
			{
				personId: personIdFromStored(ids[owner]),
				audit: createTestOrgAuditWriter(),
				slug,
				displayName: slug,
			},
		)
		if (!created.ok) throw new Error(created.error)
		const row = await db
			.prepare(`SELECT id FROM orgs WHERE slug = ?`)
			.bind(slug)
			.first<{ id: string }>()
		const id = ownerIdFromStored(row!.id)
		await db
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at)
				 VALUES (?, ?, 'member', ?)`,
			)
			.bind(id, ids.ann, now)
			.run()
		return id
	}
	const acmeId = await team('quillworks-co', 'bea')
	const otherId = await team('tidewater-co', 'cy')
	await upsertOauthApp({
		db,
		row: {
			user_id: acmeId,
			slug: 'github',
			provider: 'github',
			label: 'GitHub',
			client_id: 'fixture-client-id',
			token_url: 'https://github.com/login/oauth/access_token',
			authorize_url: 'https://github.com/login/oauth/authorize',
			device_authorization_url: null,
			api_base_url: 'https://api.github.com',
			flow: 'confidential',
			use_pkce: 0,
			token_exchange_style: null,
			scope_separator: null,
			extra_authorize_params_json: '{}',
		},
	})
	await persistUserOauthAppClientSecret({
		env,
		userId: acmeId,
		slug: 'github',
		value: 'fixture-client-secret',
	})
	const orgs = {
		acme: { id: acmeId, slug: 'quillworks-co' },
		other: { id: otherId, slug: 'tidewater-co' },
	}
	const personalOf = (username: Person) =>
		brandPersonKeyedOwner(personIdFromStored(ids[username]))
	const as = (
		username: Person,
		org: { id: OwnerId; slug: string },
		role: OrgRole | null,
	) => ({
		env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored(ids[username]),
				email: `${username}@example.com`,
				displayName: username,
				username,
			},
			orgBinding: { org: { id: org.id, slug: org.slug }, role },
		}),
	})
	const connect = async (
		username: Person,
		org: { id: OwnerId; slug: string },
		role: OrgRole | null = 'member',
		fetchImpl: typeof fetch = async () => new Response(null, { status: 200 }),
	) => {
		const ctx = as(username, org, role)
		const target = await resolvePinnedConnectTarget({
			env,
			request: ctx.callerContext.request!,
			mcpUser: ctx.callerContext.user!,
			appSlug: 'github',
		})
		if (!target.ok) return target
		return savePinnedConnection({
			fetchImpl,
			env,
			request: ctx.callerContext.request!,
			target,
			scopes: ['repo'],
			allowedHosts: ['api.github.com'],
			tokenRecord: fixtureTokens,
		})
	}
	const usableIn = async (ownerOrgId: OwnerId, runOrgId: OwnerId) => {
		const row = await db
			.prepare(
				`SELECT COUNT(*) AS n FROM user_integrations
				WHERE user_id = ?1 AND ${integrationUsableInOrgSql('?2')}`,
			)
			.bind(ownerOrgId, runOrgId)
			.first<{ n: number }>()
		return row!.n
	}
	const audits = async (action: string) => {
		const { results } = await auditDb
			.prepare(
				`SELECT org_id, resource_id, details_json FROM org_audit_events WHERE action = ? ORDER BY rowid`,
			)
			.bind(action)
			.all<{ org_id: string; resource_id: string; details_json: string }>()
		return results.map((row) => ({
			orgId: row.org_id,
			resourceId: row.resource_id,
			details: row.details_json,
		}))
	}
	return { env, db, ids, orgs, personalOf, as, connect, usableIn, audits }
}

const listMembers = (ctx: unknown) =>
	integrationMemberConnectionListCapability.handler({} as never, ctx as never)
const revokeMember = (credentialId: string, ctx: unknown) =>
	integrationMemberConnectionRevokeCapability.handler(
		{ credential_id: credentialId } as never,
		ctx as never,
	)

test('a member connects through the org app and owns the credential in that org', async () => {
	const t = await setup()
	const saved = await t.connect('ann', t.orgs.acme)
	if (!saved.ok) throw new Error(saved.error)
	const annHome = t.personalOf('ann')

	const row = await t.db
		.prepare(
			`SELECT user_id, app_owner_id, app_slug, connected_by_user_id, granted_scopes_json, granted_scopes_source FROM user_integrations WHERE id = ?`,
		)
		.bind(saved.credentialId)
		.first()
	expect(row).toEqual({
		user_id: t.orgs.acme.id,
		app_owner_id: t.orgs.acme.id,
		app_slug: 'github',
		connected_by_user_id: t.ids.ann,
		granted_scopes_json: '["read:user"]',
		granted_scopes_source: 'token-response',
	})
	expect(await loadPinnedOrgId(t.db, annHome, saved.credentialId)).toBeNull()
	// The org's client secret is never copied into the member's org.
	const homeApps = await t.db
		.prepare(`SELECT COUNT(*) AS n FROM user_oauth_apps WHERE user_id = ?`)
		.bind(annHome)
		.first<{ n: number }>()
	expect(homeApps!.n).toBe(0)
	const candidates = await listPersonalCredentialCandidates({
		db: t.db,
		actorPersonId: personIdFromStored(t.ids.ann),
		orgId: t.orgs.acme.id,
	})
	expect(candidates.map((candidate) => candidate.id)).toEqual([])
	const [created] = await t.audits('credential.created')
	expect(created).toMatchObject({
		orgId: t.orgs.acme.id,
		resourceId: saved.credentialId,
	})
	// Reconnecting refreshes the same connection.
	const again = await t.connect('ann', t.orgs.acme)
	expect(again).toMatchObject({ ok: true, credentialId: saved.credentialId })
})

test('a member sign-in cannot assign a creator grant to a replacement connection', async () => {
	const t = await setup()
	const batch = t.db.batch.bind(t.db)
	vi.spyOn(t.db, 'batch').mockImplementationOnce(async (statements) => {
		const result = await batch(statements)
		await t.db
			.prepare("UPDATE user_integrations SET id='replacement' WHERE user_id=?")
			.bind(t.orgs.acme.id)
			.run()
		return result
	})
	await expect(t.connect('ann', t.orgs.acme)).rejects.toThrow(
		/connection changed/,
	)
	expect(await t.audits('credential.created')).toEqual([])
	expect(
		await t.db
			.prepare("SELECT id FROM grants WHERE resource_id='replacement'")
			.first(),
	).toBeNull()
})

test('a pinned reconnect preserves a failed post-commit lookup as its cause', async () => {
	const t = await setup()
	expect(await t.connect('ann', t.orgs.acme)).toMatchObject({ ok: true })
	const cause = new Error('fixture connection read interrupted')
	const batch = t.db.batch.bind(t.db)
	const prepare = t.db.prepare.bind(t.db)
	let committed = false
	vi.spyOn(t.db, 'batch').mockImplementationOnce(async (statements) => {
		const results = await batch(statements)
		committed = true
		return results
	})
	vi.spyOn(t.db, 'prepare').mockImplementation((query) => {
		if (committed && query.includes('i.id AS connection_id')) throw cause
		return prepare(query)
	})
	await expect(t.connect('ann', t.orgs.acme)).rejects.toThrow(cause)
})

test('member sign-in uses the same provider grant observation as a regular connection', async () => {
	const t = await setup()
	const fetchImpl = vi.fn(
		async () =>
			new Response(null, {
				headers: { 'X-OAuth-Scopes': 'repo, gist' },
			}),
	)
	const saved = await t.connect('ann', t.orgs.acme, 'member', fetchImpl)
	if (!saved.ok) throw new Error(saved.error)
	expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(
		'https://api.github.com/user',
		expect.objectContaining({ method: 'GET', redirect: 'manual' }),
	)
	expect(
		await t.db
			.prepare(
				'SELECT granted_scopes_json, granted_scopes_source FROM user_integrations WHERE id = ?',
			)
			.bind(saved.credentialId)
			.first(),
	).toEqual({
		granted_scopes_json: '["gist","repo"]',
		granted_scopes_source: 'github-x-oauth-scopes',
	})
})

test('reconnect repairs a missing creator grant without restoring a revoked grant', async () => {
	const t = await setup()
	const orgId = t.orgs.acme.id
	silenceExpectedConsoleErrors(['Failed to enqueue org audit outbox row:'])
	await t.db
		.prepare(`CREATE TRIGGER fail_credential_created_audit
		BEFORE INSERT ON org_audit_outbox
		WHEN json_extract(NEW.payload_json, '$.action') = 'credential.created'
		BEGIN SELECT RAISE(ABORT, 'fixture audit enqueue failure'); END`)
		.run()
	await expect(t.connect('ann', t.orgs.acme)).rejects.toThrow(
		'fixture audit enqueue failure',
	)
	await t.db.prepare('DROP TRIGGER fail_credential_created_audit').run()
	const row = await t.db
		.prepare('SELECT id FROM user_integrations WHERE user_id = ?')
		.bind(orgId)
		.first<{ id: string }>()
	if (!row) throw new Error('Expected the saved connection')
	const readGrant = () =>
		t.db
			.prepare(
				'SELECT id, deleted_at FROM grants WHERE org_id = ? AND resource_id = ?',
			)
			.bind(orgId, row.id)
			.first<{ id: string; deleted_at: string | null }>()
	expect(await readGrant()).toBeNull()

	await t.db
		.prepare(`CREATE TRIGGER fail_creator_grant BEFORE INSERT ON grants
		BEGIN SELECT RAISE(ABORT, 'fixture grant failure'); END`)
		.run()
	await expect(t.connect('ann', t.orgs.acme)).rejects.toThrow(
		'fixture grant failure',
	)
	await t.db.prepare('DROP TRIGGER fail_creator_grant').run()

	await expect(t.connect('ann', t.orgs.acme)).resolves.toMatchObject({
		ok: true,
		credentialId: row.id,
	})
	const grant = await readGrant()
	if (!grant) throw new Error('Expected the repaired creator grant')
	const permissions = await loadPinnedConnectionPermissions(
		t.db,
		t.as('ann', t.orgs.acme, 'member').callerContext.request!,
		row.id,
	)
	expect(permissions.get(row.id)).toEqual(
		new Set([
			'integration:use',
			'integration:read',
			'integration:write',
			'integration:delete',
			'integration:manage_access',
		]),
	)
	await t.db
		.prepare('UPDATE grants SET deleted_at = ? WHERE id = ?')
		.bind(now, grant.id)
		.run()
	await expect(t.connect('ann', t.orgs.acme)).resolves.toMatchObject({
		ok: true,
		credentialId: row.id,
	})
	const { results } = await t.db
		.prepare(
			'SELECT id, deleted_at FROM grants WHERE org_id = ? AND resource_id = ?',
		)
		.bind(orgId, row.id)
		.all()
	expect(results).toEqual([{ id: grant.id, deleted_at: now }])
})

test('save refuses an app from a different org even when the caller belongs to both', async () => {
	const t = await setup()
	const original = t.as('ann', t.orgs.acme, 'member').callerContext
	const other = t.as('ann', t.orgs.other, 'member').callerContext
	const target = await resolvePinnedConnectTarget({
		env: t.env,
		request: original.request!,
		mcpUser: original.user!,
		appSlug: 'github',
	})
	if (!target.ok) throw new Error(target.error)
	await expect(
		savePinnedConnection({
			env: t.env,
			request: other.request!,
			target,
			scopes: [],
			allowedHosts: [],
			tokenRecord: fixtureTokens,
		}),
	).resolves.toMatchObject({ ok: false, status: 403 })
	await expect(
		savePinnedConnection({
			env: t.env,
			request: other.request!,
			target: { ...target, orgId: t.orgs.other.id },
			scopes: [],
			allowedHosts: [],
			tokenRecord: fixtureTokens,
		}),
	).resolves.toMatchObject({ ok: false, status: 403 })
})

test('member connection metadata can change without editing or rebinding the org OAuth app', async () => {
	const t = await setup()
	const result = await t.connect('ann', t.orgs.acme)
	if (!result.ok) throw new Error(result.error)
	const ctx = t.as('ann', t.orgs.acme, 'member') as never
	const readApp = () =>
		t.db
			.prepare('SELECT * FROM user_oauth_apps WHERE user_id = ? AND slug = ?')
			.bind(t.orgs.acme.id, 'github')
			.first()
	const before = await readApp()
	await expect(
		integrationSaveCapability.handler(
			{
				name: result.integrationName,
				authorization: {
					authorizeUrl: 'https://example.com/oauth',
					scopes: ['repo'],
				},
			},
			ctx,
		),
	).rejects.toThrow('Edit the organization OAuth app separately')
	await integrationSaveCapability.handler(
		{ name: result.integrationName, accountLabel: 'Work account' },
		ctx,
	)
	expect(await readApp()).toEqual(before)
	expect(
		await t.db
			.prepare(`SELECT id, account_label, app_slug, member_connection, connected_by_user_id
		FROM user_integrations WHERE id = ?`)
			.bind(result.credentialId)
			.first(),
	).toEqual({
		id: result.credentialId,
		account_label: 'Work account',
		app_slug: 'github',
		member_connection: 1,
		connected_by_user_id: t.ids.ann,
	})
})

test('pinned names distinguish OAuth apps with long common prefixes', async () => {
	const prefix = 'a'.repeat(60)
	const person = 'e469311c-7469-4388-bd08-080694cbba54'
	const first = await pinnedConnectionName(`${prefix}-first`, person)
	expect(first.length).toBeLessThanOrEqual(100)
	expect(first).not.toBe(await pinnedConnectionName(`${prefix}-second`, person))
	await expect(pinnedConnectionName(`${prefix}-first`, person)).resolves.toBe(
		first,
	)
})

test('member grant storage failures preserve the retryable authorization error', async () => {
	const t = await setup()
	const cause = new Error('read unavailable')
	const db = {
		prepare() {
			throw cause
		},
	} as unknown as D1Database
	await expect(
		loadPinnedConnectionPermissions(
			db,
			t.as('ann', t.orgs.acme, 'member').callerContext.request!,
		),
	).rejects.toMatchObject({ code: 'authorization_unavailable', cause })
})

test('the member can grant Use and another member and the Owner need an explicit grant', async () => {
	const t = await setup()
	const saved = await t.connect('ann', t.orgs.acme)
	if (!saved.ok) throw new Error(saved.error)
	await t.db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, 'member', ?)`,
		)
		.bind(t.orgs.acme.id, t.ids.cy, now)
		.run()
	const grant = (actor: Person, role: OrgRole, recipient: Person) =>
		accessGrantCapability.handler(
			{
				resource_type: 'credential',
				resource_id: saved.credentialId,
				subject_type: 'user',
				subject_id: t.ids[recipient],
				preset: 'use',
			} as never,
			t.as(actor, t.orgs.acme, role) as never,
		)
	const use = (person: Person, role: OrgRole) =>
		resolveCredential({
			env: t.env,
			orgId: t.orgs.acme.id,
			baseUrl: 'https://heykody.dev',
			actor: t.as(person, t.orgs.acme, role).callerContext.request,
			credential: { use: 'integration-token', name: saved.integrationName },
		})
	await expect(use('cy', 'member')).rejects.toThrow(/integration:use/)
	await expect(use('bea', 'owner')).rejects.toThrow(/integration:use/)
	await expect(grant('bea', 'owner', 'bea')).rejects.toThrow(
		/integration:manage_access/,
	)
	await grant('ann', 'member', 'cy')
	await expect(use('cy', 'member')).resolves.toBe(fixtureTokens.access_token)
	await grant('ann', 'member', 'bea')
	await expect(use('bea', 'owner')).resolves.toBe(fixtureTokens.access_token)
})

test('connecting your own account needs a live team-org binding', async () => {
	const t = await setup()
	await expect(t.connect('cy', t.orgs.acme)).resolves.toMatchObject({
		ok: false,
		status: 403,
	})
	await expect(
		t.connect('ann', { id: t.personalOf('ann'), slug: 'ann' }, 'owner'),
	).resolves.toMatchObject({ ok: false, status: 400 })
	await expect(t.connect('ann', t.orgs.other)).resolves.toMatchObject({
		ok: false,
		status: 404,
	})
})

test('a binding that ends mid-connect leaves no connection behind', async () => {
	const t = await setup()
	const ctx = t.as('ann', t.orgs.acme, 'member')
	const target = await resolvePinnedConnectTarget({
		env: t.env,
		request: ctx.callerContext.request!,
		mcpUser: ctx.callerContext.user!,
		appSlug: 'github',
	})
	if (!target.ok) throw new Error(target.error)
	await t.db
		.prepare(`DELETE FROM org_memberships WHERE org_id = ? AND user_id = ?`)
		.bind(t.orgs.acme.id, t.ids.ann)
		.run()
	stubUpstream(204)
	await expect(
		savePinnedConnection({
			env: t.env,
			request: ctx.callerContext.request!,
			target,
			scopes: ['repo'],
			allowedHosts: ['api.github.com'],
			tokenRecord: fixtureTokens,
		}),
	).rejects.toThrow('no longer belongs to this organization')
	const remaining = await t.db
		.prepare(`SELECT COUNT(*) AS n FROM user_integrations WHERE user_id = ?`)
		.bind(t.orgs.acme.id)
		.first<{ n: number }>()
	expect(remaining!.n).toBe(0)
})

test('membership ending before the creator grant batch fails connect and wipes its tokens', async () => {
	const t = await setup()
	const prepare = t.db.prepare.bind(t.db)
	const batch = t.db.batch.bind(t.db)
	let preparedCreatorGrant = false
	const prepareSpy = vi.spyOn(t.db, 'prepare').mockImplementation((sql) => {
		if (
			sql.includes('INSERT INTO grants') &&
			sql.includes('i.connected_by_user_id')
		)
			preparedCreatorGrant = true
		return prepare(sql)
	})
	const batchSpy = vi
		.spyOn(t.db, 'batch')
		.mockImplementation(async (statements) => {
			if (preparedCreatorGrant) {
				batchSpy.mockRestore()
				prepareSpy.mockRestore()
				await prepare(
					'DELETE FROM org_memberships WHERE org_id = ? AND user_id = ?',
				)
					.bind(t.orgs.acme.id, t.ids.ann)
					.run()
			}
			return batch(statements)
		})
	stubUpstream(204)
	await expect(t.connect('ann', t.orgs.acme)).rejects.toThrow(
		'no longer eligible',
	)
	expect(
		await t.db
			.prepare(
				`SELECT deleted_at, access_token_encrypted, refresh_token_encrypted
		FROM user_integrations WHERE user_id = ? AND member_connection = 1`,
			)
			.bind(t.orgs.acme.id)
			.first(),
	).toBeNull()
})

test('an org member connection cannot be shared or discovered as a personal credential', async () => {
	const t = await setup()
	const saved = await t.connect('ann', t.orgs.acme)
	if (!saved.ok) throw new Error(saved.error)
	const annHome = t.personalOf('ann')

	// The run-org predicate every resolver (placeholders, credential(),
	// createAuthenticatedFetch, refresh) applies.
	expect(await t.usableIn(t.orgs.acme.id, t.orgs.acme.id)).toBe(1)
	expect(await t.usableIn(t.orgs.acme.id, t.orgs.other.id)).toBe(1)
	expect(await t.usableIn(annHome, annHome)).toBe(0)

	await expect(
		grantPersonalCredentialToOrg({
			db: t.db,
			ownerPersonId: personIdFromStored(t.ids.ann),
			credentialId: saved.credentialId,
			orgId: t.orgs.other.id,
		}),
	).rejects.toThrow(/credential/i)
	for (const [actorPersonId, orgId] of [
		[personIdFromStored(t.ids.ann), t.orgs.other.id],
		[personIdFromStored(t.ids.ann), annHome],
		// An Owner acting in the org, another member, and Automation.
		[personIdFromStored(t.ids.bea), t.orgs.acme.id],
		[personIdFromStored(t.ids.cy), t.orgs.acme.id],
		[null, t.orgs.acme.id],
	] as const) {
		const candidates = await listPersonalCredentialCandidates({
			db: t.db,
			actorPersonId,
			orgId,
		})
		expect(candidates.map((candidate) => candidate.id)).not.toContain(
			saved.credentialId,
		)
	}
})

test('admins list members’ connections without tokens and revoke them upstream, audited in the app org', async () => {
	const t = await setup()
	const saved = await t.connect('ann', t.orgs.acme)
	if (!saved.ok) throw new Error(saved.error)
	const admin = t.as('bea', t.orgs.acme, 'owner')

	// A Member is not an admin here, even with their own connection.
	await expect(listMembers(t.as('ann', t.orgs.acme, 'member'))).rejects.toThrow(
		/integration:manage_access/,
	)
	const listed = await listMembers(admin)
	expect(listed.connections).toEqual([
		expect.objectContaining({
			credential_id: saved.credentialId,
			app_slug: 'github',
			member: expect.objectContaining({ username: 'ann' }),
		}),
	])
	const serialized = JSON.stringify(listed)
	for (const secret of [
		'fixture-access-token',
		'fixture-refresh-token',
		'fixture-client-secret',
		'repo',
	]) {
		expect(serialized).not.toContain(secret)
	}

	const fetchMock = stubUpstream(204)
	await expect(revokeMember(saved.credentialId, admin)).resolves.toEqual({
		revoked: true,
		upstream: 'revoked',
	})
	expect(fetchMock).toHaveBeenCalledTimes(1)
	expect(String((fetchMock.mock.calls[0] as Array<unknown>)[0])).toBe(
		'https://api.github.com/applications/fixture-client-id/token',
	)
	expect(
		await listPinnedConnectionsForOrg({
			db: t.db,
			pinnedOrgId: t.orgs.acme.id,
		}),
	).toEqual([])
	expect(await t.usableIn(t.personalOf('ann'), t.orgs.acme.id)).toBe(0)
	const revokedAudits = await t.audits(pinnedConnectionAuditActions.revoked)
	const wipedAudits = await t.audits(pinnedConnectionAuditActions.wiped)
	expect(revokedAudits.map((event) => event.orgId)).toEqual([t.orgs.acme.id])
	expect(wipedAudits.map((event) => event.orgId)).toEqual([t.orgs.acme.id])
	for (const event of [...revokedAudits, ...wipedAudits]) {
		expect(event.details).not.toContain('fixture-')
	}
	await expect(revokeMember(saved.credentialId, admin)).rejects.toThrow(
		/No member connection/,
	)
})

test('an upstream revoke failure still wipes the connection locally', async () => {
	const t = await setup()
	const saved = await t.connect('ann', t.orgs.acme)
	if (!saved.ok) throw new Error(saved.error)
	stubUpstream(new Error('provider unreachable'))
	consoleWarn.mockImplementation(() => {})
	await expect(
		revokeMember(saved.credentialId, t.as('bea', t.orgs.acme, 'owner')),
	).resolves.toEqual({ revoked: true, upstream: 'failed' })
	expect(await t.usableIn(t.personalOf('ann'), t.orgs.acme.id)).toBe(0)
	// Logged without any token material.
	expect(consoleWarn).toHaveBeenCalledWith(
		'pinned-connection-upstream-revoke-failed',
		expect.not.objectContaining({ accessToken: expect.anything() }),
	)
	expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain('fixture-')
})

test('leaving or removal wipes the member’s pinned connections and revokes upstream', async () => {
	const t = await setup()
	const saved = await t.connect('ann', t.orgs.acme)
	if (!saved.ok) throw new Error(saved.error)
	await t.db
		.prepare('UPDATE users SET deleted_at = ? WHERE stable_user_id = ?')
		.bind(now, t.ids.ann)
		.run()
	const fetchMock = stubUpstream(204)
	await wipePinnedConnectionsForMember({
		env: t.env,
		orgId: t.orgs.acme.id,
		personId: t.ids.ann,
		audit: null,
	})
	expect(fetchMock).toHaveBeenCalledTimes(1)
	const remaining = await t.db
		.prepare(`SELECT COUNT(*) AS n FROM user_integrations WHERE user_id = ?`)
		.bind(t.orgs.acme.id)
		.first<{ n: number }>()
	expect(remaining!.n).toBe(0)
})

test('offboarding a Member deletes the connection and its stored tokens', async () => {
	const t = await setup()
	const saved = await t.connect('ann', t.orgs.acme)
	if (!saved.ok) throw new Error(saved.error)
	const ownerGrant = () =>
		t.db
			.prepare(`SELECT g.deleted_at
		FROM grants g JOIN grant_permissions p ON p.grant_id = g.id
		WHERE g.org_id = ? AND g.resource_id = ? AND p.permission = 'integration:write'`)
			.bind(t.orgs.acme.id, saved.credentialId)
			.first()
	expect(await ownerGrant()).toEqual({ deleted_at: null })
	const readCiphertexts = () =>
		t.db
			.prepare(
				'SELECT access_token_encrypted, refresh_token_encrypted FROM user_integrations WHERE id = ?',
			)
			.bind(saved.credentialId)
			.first<{
				access_token_encrypted: string | null
				refresh_token_encrypted: string | null
			}>()
	const before = await readCiphertexts()
	expect(before?.access_token_encrypted).toBeTruthy()
	expect(before?.refresh_token_encrypted).toBeTruthy()
	const fetchMock = stubUpstream(204)
	await offboardOrgMember({
		appDb: t.db,
		env: t.env,
		orgId: t.orgs.acme.id,
		memberUserId: t.ids.ann,
		memberLeftVoluntarily: true,
	})
	expect(await readCiphertexts()).toBeNull()
	expect(await ownerGrant()).toEqual({ deleted_at: expect.any(String) })
	expect(
		await listPinnedConnectionsForOrg({
			db: t.db,
			pinnedOrgId: t.orgs.acme.id,
		}),
	).toEqual([])
	expect(fetchMock).toHaveBeenCalledTimes(1)
})

test('deleting the org app cuts members off: wiped and revoked upstream', async () => {
	const t = await setup()
	const saved = await t.connect('ann', t.orgs.acme)
	if (!saved.ok) throw new Error(saved.error)
	const fetchMock = stubUpstream(204)
	await expect(
		deleteOauthAppWithConnections({
			env: t.env,
			userId: t.orgs.acme.id,
			slug: 'github',
			audit: null,
		}),
	).resolves.toMatchObject({ deleted: true })
	expect(fetchMock).toHaveBeenCalledTimes(1)
	const remaining = await t.db
		.prepare(
			`SELECT COUNT(*) AS n FROM user_integrations WHERE app_owner_id = ?`,
		)
		.bind(t.orgs.acme.id)
		.first<{ n: number }>()
	expect(remaining!.n).toBe(0)
})

test('deleting the org app without SECRET_STORE_KEY still wipes members locally', async () => {
	const t = await setup()
	const saved = await t.connect('ann', t.orgs.acme)
	if (!saved.ok) throw new Error(saved.error)
	consoleWarn.mockImplementation(() => {})
	const fetchMock = stubUpstream(204)
	await expect(
		deleteOauthAppWithConnections({
			env: { ...t.env, SECRET_STORE_KEY: undefined } as unknown as Env,
			userId: t.orgs.acme.id,
			slug: 'github',
			audit: null,
		}),
	).resolves.toMatchObject({ deleted: true })
	// Recorded as a failed upstream revoke: the provider grant may be live.
	expect(consoleWarn).toHaveBeenCalledWith(
		'pinned-connection-upstream-revoke-failed',
		expect.objectContaining({ status: null }),
	)
	expect(fetchMock).not.toHaveBeenCalled()
	const remaining = await t.db
		.prepare(
			`SELECT COUNT(*) AS n FROM user_integrations WHERE app_owner_id = ?`,
		)
		.bind(t.orgs.acme.id)
		.first<{ n: number }>()
	expect(remaining!.n).toBe(0)
})

test('a planned wipe (org transfer) deletes nothing and revokes nothing until its batch commits', async () => {
	const t = await setup()
	const saved = await t.connect('ann', t.orgs.acme)
	if (!saved.ok) throw new Error(saved.error)
	const fetchMock = stubUpstream(204)
	const count = async () =>
		(await t.db
			.prepare(
				`SELECT COUNT(*) AS n FROM user_integrations WHERE app_owner_id = ?`,
			)
			.bind(t.orgs.acme.id)
			.first<{ n: number }>())!.n
	const plan = await planPinnedConnectionWipes({
		env: t.env,
		connections: await listPinnedConnectionsForOrg({
			db: t.db,
			pinnedOrgId: t.orgs.acme.id,
		}),
		reason: 'app_deleted',
		audit: null,
	})
	// A batch that never runs (the transfer failed) leaves the member intact.
	expect(await count()).toBe(1)
	expect(fetchMock).not.toHaveBeenCalled()
	await t.db.batch(plan.statements)
	await expect(plan.afterCommit()).resolves.toMatchObject([
		{ credentialId: saved.credentialId, wiped: true },
	])
	expect(await count()).toBe(0)
	expect(fetchMock).toHaveBeenCalledTimes(1)
})

test('placeholders, credential(), createAuthenticatedFetch and refresh resolve it only for its owner in the pinned org', async () => {
	const t = await setup()
	const saved = await t.connect('ann', t.orgs.acme)
	if (!saved.ok) throw new Error(saved.error)
	const name = saved.integrationName
	const annHome = { id: t.personalOf('ann'), slug: 'ann' }
	// Every integration surface goes through this one door.
	const resolve = (
		use: 'integration-token' | 'integration-refresh',
		org: { id: OwnerId },
		actor: ReturnType<typeof t.as> | null,
	) =>
		resolveCredential({
			env: t.env,
			orgId: org.id,
			actor: actor?.callerContext.request ?? null,
			baseUrl: 'https://heykody.dev',
			credential: { use, name },
		})

	await expect(
		resolve(
			'integration-token',
			t.orgs.acme,
			t.as('ann', t.orgs.acme, 'member'),
		),
	).resolves.toBe('fixture-access-token')

	for (const use of ['integration-token', 'integration-refresh'] as const) {
		// Ann's own runs anywhere but the pinned org.
		await expect(
			resolve(use, t.orgs.other, t.as('ann', t.orgs.other, 'member')),
		).rejects.toThrow(Error)
		const atHome = await resolve(
			use,
			annHome,
			t.as('ann', annHome, 'owner'),
		).catch((error: unknown) => error)
		expect(atHome === null || atHome instanceof Error).toBe(true)
		// The Owner, another member, and Automation (no person) in the pinned org.
		for (const actor of [
			t.as('bea', t.orgs.acme, 'owner'),
			t.as('cy', t.orgs.acme, 'member'),
			null,
		]) {
			const result = await resolve(use, t.orgs.acme, actor).catch(
				(error: unknown) => error,
			)
			expect(JSON.stringify(result ?? null)).not.toContain(
				'fixture-access-token',
			)
			expect(JSON.stringify(result ?? null)).not.toContain(
				'fixture-refresh-token',
			)
		}
	}
})

test('a plain reconnect link for a pinned connection goes back through the org app', async () => {
	const t = await setup()
	const saved = await t.connect('ann', t.orgs.acme)
	if (!saved.ok) throw new Error(saved.error)
	const home = t.as('ann', { id: t.personalOf('ann'), slug: 'ann' }, 'owner')
	await expect(
		pinnedReconnectHref({
			env: t.env,
			request: home.callerContext.request!,
			mcpUser: home.callerContext.user!,
			name: saved.integrationName,
		}),
	).resolves.toBeNull()
	const inOrg = t.as('ann', t.orgs.acme, 'member')
	await expect(
		pinnedReconnectHref({
			env: t.env,
			request: inOrg.callerContext.request!,
			mcpUser: inOrg.callerContext.user!,
			name: saved.integrationName,
		}),
	).resolves.toBe(
		`/connect/oauth?provider=github&app=github&org=${t.orgs.acme.slug}&mode=personal`,
	)
})

test('reconnecting a renamed pinned connection refreshes it under its new name', async () => {
	const t = await setup()
	const saved = await t.connect('ann', t.orgs.acme)
	if (!saved.ok) throw new Error(saved.error)
	const ownerId = t.orgs.acme.id
	await renameIntegrationConnection({
		env: t.env,
		userId: ownerId,
		credentialId: saved.credentialId,
		fromName: saved.integrationName,
		toName: 'renamed-github',
	})
	const again = await t.connect('ann', t.orgs.acme)
	expect(again).toMatchObject({
		ok: true,
		credentialId: saved.credentialId,
		integrationName: 'renamed-github',
	})
	const { results } = await t.db
		.prepare(`SELECT id, name FROM user_integrations WHERE user_id = ?`)
		.bind(ownerId)
		.all()
	expect(results).toEqual([{ id: saved.credentialId, name: 'renamed-github' }])
	expect(await t.usableIn(ownerId, t.orgs.acme.id)).toBe(1)
})

test('moving legacy connections reseals their tokens, follows stable bindings, and never regrants revoked creator access', async () => {
	const t = await setup()
	const audit = createTestOrgAuditWriter({ appDb: t.db })
	const fromOrg = t.personalOf('ann')
	const toOrg = t.orgs.acme.id
	const createLegacy = async (
		id: string,
		name: string,
		ownerOrgId: OwnerId,
		creatorId: string,
		revokedAt: string | null,
	) => {
		await t.db
			.prepare(
				`INSERT INTO user_integrations (id, user_id, name, app_owner_id, app_slug) VALUES (?, ?, ?, ?, 'github')`,
			)
			.bind(id, ownerOrgId, name, toOrg)
			.run()
		await t.db
			.prepare(
				`INSERT INTO credential_org_grants (credential_id, user_id, org_id, created_at) VALUES (?, ?, ?, ?)`,
			)
			.bind(id, creatorId, toOrg, now)
			.run()
		await t.db
			.prepare(`INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type, subject_id, created_by_user_id, origin, deleted_at, created_at, updated_at)
			VALUES (?, ?, 'credential', ?, 'user', ?, ?, 'created', ?, ?, ?)`)
			.bind(`grant-${id}`, toOrg, id, creatorId, creatorId, revokedAt, now, now)
			.run()
		await t.db
			.prepare(`INSERT INTO grant_permissions VALUES (?, 'integration:write')`)
			.bind(`grant-${id}`)
			.run()
		await persistIntegrationTokens({
			env: t.env,
			userId: ownerOrgId,
			name,
			accessToken: fixtureTokens.access_token,
			refreshToken: fixtureTokens.refresh_token,
			refreshPolicy: 'required',
			audit: null,
		})
	}
	await createLegacy('legacy-live', 'legacy-github', fromOrg, t.ids.ann, null)
	await createLegacy(
		'legacy-revoked',
		'revoked-github',
		t.personalOf('bea'),
		t.ids.bea,
		now,
	)
	await t.db
		.prepare(
			`INSERT INTO user_integrations (user_id, name, app_owner_id, app_slug) VALUES (?, 'revoked-github', ?, 'github')`,
		)
		.bind(toOrg, toOrg)
		.run()
	await t.db
		.prepare(`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at)
		VALUES ('binding', ?, 'fixture-package', 'github', 'org', '["legacy-live"]', ?, ?)`)
		.bind(toOrg, now, now)
		.run()
	const migration = {
		env: t.env,
		audit,
		limit: 5,
		rename: { 'legacy-live': 'new-github' },
	}
	const prepare = t.db.prepare.bind(t.db)
	const bounded = vi.spyOn(t.db, 'prepare').mockImplementation((sql) => {
		if ((sql.match(/UNION ALL/g) ?? []).length >= 5)
			throw new Error('too many terms in compound SELECT')
		return prepare(sql)
	})
	await expect(
		scanPinnedConnectionNameReferences(t.db, 'legacy-github'),
	).resolves.toEqual([])
	await expect(
		migratePinnedConnections({ ...migration, mode: 'dryRun' }),
	).resolves.toMatchObject({
		entries: [
			{
				credentialId: 'legacy-live',
				fromOrg,
				toOrg,
				oldName: 'legacy-github',
				newName: 'new-github',
				status: 'planned',
			},
			{
				credentialId: 'legacy-revoked',
				newName: 'github-legacy-revoked',
				status: 'planned',
			},
		],
	})
	const batch = t.db.batch.bind(t.db)
	const concurrentRefresh = vi
		.spyOn(t.db, 'batch')
		.mockImplementation(async (statements) => {
			if (statements.length > 2) {
				concurrentRefresh.mockRestore()
				await t.db
					.prepare(
						'UPDATE user_integrations SET refresh_token_encrypted = NULL WHERE id = ?',
					)
					.bind('legacy-live')
					.run()
			}
			return batch(statements)
		})
	await expect(
		migratePinnedConnections({ ...migration, mode: 'apply', limit: 1 }),
	).resolves.toMatchObject({
		entries: [
			{ status: 'blocked', reasons: ['connection_changed_or_refresh_active'] },
		],
	})
	await persistIntegrationTokens({
		env: t.env,
		userId: fromOrg,
		name: 'legacy-github',
		accessToken: fixtureTokens.access_token,
		refreshToken: fixtureTokens.refresh_token,
		refreshPolicy: 'required',
		audit: null,
	})
	await expect(
		migratePinnedConnections({ ...migration, mode: 'apply' }),
	).resolves.toMatchObject({
		entries: [{ status: 'moved' }, { status: 'moved' }],
		nextCursor: null,
	})
	await expect(
		migratePinnedConnections({ ...migration, mode: 'apply' }),
	).resolves.toEqual({ entries: [], nextCursor: null })
	bounded.mockRestore()
	expect(
		await t.db
			.prepare(
				`SELECT org_id, name, created_by FROM credentials WHERE id = 'legacy-live'`,
			)
			.first(),
	).toEqual({ org_id: toOrg, name: 'new-github', created_by: t.ids.ann })
	expect(
		await t.db
			.prepare(
				`SELECT org_id, credential_ids_json FROM credential_mappings WHERE id = 'binding'`,
			)
			.first(),
	).toEqual({ org_id: toOrg, credential_ids_json: '["legacy-live"]' })
	const permissions = (grantId: string) =>
		t.db
			.prepare(
				`SELECT permission FROM grant_permissions WHERE grant_id = ? ORDER BY permission`,
			)
			.bind(grantId)
			.all<{ permission: string }>()
			.then((r) => r.results.map((p) => p.permission))
	await expect(permissions('grant-legacy-live')).resolves.toEqual([
		'integration:delete',
		'integration:manage_access',
		'integration:read',
		'integration:use',
		'integration:write',
	])
	await expect(permissions('grant-legacy-revoked')).resolves.toEqual([
		'integration:write',
	])
	await expect(
		resolveCredential({
			env: t.env,
			orgId: toOrg,
			actor: t.as('ann', t.orgs.acme, 'member').callerContext.request,
			baseUrl: 'https://heykody.dev',
			credential: { use: 'integration-token', name: 'new-github' },
		}),
	).resolves.toBe(fixtureTokens.access_token)
})
