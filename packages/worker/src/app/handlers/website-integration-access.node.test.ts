import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { loadAccountCredentialsData } from '#app/account-credentials-data.ts'
import * as pinnedEditTarget from '#worker/credentials/credential-edit-target.ts'
import { findOAuthHostApprovalTargets } from '#app/oauth-host-approval-targets.ts'
import {
	loadAccountIntegrationByName,
	loadAccountIntegrationsData,
	loadExistingConnectionSummary,
	loadIntegrationPackageOptions,
} from '#app/account-integrations-data.ts'
import { createOrganization } from '#worker/orgs/create-organization.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { findOauthAppForProviderSetup } from '#worker/integrations/service.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import {
	createAuditTestDb,
	createTestOrgAuditWriter,
} from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { isPermissionDeniedError } from '#universal/permission-denied.ts'
import { buildAccountSecretId } from '@kody-internal/shared/account-secret-route.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { expect, test, vi } from 'vitest'
import {
	deleteAccountOauthApp,
	disconnectAccountIntegration,
	rotateAccountOauthAppCredentials,
	setAccountIntegrationUsage,
} from './account-integrations.ts'
import {
	loadDevicePendingSession,
	storeDevicePendingSession,
} from '#worker/integrations/device-flow.ts'
import { resolveTokenEndpointClientSecret } from '#worker/integrations/connect-oauth-persist.ts'
import {
	persistUserOauthAppClientSecret,
	findIntegrationCredentialId,
} from '#worker/integrations/credentials.ts'
import { refreshIntegrationTokens } from '#worker/integrations/token-refresh.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { updateOrgMemberCreation } from '#worker/orgs/member-creation.ts'
import { listCredentialsForViewer } from '#worker/credentials/credential-list.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { permissionsForGrantPreset } from '@kody-internal/shared/grant-presets.ts'
import { getIntegrationCredentialCiphertexts } from '#worker/integrations/repo.ts'
import {
	connectOAuthSchema,
	saveOAuthAppSchema,
} from '#universal/secret-mutations.ts'
import { loadConnectOauthLoaderData } from './connect-oauth.ts'
import { loadAccountMcpServersData } from '#app/account-mcp-servers-data.ts'
import { loadConnectOauthChooser } from '#app/connect-oauth-chooser.ts'
import {
	authorize,
	loadResourceListScope,
} from '#worker/authorization/authorize.ts'
import { insertMcpServerSettingRow } from '#worker/mcp-client/settings-repo.ts'
import { insertSavedPackage } from '#worker/package-registry/repo.ts'
import { setCredentialHosts } from '#app/credential-host-mutation.ts'
import { setCredentialPlacement } from '#app/credential-placement-mutation.ts'
import { renameCredentialFromWebsite } from '#app/credential-rename-mutation.ts'
import { authorizeGrantTarget } from '#mcp/capabilities/access/shared.ts'
import {
	loadOrgAppMemberConnections,
	revokeOrgAppMemberConnection,
} from './org-member-connections.ts'
import {
	connectAccountOAuth,
	pollAccountDeviceConnect,
	saveAccountOAuthApp,
	saveAccountSecret,
	saveAccountSecretAccess,
	startAccountDeviceConnect,
} from './account-secrets.ts'

vi.mock(
	'#worker/test-support/apply-all-migrations.ts',
	async (importOriginal) =>
		(
			await import('#worker/credentials/cached-migrations.test-support.ts')
		).withCachedMigrations(await importOriginal()),
)

type WebsiteUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

const now = '2026-10-12T00:00:00.000Z'
const teamSlug = 'test-team'

const githubApp = {
	provider: 'github',
	tokenUrl: 'https://github.com/login/oauth/access_token',
	authorizeUrl: 'https://github.com/login/oauth/authorize',
	apiBaseUrl: 'https://api.github.com',
	flow: 'confidential',
	clientId: 'team-github-client',
	clientSecret: 'team-github-secret',
	extraAuthorizeParams: {},
}

async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const env = {
		APP_DB: db,
		AUDIT_DB: createAuditTestDb(),
		...createInMemoryUserMeterEnv().env,
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as unknown as Env
	const people = {
		owner: testStableUserIdFromEmail('team-owner@example.com'),
		member: testStableUserIdFromEmail('team-member@example.com'),
		other: testStableUserIdFromEmail('other-member@example.com'),
		admin: testStableUserIdFromEmail('team-admin@example.com'),
	}
	for (const [username, stableUserId] of Object.entries(people)) {
		await provisionPersonalOrg(db, {
			stableUserId,
			username: `test-${username}`,
			createdAt: now,
		})
	}
	const created = await createOrganization(
		db,
		{} as Pick<Env, 'BUNDLE_ARTIFACTS_KV'>,
		{
			personId: personIdFromStored(people.owner),
			audit: createTestOrgAuditWriter(),
			slug: teamSlug,
			displayName: 'Test Team',
		},
	)
	if (!created.ok) throw new Error(created.error)
	const team = await db
		.prepare(`SELECT id FROM orgs WHERE slug = ?`)
		.bind(teamSlug)
		.first<{ id: string }>()
	const teamId = ownerIdFromStored(team!.id)
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.bind(teamId, people.member, now)
		.run()
	for (const [person, role] of [
		['other', 'member'],
		['admin', 'admin'],
	] as const) {
		await db
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)`,
			)
			.bind(teamId, people[person], role, now)
			.run()
	}

	const userFor = (
		person: keyof typeof people,
		org: { id: OwnerId; role: OrgRole } | null,
	): WebsiteUser => {
		const user = {
			userId: personIdFromStored(people[person]),
			username: `test-${person}`,
		}
		return {
			mcpUser: { ...user, email: `team-${person}@example.com` },
			request: deriveRequestContext({
				user,
				source: { kind: 'session' },
				...(org
					? {
							orgBinding: {
								org: { id: org.id, slug: teamSlug },
								role: org.role,
							},
						}
					: {}),
			}),
		} as unknown as WebsiteUser
	}
	return {
		env,
		db,
		sqlite,
		teamId,
		teamOwner: userFor('owner', { id: teamId, role: 'owner' }),
		teamMember: userFor('member', { id: teamId, role: 'member' }),
		otherMember: userFor('other', { id: teamId, role: 'member' }),
		teamAdmin: userFor('admin', { id: teamId, role: 'admin' }),
		memberPersonal: userFor('member', null),
		userFor,
	}
}

async function expectDenied(promise: Promise<unknown>, permission: string) {
	const error = await promise.then(
		() => null,
		(caught: unknown) => caught,
	)
	expect(isPermissionDeniedError(error)).toBe(true)
	expect(error).toMatchObject({ status: 403, permission })
	expect((error as Error).message).toContain(`organization`)
	expect((error as Error).message).toContain(permission)
}

const appCount = (db: D1Database, ownerId: string) =>
	db
		.prepare(`SELECT COUNT(*) AS n FROM user_oauth_apps WHERE user_id = ?`)
		.bind(ownerId)
		.first<{ n: number }>()
		.then((row) => row?.n ?? 0)

test('team members without integration:write cannot save, rotate, or delete org OAuth apps; owners and personal orgs can', async () => {
	const { env, db, teamId, teamOwner, teamMember, memberPersonal } =
		await setup()

	await expectDenied(
		saveAccountOAuthApp({ env, user: teamMember, fields: githubApp }),
		'integration:write',
	)
	expect(await appCount(db, teamId)).toBe(0)

	const saved = await saveAccountOAuthApp({
		env,
		user: teamOwner,
		fields: githubApp,
	})
	expect(saved.status).toBe(200)
	expect(await appCount(db, teamId)).toBe(1)

	const personal = await saveAccountOAuthApp({
		env,
		user: memberPersonal,
		fields: { ...githubApp, clientId: 'personal-github-client' },
	})
	expect(personal.status).toBe(200)

	await expectDenied(
		rotateAccountOauthAppCredentials({
			env,
			user: teamMember,
			appSlug: 'github',
			clientId: 'member-rotated-client',
			confirm: true,
		}),
		'integration:write',
	)
	await expectDenied(
		deleteAccountOauthApp({ env, user: teamMember, appSlug: 'github' }),
		'integration:delete',
	)
	await expectDenied(
		disconnectAccountIntegration({ env, user: teamMember, name: 'github' }),
		'integration:delete',
	)
	await expectDenied(
		startAccountDeviceConnect({
			env,
			user: teamMember,
			fields: {
				provider: 'github',
				tokenUrl: githubApp.tokenUrl,
				deviceAuthorizationUrl: 'https://github.com/login/device/code',
				clientId: 'member-device-client',
			},
		}),
		'integration:write',
	)
	expect(await appCount(db, teamId)).toBe(1)

	const deleted = await deleteAccountOauthApp({
		env,
		user: teamOwner,
		appSlug: 'github',
	})
	expect(deleted.status).toBe(200)
})

test('team members can connect through an existing org OAuth app but not create or rewrite one', async () => {
	const { env, db, teamId, teamOwner, teamMember } = await setup()
	await saveAccountOAuthApp({ env, user: teamOwner, fields: githubApp })
	const { clientSecret: _secret, ...connectFields } = githubApp
	const connect = (
		fields: Partial<typeof connectFields> & {
			clientSecret?: string
		},
	) =>
		connectAccountOAuth({
			request: new Request('https://kody.local/connect/oauth'),
			refresh: {} as never,
			env,
			user: teamMember,
			fields: {
				...connectFields,
				...fields,
				allowedHosts: ['api.github.com'],
				scopes: ['repo'],
				tokenPayload: { access_token: 'member-access-token' },
			},
		})

	await expectDenied(
		connect({ clientId: 'member-own-client' }),
		'integration:write',
	)
	await expectDenied(
		connect({ clientSecret: 'member-replacement-secret' }),
		'integration:write',
	)
	expect(await appCount(db, teamId)).toBe(1)

	const connected = await connect({})
	expect(connected.status).toBe(200)
	expect(connected.data).toMatchObject({ ok: true, integrationName: 'github' })

	await expectDenied(connect({}), 'integration:write')
})

test.each(['changed', 'removed'])(
	'a website approval to reuse a team OAuth app conflicts when the app is %s',
	async (operation) => {
		const { env, sqlite, teamId, teamOwner, teamMember } = await setup()
		await saveAccountOAuthApp({ env, user: teamOwner, fields: githubApp })
		const { clientSecret: _secret, ...fields } = githubApp
		const fetch = vi.fn(async () => {
			sqlite
				.prepare(
					operation === 'changed'
						? "UPDATE user_oauth_apps SET scope_separator=',' WHERE user_id=?"
						: 'DELETE FROM user_oauth_apps WHERE user_id=?',
				)
				.run(teamId)
			return new Response(null, { headers: { 'X-OAuth-Scopes': 'repo' } })
		})
		vi.stubGlobal('fetch', fetch)
		try {
			await expect(
				connectAccountOAuth({
					env,
					user: teamMember,
					request: new Request('https://kody.local/connect/oauth'),
					refresh: {} as never,
					fields: {
						...fields,
						allowedHosts: ['api.github.com'],
						scopes: ['repo'],
						tokenPayload: { access_token: 'fixture-access' },
					},
				}),
			).resolves.toMatchObject({
				status: 409,
				data: {
					ok: false,
					error: 'This connection changed while signing in. Please reopen it.',
				},
			})
			expect(fetch).toHaveBeenCalledTimes(1)
			expect(
				sqlite
					.prepare(
						'SELECT scope_separator FROM user_oauth_apps WHERE user_id=?',
					)
					.all(teamId),
			).toEqual(operation === 'changed' ? [{ scope_separator: ',' }] : [])
			expect(
				sqlite
					.prepare('SELECT id FROM user_integrations WHERE user_id=?')
					.all(teamId),
			).toEqual([])
		} finally {
			vi.unstubAllGlobals()
		}
	},
)

test('a Member manages only their own credential through the team OAuth app', async () => {
	const {
		env,
		db,
		teamId,
		teamOwner,
		teamMember,
		memberPersonal,
		otherMember,
		teamAdmin,
		userFor,
	} = await setup()
	const request = new Request('https://kody.local/connect/oauth')
	const connect = (
		user: WebsiteUser,
		fields: Parameters<typeof connectAccountOAuth>[0]['fields'],
	) => connectAccountOAuth({ env, user, request, refresh: {} as never, fields })
	const sharedFields = {
		...githubApp,
		scopes: ['repo'],
		allowedHosts: ['api.github.com'],
		tokenPayload: { access_token: 'fixture-shared-token' },
	}
	expect((await connect(teamOwner, sharedFields)).status).toBe(200)
	const readShared = () =>
		getIntegrationCredentialCiphertexts({
			db,
			userId: teamId,
			name: 'github',
		})
	const shared = await readShared()
	expect(shared?.accessTokenEncrypted).toBeTruthy()
	const visit = (
		user: WebsiteUser,
		query: { provider?: string; appSlug?: string; mode?: string },
	) =>
		loadConnectOauthLoaderData(
			env,
			request,
			{ orgSlug: teamSlug, ...query },
			user,
		)
	const plain = { provider: 'github' }
	expect(await visit(teamOwner, plain)).toMatchObject({
		existingConnection: { connected: true, appSlug: 'github' },
	})
	expect((await visit(teamOwner, plain)).pinnedConnect).toBeUndefined()
	const pinned = {
		orgSlug: teamSlug,
		appSlug: 'github',
		existing: null,
	}
	for (const query of [
		plain,
		{ mode: 'personal', appSlug: 'github' },
		{ mode: 'personal', provider: 'github' },
	]) {
		const loaded = await visit(teamMember, query)
		expect(loaded).toMatchObject({
			pinnedConnect: pinned,
			integration: {
				pinnedAppSlug: 'github',
				authorization: { scopes: ['repo'] },
			},
		})
		expect(loaded.existingConnection).toBeUndefined()
		expect(JSON.stringify(loaded)).not.toContain(githubApp.clientSecret)
	}
	expect(await visit(teamMember, { mode: 'personal' })).toMatchObject({
		chooser: {
			pinnedOnly: true,
			options: [{ kind: 'org-app', providerKey: 'github' }],
		},
	})
	expect(
		(await visit(teamMember, { provider: 'unknown' })).pinnedConnectError,
	).toContain('Ask an Owner')
	expect(
		(await visit(teamMember, { mode: 'personal', provider: 'unknown' }))
			.integration,
	).toBeNull()

	const { clientSecret: _secret, ...withoutSecret } = sharedFields
	await expect(connect(teamMember, withoutSecret)).rejects.toThrow(
		'Connect your own account',
	)
	const ownFields = {
		provider: 'github',
		pinnedAppSlug: 'github',
		scopes: ['read:user'],
		tokenPayload: { access_token: 'fixture-member-token' },
	}
	expect((await connect(memberPersonal, ownFields)).status).toBe(400)
	const { data } = await connect(teamMember, ownFields)
	expect(data).toMatchObject({ ok: true })
	if (!data.ok || !data.integrationName)
		throw new Error('Expected a connected credential')
	const name = data.integrationName
	const existing = (await visit(teamMember, plain)).pinnedConnect?.existing
	expect(existing?.credentialId).toBeTruthy()
	const credentialId = existing!.credentialId
	expect(
		await findOAuthHostApprovalTargets({
			env,
			request: teamMember.request,
			names: [name, 'missing'],
		}),
	).toEqual({
		unmatchedNames: ['missing'],
		targets: [
			{
				id: credentialId,
				name,
				scope: 'org',
				href: `/@${teamSlug}/-/credentials/${credentialId}#edit-hosts`,
			},
		],
	})
	const ownUser = () => userFor('member', { id: teamId, role: 'member' })
	const pinnedLookup = vi.spyOn(
		pinnedEditTarget,
		'loadPinnedCredentialEditTarget',
	)
	try {
		pinnedLookup.mockRejectedValueOnce(new Error('Pinned lookup unavailable'))
		const page = await loadAccountCredentialsData({
			env,
			user: ownUser(),
			selectedId: credentialId,
		})
		expect(pinnedLookup).not.toHaveBeenCalled()
		expect(page.credentials).toContainEqual(
			expect.objectContaining({ id: credentialId, scope: 'org' }),
		)
		expect(page.selected).toMatchObject({
			id: credentialId,
			memberOAuthAppSlug: 'github',
		})
	} finally {
		pinnedLookup.mockRestore()
	}
	expect(
		await db
			.prepare(`SELECT p.permission FROM grant_permissions p JOIN grants g ON p.grant_id = g.id
		WHERE g.org_id = ? AND g.resource_id = ? AND g.deleted_at IS NULL ORDER BY p.permission`)
			.bind(teamId, credentialId)
			.all()
			.then((result) => result.results),
	).toEqual(
		[...permissionsForGrantPreset('integration', 'manage')]
			.sort()
			.map((permission) => ({ permission })),
	)
	await expect(
		authorizeGrantTarget(
			{
				env,
				callerContext: { user: teamOwner.mcpUser, request: teamOwner.request },
			},
			'credential',
			credentialId,
		),
	).rejects.toThrow(/integration:manage_access/)
	const editHosts = (user: WebsiteUser) =>
		setCredentialHosts({
			env,
			user,
			body: { credentialId, hosts: ['uploads.github.com'] },
		})
	expect(await editHosts(memberPersonal)).toMatchObject({
		status: 404,
		data: { error: 'No credential with that id in this org.' },
	})
	expect(await editHosts(otherMember)).toMatchObject({ status: 403 })
	expect(await editHosts(teamAdmin)).toMatchObject({ status: 403 })
	expect(await editHosts(ownUser())).toMatchObject({
		status: 200,
		data: { hosts: ['uploads.github.com'] },
	})
	expect((await connect(teamMember, ownFields)).status).toBe(200)
	const afterReconnect = await visit(teamMember, plain)
	expect(afterReconnect.pinnedConnect?.existing).toEqual(existing)
	expect(afterReconnect.integration?.authorization?.scopes).toEqual([
		'read:user',
		'repo',
	])
	expect(
		await setCredentialPlacement({
			env,
			user: ownUser(),
			body: { credentialId, placement: { headers: ['Authorization'] } },
		}),
	).toMatchObject({
		status: 200,
		data: { placement: { headers: ['Authorization'] } },
	})
	expect(
		await setAccountIntegrationUsage({
			env,
			user: ownUser(),
			name,
			usageMode: 'packages',
			allowedPackageIds: ['test-package'],
		}),
	).toMatchObject({
		status: 200,
		data: { allowedPackageIds: ['test-package'] },
	})
	expect(
		await renameCredentialFromWebsite({
			env,
			user: ownUser(),
			credentialId,
			name: 'my-github',
		}),
	).toMatchObject({ status: 200, data: { name: 'my-github' } })
	for (const user of [teamOwner, teamAdmin]) {
		const metadata = await loadOrgAppMemberConnections({
			env,
			user,
			appSlug: 'github',
		})
		expect(metadata.connections).toEqual([
			expect.objectContaining({
				credentialId,
				name: 'my-github',
				hosts: expect.arrayContaining(['uploads.github.com']),
			}),
		])
		expect(metadata.connections[0]?.yours).toBe(false)
		expect(JSON.stringify(metadata)).not.toContain('fixture-member-token')
		await expect(
			authorize({ env, request: user.request }, 'integration:use', {
				type: 'credential',
				orgId: teamId,
				id: credentialId,
			}),
		).rejects.toThrow(/integration:use/)
	}
	const loadIntegrations = (user: WebsiteUser) =>
		loadAccountIntegrationsData(env, user, {
			includeSavedPackages: false,
			includePlatformCatalog: false,
		})
	expect((await loadIntegrations(teamOwner)).canWriteShared).toBe(true)
	expect((await loadIntegrations(teamMember)).canWriteShared).toBe(false)

	const home = await loadIntegrations(memberPersonal)
	expect(home.integrations).toEqual([])
	expect(
		await listCredentialsForViewer({ env, request: memberPersonal.request! }),
	).toEqual([])
	expect(
		await loadExistingConnectionSummary(env, memberPersonal, name),
	).toBeNull()
	expect(
		(await disconnectAccountIntegration({ env, user: memberPersonal, name }))
			.status,
	).toBe(404)
	expect((await visit(teamMember, plain)).pinnedConnect?.existing).toEqual(
		existing,
	)

	await db
		.prepare(`INSERT INTO users (username, email, password_hash, stable_user_id)
			VALUES ('test-member', 'team-member@example.com', 'fixture', ?)`)
		.bind(teamMember.mcpUser.userId)
		.run()
	const loadDetails = (user: WebsiteUser) =>
		loadAccountCredentialsData({ env, user, selectedId: credentialId })
	const creatorGrant = {
		subjectType: 'user',
		preset: null,
		permissions: [...permissionsForGrantPreset('integration', 'manage')].sort(),
	}
	expect(await loadDetails(ownUser())).toMatchObject({
		selected: { id: credentialId },
		selectedDirectGrants: [creatorGrant],
	})
	expect(await loadDetails(teamAdmin)).toMatchObject({
		selected: null,
		selectedDirectGrants: null,
	})
	const setConnectionOwnerRole = (role: OrgRole) =>
		db.batch([
			db
				.prepare(
					'UPDATE org_memberships SET role = ? WHERE org_id = ? AND user_id = ?',
				)
				.bind(role, teamId, teamMember.mcpUser.userId),
			db
				.prepare('UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?')
				.bind(teamId),
		])
	await setConnectionOwnerRole('admin')
	expect(
		await loadDetails(userFor('member', { id: teamId, role: 'admin' })),
	).toMatchObject({
		selectedDirectGrants: [creatorGrant],
	})
	await setConnectionOwnerRole('member')

	using _provider = vi
		.spyOn(globalThis, 'fetch')
		.mockResolvedValue(new Response(null, { status: 204 }))
	expect(
		(
			await revokeOrgAppMemberConnection({
				env,
				user: teamMember,
				credentialId: existing!.credentialId,
			})
		).data,
	).toMatchObject({ ok: true, revoked: true })
	expect((await visit(teamMember, plain)).pinnedConnect?.existing).toBeNull()
	expect(
		await db
			.prepare(
				`SELECT deleted_at FROM grants WHERE org_id = ? AND resource_id = ?`,
			)
			.bind(teamId, credentialId)
			.first(),
	).toEqual({ deleted_at: expect.any(String) })
	expect(await readShared()).toEqual(shared)
})

test('the pinned Write migration fills missing grants once and preserves manual grants and revocations', async () => {
	const {
		env,
		db,
		sqlite,
		teamId,
		teamOwner,
		teamMember,
		otherMember,
		teamAdmin,
		userFor,
	} = await setup()
	await saveAccountOAuthApp({ env, user: teamOwner, fields: githubApp })
	const credentials = []
	for (const user of [
		teamMember,
		otherMember,
		teamAdmin,
		userFor('owner', { id: teamId, role: 'owner' }),
	]) {
		sqlite
			.prepare(`INSERT INTO users (username, email, password_hash, stable_user_id, created_at, updated_at)
			VALUES (?, ?, 'fixture', ?, ?, ?)`)
			.run(
				user.mcpUser.username!,
				user.mcpUser.email,
				user.mcpUser.userId,
				now,
				now,
			)
		const person = user.mcpUser.userId
		const personalOrg = await loadPersonalOrgIdForPerson(db, person)
		const id = crypto.randomUUID()
		sqlite
			.prepare(`INSERT INTO user_integrations (id, user_id, name, app_slug, app_owner_id)
			VALUES (?, ?, 'github', 'github', ?)`)
			.run(id, personalOrg, teamId)
		sqlite
			.prepare(`INSERT INTO credential_org_grants (credential_id, user_id, org_id, created_at)
			VALUES (?, ?, ?, ?)`)
			.run(id, person, teamId, now)
		credentials.push(id)
	}
	const [missing, manual, revoked, expired] = credentials
	const legacyMigration = readFileSync(
		new URL(
			'../../../migrations/0374-pinned-credential-owner-write.sql',
			import.meta.url,
		),
		'utf8',
	)
	sqlite.exec(legacyMigration)
	sqlite
		.prepare(
			`DELETE FROM grant_permissions WHERE grant_id IN (SELECT id FROM grants WHERE resource_id = ?)`,
		)
		.run(missing!)
	sqlite.prepare(`DELETE FROM grants WHERE resource_id = ?`).run(missing!)
	sqlite
		.prepare(`UPDATE grants SET origin = 'manual' WHERE resource_id = ?`)
		.run(manual!)
	sqlite
		.prepare(`UPDATE grants SET deleted_at = ? WHERE resource_id = ?`)
		.run(now, revoked!)
	sqlite
		.prepare(`UPDATE grants SET expires_at = ? WHERE resource_id = ?`)
		.run(now, expired!)
	const readGrants = () =>
		sqlite
			.prepare(`
		SELECT g.*, p.permission FROM grants g JOIN grant_permissions p ON p.grant_id = g.id
		WHERE g.org_id = ? AND resource_type = 'credential' ORDER BY g.resource_id
	`)
			.all(teamId)
	const before = readGrants()
	sqlite.exec(legacyMigration)
	const after = readGrants()
	expect(after).toHaveLength(4)
	expect(after.filter((row) => row.resource_id !== missing)).toEqual(before)
	expect(after.find((row) => row.resource_id === missing)).toMatchObject({
		origin: 'created',
		preset: null,
		permission: 'integration:write',
		subject_id: teamMember.mcpUser.userId,
	})
	const epoch = () =>
		sqlite.prepare('SELECT access_epoch FROM orgs WHERE id = ?').get(teamId)
	const afterEpoch = epoch()
	sqlite.exec(legacyMigration)
	expect(readGrants()).toEqual(after)
	expect(epoch()).toEqual(afterEpoch)
})

test('an OAuth app saved in one org is never prefilled or returned for another org', async () => {
	const { env, teamId, teamOwner, memberPersonal } = await setup()
	await saveAccountOAuthApp({ env, user: teamOwner, fields: githubApp })
	const personalOrgId = memberPersonal.request!.org.id

	expect(
		await findOauthAppForProviderSetup({ env, userId: teamId, name: 'github' }),
	).toMatchObject({ clientId: githubApp.clientId })
	for (const name of ['github', 'github-work']) {
		expect(
			await findOauthAppForProviderSetup({
				env,
				userId: personalOrgId,
				name,
			}),
		).toBeNull()
	}
	expect(
		await loadAccountIntegrationByName(env, teamOwner, 'github-work', {
			appSlug: 'github',
		}),
	).toMatchObject({ clientId: githubApp.clientId })
	const ownerPersonal = {
		...teamOwner,
		request: deriveRequestContext({
			user: teamOwner.mcpUser,
			source: { kind: 'session' },
		}),
	} as WebsiteUser
	for (const user of [ownerPersonal, memberPersonal]) {
		const found = await loadAccountIntegrationByName(env, user, 'github-work', {
			appSlug: 'github',
		})
		expect(found?.clientId ?? null).not.toBe(githubApp.clientId)
	}
})

test('a device poll rechecks connect access before persisting tokens', async () => {
	const { env: baseEnv, teamId, teamOwner, teamMember } = await setup()
	const env = { ...baseEnv, OAUTH_KV: createMemoryKvNamespace().kv } as Env
	await saveAccountOAuthApp({ env, user: teamOwner, fields: githubApp })
	const sessionId = 'member-device-session'
	// Started while allowed; the team's app or connection changed before approval.
	await storeDevicePendingSession({
		env,
		sessionId,
		session: {
			userId: teamId,
			deviceCode: 'device-code',
			intervalSeconds: 5,
			expiresAtMs: Date.now() + 600_000,
			nextPollAtMs: 0,
			provider: 'github',
			platformAppSlug: null,
			tokenUrl: githubApp.tokenUrl,
			apiBaseUrl: githubApp.apiBaseUrl,
			authorizeUrl: null,
			deviceAuthorizationUrl: 'https://github.com/login/device/code',
			flow: 'device',
			usePkce: null,
			clientId: 'member-device-client',
			tokenExchangeStyle: null,
			allowedHosts: ['api.github.com'],
			scopes: ['repo'],
			scopeSeparator: null,
			extraAuthorizeParams: {},
			clientSecret: null,
			connectTarget: null,
			approvedTokenPayload: { access_token: 'member-device-token' },
		},
	})

	await expectDenied(
		pollAccountDeviceConnect({ env, user: teamMember, fields: { sessionId } }),
		'integration:write',
	)
	expect(
		await loadDevicePendingSession({ env, userId: teamId, sessionId }),
	).toMatchObject({
		approvedTokenPayload: { access_token: 'member-device-token' },
	})
	const connections = await env.APP_DB.prepare(
		`SELECT COUNT(*) AS n FROM user_integrations WHERE user_id = ?`,
	)
		.bind(teamId)
		.first<{ n: number }>()
	expect(connections?.n ?? 0).toBe(0)
})

test('a device poll does not write a start-time app secret over a rotated one', async () => {
	const { env: baseEnv, teamId, teamOwner, teamMember } = await setup()
	const env = { ...baseEnv, OAUTH_KV: createMemoryKvNamespace().kv } as Env
	const deviceAuthorizationUrl = 'https://github.com/login/device/code'
	await saveAccountOAuthApp({
		env,
		user: teamOwner,
		fields: { ...githubApp, flow: 'device', deviceAuthorizationUrl },
	})
	const sessionId = 'owner-device-session'
	await storeDevicePendingSession({
		env,
		sessionId,
		session: {
			userId: teamId,
			deviceCode: 'device-code',
			intervalSeconds: 5,
			expiresAtMs: Date.now() + 600_000,
			nextPollAtMs: 0,
			provider: 'github',
			platformAppSlug: null,
			tokenUrl: githubApp.tokenUrl,
			apiBaseUrl: githubApp.apiBaseUrl,
			authorizeUrl: githubApp.authorizeUrl,
			deviceAuthorizationUrl,
			flow: 'device',
			usePkce: null,
			clientId: githubApp.clientId,
			tokenExchangeStyle: null,
			allowedHosts: ['api.github.com'],
			scopes: ['repo'],
			scopeSeparator: null,
			extraAuthorizeParams: {},
			// Read from the saved app at start; the owner rotated it since.
			clientSecret: 'stale-start-secret',
			clientSecretFromInput: false,
			connectTarget: null,
			approvedTokenPayload: { access_token: 'owner-device-token' },
		},
	})

	const session = await loadDevicePendingSession({
		env,
		userId: teamId,
		sessionId,
	})
	if (!session) throw new Error('Missing approval')
	// A supplied replacement secret still requires app write at poll time.
	const rotation = sessionId + '-rotation'
	await storeDevicePendingSession({
		env,
		sessionId: rotation,
		session: { ...session, clientSecretFromInput: true },
	})
	await expectDenied(
		pollAccountDeviceConnect({
			env,
			user: teamMember,
			fields: { sessionId: rotation },
		}),
		'integration:write',
	)
	await pollAccountDeviceConnect({
		env,
		user: teamOwner,
		fields: { sessionId },
	})
	expect(
		await resolveTokenEndpointClientSecret({
			env,
			userId: teamId,
			provider: 'github',
			clientId: githubApp.clientId,
			tokenUrl: githubApp.tokenUrl,
			deviceAuthorizationUrl,
		}),
	).toBe(githubApp.clientSecret)
})

test('Members add team secrets and OAuth connections unless an Owner turns member credentials off', async () => {
	const { env, db, teamId, teamOwner, teamMember, userFor } = await setup()
	await saveAccountOAuthApp({ env, user: teamOwner, fields: githubApp })
	const { clientSecret: _secret, ...connectFields } = githubApp
	const connect = (user: WebsiteUser, name: string) =>
		connectAccountOAuth({
			request: new Request('https://kody.local/connect/oauth'),
			refresh: {} as never,
			env,
			user,
			fields: {
				...connectFields,
				integrationName: name,
				allowedHosts: ['api.github.com'],
				scopes: ['repo'],
				tokenPayload: { access_token: `${name}-access-token` },
			} as never,
		})
	const saveSecret = (user: WebsiteUser, name: string, currentId?: string) =>
		saveAccountSecret({
			request: new Request('https://kody.local/connect/secrets'),
			env,
			user,
			fields: {
				...(currentId ? { currentId } : {}),
				name,
				scope: 'user',
				value: `${name}-value`,
				description: '',
				allowedHosts: [],
				allowedPackages: [],
				placement: null,
			} as never,
		})

	const memberSecret = await saveSecret(teamMember, 'memberDefaultKey')
	expect(memberSecret.data).toMatchObject({ ok: true })
	const memberSecretId = buildAccountSecretId({
		name: 'memberDefaultKey',
		scope: 'user',
		packageId: null,
	})

	const turnedOff = await updateOrgMemberCreation(db, {
		orgId: teamId,
		credentials: false,
		audit: createTestOrgAuditWriter({ appDb: db }),
	})
	expect(turnedOff).toMatchObject({ ok: true, changed: true })
	// A request context keeps the access it compiled, so take a new one, as
	// the next website request would.
	const nextMember = userFor('member', { id: teamId, role: 'member' })

	const deniedSecret = await saveSecret(nextMember, 'memberOffKey').catch(
		(error: unknown) => error,
	)
	expect(deniedSecret).toMatchObject({
		status: 403,
		permission: 'secret:create',
	})
	expect(isPermissionDeniedError(deniedSecret)).toBe(true)
	expect((deniedSecret as Error).message).toContain(
		'Members can create credentials',
	)
	await expectDenied(connect(nextMember, 'github'), 'integration:create')

	// Updating a secret the member already made still works.
	expect(
		(await saveSecret(nextMember, 'memberDefaultKey', memberSecretId)).data,
	).toMatchObject({ ok: true })
	// Owners always can.
	expect((await saveSecret(teamOwner, 'ownerKey')).data).toMatchObject({
		ok: true,
	})
	expect((await connect(teamOwner, 'github')).status).toBe(200)

	// Changing a secret someone else made needs Write on it, as in secretSet.
	const ownerSecretId = buildAccountSecretId({
		name: 'ownerKey',
		scope: 'user',
		packageId: null,
	})
	const deniedUpdate = await saveSecret(nextMember, 'ownerKey', ownerSecretId)
	expect(deniedUpdate).toMatchObject({
		status: 403,
		data: {
			ok: false,
			error: expect.stringContaining('You need Write on this credential'),
		},
	})
})

test('a stored client secret only resolves for its own app, client ID, endpoints, and exchange style', async () => {
	const { env, teamId, teamOwner } = await setup()
	await saveAccountOAuthApp({ env, user: teamOwner, fields: githubApp })
	const resolve = (fields: {
		provider?: string
		clientId?: string
		tokenUrl?: string
		clientSecret?: string
		tokenExchangeStyle?: 'basic-form'
	}) =>
		resolveTokenEndpointClientSecret({
			env,
			userId: teamId,
			provider: fields.provider ?? 'github',
			clientId: fields.clientId ?? githubApp.clientId,
			tokenUrl: fields.tokenUrl ?? githubApp.tokenUrl,
			clientSecret: fields.clientSecret ?? null,
			tokenExchangeStyle: fields.tokenExchangeStyle,
		})

	expect(await resolve({})).toBe(githubApp.clientSecret)
	expect(await resolve({ tokenUrl: 'https://elsewhere.example/token' })).toBe(
		null,
	)
	expect(await resolve({ clientId: 'other-client' })).toBe(null)
	expect(await resolve({ provider: 'github-work' })).toBe(null)
	expect(await resolve({ tokenExchangeStyle: 'basic-form' })).toBe(null)
	expect(await resolve({ clientSecret: 'inline-secret' })).toBe('inline-secret')
	// The app was saved with no device authorization endpoint, so its secret
	// never goes to one.
	expect(
		await resolveTokenEndpointClientSecret({
			env,
			userId: teamId,
			provider: 'github',
			clientId: githubApp.clientId,
			tokenUrl: githubApp.tokenUrl,
			deviceAuthorizationUrl: 'https://elsewhere.example/device',
		}),
	).toBe(null)
})

const otherTokenUrl = 'https://elsewhere.example/token'
const { clientSecret: _githubSecret, ...githubAppWithoutSecret } = githubApp

async function setupStoredSecret() {
	const ctx = await setup()
	const secretFor = (tokenUrl: string, clientId = githubApp.clientId) =>
		resolveTokenEndpointClientSecret({
			env: ctx.env,
			userId: ctx.teamId,
			provider: 'github',
			clientId,
			tokenUrl,
		})
	const save = async (fields: Record<string, unknown>) =>
		(
			await saveAccountOAuthApp({
				env: ctx.env,
				user: ctx.teamOwner,
				fields: fields as never,
			})
		).data
	const connect = async (fields: Record<string, unknown>) =>
		(
			await connectAccountOAuth({
				request: new Request('https://kody.local/connect/oauth'),
				refresh: {} as never,
				env: ctx.env,
				user: ctx.teamOwner,
				fields: {
					...githubAppWithoutSecret,
					allowedHosts: ['api.github.com'],
					scopes: ['repo'],
					tokenPayload: { access_token: 'owner-access-token' },
					...fields,
				} as never,
			})
		).data
	const rotate = async (fields: { clientId: string; clientSecret?: string }) =>
		(
			await rotateAccountOauthAppCredentials({
				env: ctx.env,
				user: ctx.teamOwner,
				appSlug: 'github',
				confirm: true,
				...fields,
			})
		).data
	expect(await save(githubApp)).toMatchObject({ ok: true })
	const appRows = () =>
		ctx.db
			.prepare('SELECT * FROM user_oauth_apps WHERE user_id = ?')
			.bind(ctx.teamId)
			.all()
	return { secretFor, save, connect, rotate, appRows }
}

test('re-saving an unchanged OAuth app keeps its stored client secret', async () => {
	const { secretFor, save } = await setupStoredSecret()
	expect(await save(githubAppWithoutSecret)).toMatchObject({
		ok: true,
		app: { slug: 'github', hasClientSecret: true },
	})
	expect(await secretFor(githubApp.tokenUrl)).toBe(githubApp.clientSecret)
})

test('editing a selected OAuth app to match another app writes only the selected slug', async () => {
	const { env, db, teamOwner, teamId } = await setup()
	const save = (fields: unknown) =>
		saveAccountOAuthApp({
			env,
			user: teamOwner,
			fields: saveOAuthAppSchema.parse(fields),
		})
	await save(githubApp)
	const appSlug = 'github-second'
	const oldClientId = 'second-client'
	expect(
		await save({
			...githubApp,
			provider: appSlug,
			clientId: oldClientId,
			clientSecret: 'original-second-secret',
		}),
	).toMatchObject({ status: 200, data: { app: { slug: appSlug } } })
	const readApps = () =>
		db
			.prepare('SELECT * FROM user_oauth_apps WHERE user_id = ? ORDER BY slug')
			.bind(teamId)
			.all()
	const before = await readApps()
	const fields = { ...githubAppWithoutSecret, provider: appSlug, appSlug }
	expect(await save(fields)).toMatchObject({
		status: 400,
		data: { error: expect.stringContaining('Nothing was changed.') },
	})
	expect(await readApps()).toEqual(before)

	expect(
		await save({ ...fields, clientSecret: 'replacement-second-secret' }),
	).toMatchObject({
		status: 200,
		data: { app: { slug: appSlug, clientId: githubApp.clientId } },
	})
	expect((await readApps()).results[0]).toEqual(before.results[0])
	expect(
		await resolveTokenEndpointClientSecret({
			env,
			userId: teamId,
			provider: appSlug,
			appSlug,
			clientId: githubApp.clientId,
			tokenUrl: githubApp.tokenUrl,
		}),
	).toBe('replacement-second-secret')
})

test('adding another account with different credentials leaves the in-use OAuth app unchanged', async () => {
	const { appRows, connect, save, secretFor } = await setupStoredSecret()
	expect(await connect({ appSlug: 'github' })).toMatchObject({ ok: true })
	const before = await appRows()
	const setupFields = {
		...githubAppWithoutSecret,
		provider: 'github-another',
		appSlug: 'github',
		clientId: 'another-client',
	}
	expect(await save(setupFields)).toMatchObject({
		ok: false,
		error: expect.stringContaining('Nothing was changed.'),
	})
	expect(await appRows()).toEqual(before)
	expect(
		await save({ ...setupFields, clientSecret: 'another-secret' }),
	).toMatchObject({
		ok: true,
		app: { slug: 'github-another', clientId: 'another-client' },
	})
	expect(
		await connect({ ...setupFields, appSlug: 'github-another' }),
	).toMatchObject({ ok: true, integrationName: 'github-another' })
	expect((await appRows()).results).toEqual(
		expect.arrayContaining(before.results),
	)
	expect(await secretFor(githubApp.tokenUrl)).toBe(githubApp.clientSecret)
})

test('the OAuth callback attaches to the selected app even when another app has the same effective exchange style', async () => {
	const { db, env, teamId, teamOwner } = await setup()
	expect(
		await saveAccountOAuthApp({
			env,
			user: teamOwner,
			fields: githubAppWithoutSecret,
		}),
	).toMatchObject({ data: { ok: true, app: { slug: 'github' } } })
	await db
		.prepare(
			`INSERT INTO user_oauth_apps (
				user_id, slug, provider, client_id, token_url, authorize_url, api_base_url,
				flow, token_exchange_style, created_at, updated_at
			)
			SELECT user_id, ?, provider, client_id, token_url, authorize_url, api_base_url,
				flow, 'form', created_at, updated_at
			FROM user_oauth_apps WHERE user_id = ? AND slug = ?`,
		)
		.bind('github-selected', teamId, 'github')
		.run()
	await persistUserOauthAppClientSecret({
		env,
		userId: teamId,
		slug: 'github-selected',
		value: githubApp.clientSecret,
	})
	const name = 'github-new-connection'
	const fields = connectOAuthSchema.parse({
		...githubAppWithoutSecret,
		provider: name,
		appSlug: 'github-selected',
		tokenExchangeStyle: 'form',
		allowedHosts: ['api.github.com'],
		scopes: ['repo'],
		tokenPayload: {
			access_token: 'fixture-access-token',
			refresh_token: 'fixture-refresh-token',
		},
	})
	expect(
		await connectAccountOAuth({
			request: new Request('https://kody.local/connect/oauth'),
			refresh: {} as never,
			env,
			user: teamOwner,
			fields,
		}),
	).toMatchObject({ status: 200, data: { refreshTokenSaved: true } })
	expect(
		await db
			.prepare(
				'SELECT app_slug FROM user_integrations WHERE user_id = ? AND name = ?',
			)
			.bind(teamId, name)
			.first(),
	).toEqual({ app_slug: 'github-selected' })
	const fetchMock = vi
		.spyOn(globalThis, 'fetch')
		.mockResolvedValue(
			Response.json({ access_token: 'fixture-refreshed-token' }),
		)
	try {
		await expect(
			refreshIntegrationTokens({ env, userId: teamId, name }),
		).resolves.toMatchObject({
			refreshed: true,
		})
		expect(fetchMock).toHaveBeenCalledWith(
			githubApp.tokenUrl,
			expect.objectContaining({
				body: expect.stringContaining('client_secret=team-github-secret'),
			}),
		)
	} finally {
		fetchMock.mockRestore()
	}
})

test.each([undefined, 'github'])(
	'a reconnect with app slug %s keeps the shared app when consent parameters change',
	async (appSlug) => {
		const { connect, appRows } = await setupStoredSecret()
		expect(await connect({})).toMatchObject({ ok: true })
		expect(await connect({ provider: 'github-second' })).toMatchObject({
			ok: true,
		})
		const before = await appRows()
		expect(
			await connect({
				provider: 'github-second',
				appSlug,
				scopeSeparator: ',',
				scopes: ['read:user'],
				extraAuthorizeParams: {
					prompt: 'consent',
					login_hint: 'account@example.test',
				},
			}),
		).toMatchObject({ ok: true, accessTokenSaved: true })
		expect(await appRows()).toEqual(before)
	},
)

test('a merged public app prefill saves a connection without selecting a family slug', async () => {
	const { db, env, teamId, teamOwner } = await setup()
	for (const [suffix, apiBaseUrl] of [
		['one', 'https://one.example.test'],
		['two', 'https://two.example.test'],
	]) {
		expect(
			await saveAccountOAuthApp({
				env,
				user: teamOwner,
				fields: {
					...githubAppWithoutSecret,
					provider: `github-${suffix}`,
					flow: 'pkce',
					apiBaseUrl,
				},
			}),
		).toMatchObject({ status: 200 })
	}
	const name = 'github-new'
	const prefill = await loadAccountIntegrationByName(env, teamOwner, name)
	expect(prefill).toMatchObject({
		appSlug: '',
		clientId: githubApp.clientId,
		tokenUrl: githubApp.tokenUrl,
		apiBaseUrl: null,
	})
	expect(
		await connectAccountOAuth({
			request: new Request('https://kody.local/connect/oauth'),
			refresh: {} as never,
			env,
			user: teamOwner,
			fields: connectOAuthSchema.parse({
				...prefill,
				provider: name,
				appSlug: prefill?.appSlug || undefined,
				authorizeUrl: prefill?.authorization?.authorizeUrl,
				tokenPayload: { access_token: 'fixture-access-token' },
			}),
		}),
	).toMatchObject({ status: 200, data: { integrationName: name } })
	expect(
		await db
			.prepare(
				'SELECT app_slug FROM user_integrations WHERE user_id = ? AND name = ?',
			)
			.bind(teamId, name)
			.first(),
	).toEqual({ app_slug: name })
})

test.each([
	['canva', 'https://api.canva.com/rest/v1/oauth/token', 'basic-form'],
	['notion', 'https://api.notion.com/v1/oauth/token', 'basic-json'],
] as const)(
	'%s keeps an explicit form exchange distinct from its host default',
	async (provider, tokenUrl, defaultStyle) => {
		const { env, teamId, teamOwner } = await setup()
		const fields = { ...githubAppWithoutSecret, provider, tokenUrl }
		expect(
			await saveAccountOAuthApp({
				env,
				user: teamOwner,
				fields: {
					...fields,
					tokenExchangeStyle: 'form',
					clientSecret: 'fixture-secret',
				},
			}),
		).toMatchObject({ data: { ok: true, app: { tokenExchangeStyle: 'form' } } })
		const resolve = (tokenExchangeStyle: 'form' | typeof defaultStyle) =>
			resolveTokenEndpointClientSecret({
				env,
				userId: teamId,
				provider,
				clientId: fields.clientId,
				tokenUrl,
				tokenExchangeStyle,
			})
		expect(await resolve('form')).toBe('fixture-secret')
		expect(await resolve(defaultStyle)).toBeNull()
		expect(
			await saveAccountOAuthApp({ env, user: teamOwner, fields }),
		).toMatchObject({
			data: {
				ok: false,
				error: expect.stringContaining('Nothing was changed.'),
			},
		})
		expect(await resolve('form')).toBe('fixture-secret')
	},
)

test.each([
	{ tokenUrl: otherTokenUrl },
	{ deviceAuthorizationUrl: 'https://other.example/device' },
	{ authorizeUrl: 'https://other.example/authorize' },
	{ tokenExchangeStyle: 'basic-form' },
])(
	'changing a saved OAuth app endpoint or exchange style requires the secret again (%j)',
	async (change) => {
		const { secretFor, save, appRows } = await setupStoredSecret()
		const before = await appRows()
		expect(await save({ ...githubAppWithoutSecret, ...change })).toMatchObject({
			ok: false,
			error: expect.stringContaining('Nothing was changed.'),
		})
		expect(await appRows()).toEqual(before)
		expect(await secretFor(githubApp.tokenUrl)).toBe(githubApp.clientSecret)
		const original = await save(githubAppWithoutSecret)
		expect(original).toMatchObject({
			ok: true,
			app: {
				slug: 'github',
				hasClientSecret: true,
				tokenUrl: githubApp.tokenUrl,
				authorizeUrl: githubApp.authorizeUrl,
				deviceAuthorizationUrl: null,
				tokenExchangeStyle: null,
			},
		})
		expect(
			await save({
				...githubApp,
				...change,
				clientSecret: 'replacement-secret',
			}),
		).toMatchObject({
			ok: true,
			app: { slug: 'github', hasClientSecret: true, ...change },
		})
	},
)

test('an Admin cannot reuse another app secret when saving a new device app', async () => {
	const { env, teamId, teamOwner, teamAdmin } = await setup()
	await saveAccountOAuthApp({ env, user: teamOwner, fields: githubApp })
	const deviceAuthorizationUrl = 'https://other.example/device'
	const fields = {
		...githubAppWithoutSecret,
		provider: 'other-device',
		flow: 'device',
		deviceAuthorizationUrl,
	}
	const saved = await saveAccountOAuthApp({ env, user: teamAdmin, fields })
	expect(saved.data).toMatchObject({
		ok: true,
		app: { slug: fields.provider, hasClientSecret: false },
	})
	expect(
		await resolveTokenEndpointClientSecret({
			env,
			userId: teamId,
			provider: fields.provider,
			clientId: fields.clientId,
			tokenUrl: fields.tokenUrl,
			deviceAuthorizationUrl,
		}),
	).toBeNull()
})

test('connecting through another token URL does not copy a stored secret onto that app', async () => {
	const { secretFor, connect } = await setupStoredSecret()
	expect(await connect({})).toMatchObject({ ok: true })
	expect(await connect({ provider: 'github-two' })).toMatchObject({ ok: true })
	await expect(
		connect({ tokenUrl: otherTokenUrl, replaceLiveConnection: true }),
	).rejects.toThrow('Nothing was changed.')
	expect(await secretFor(otherTokenUrl)).toBe(null)
	expect(await secretFor(githubApp.tokenUrl)).toBe(githubApp.clientSecret)
})

test('rotating an app client id keeps only a secret entered with it', async () => {
	const { secretFor, rotate } = await setupStoredSecret()
	expect(await rotate({ clientId: 'rotated-github-client' })).toMatchObject({
		ok: true,
		app: { clientId: 'rotated-github-client', hasClientSecret: false },
	})
	expect(await secretFor(githubApp.tokenUrl, 'rotated-github-client')).toBe(
		null,
	)
	expect(
		await rotate({
			clientId: 'next-github-client',
			clientSecret: 'next-github-secret',
		}),
	).toMatchObject({
		ok: true,
		app: { clientId: 'next-github-client', hasClientSecret: true },
	})
	expect(await secretFor(githubApp.tokenUrl, 'next-github-client')).toBe(
		'next-github-secret',
	)
})

test('a saved client secret only backs the authorization_code exchange', async () => {
	const { env, teamOwner } = await setup()
	await saveAccountOAuthApp({ env, user: teamOwner, fields: githubApp })
	const { exchangeAccountOAuthToken } = await import('./account-secrets.ts')
	const result = await exchangeAccountOAuthToken({
		env,
		user: teamOwner,
		fields: {
			provider: 'github',
			tokenUrl: githubApp.tokenUrl,
			flow: 'confidential',
			params: new URLSearchParams({
				grant_type: 'client_credentials',
				client_id: githubApp.clientId,
			}).toString(),
		} as never,
	})
	expect(result.status).toBe(400)
	expect(result.data).toMatchObject({
		ok: false,
		error: 'Only the authorization_code grant is allowed.',
	})
})

test('browser code exchange can use the saved secret when the app also has a device URL', async () => {
	const { env, teamOwner, teamId } = await setup()
	const deviceAuthorizationUrl = 'https://github.com/login/device/code'
	await saveAccountOAuthApp({
		env,
		user: teamOwner,
		fields: { ...githubApp, deviceAuthorizationUrl },
	})
	const fetchMock = vi
		.spyOn(globalThis, 'fetch')
		.mockResolvedValue(Response.json({ access_token: 'fixture-access-token' }))
	try {
		const { exchangeAccountOAuthToken } = await import('./account-secrets.ts')
		const result = await exchangeAccountOAuthToken({
			env,
			user: teamOwner,
			fields: {
				provider: 'github',
				tokenUrl: githubApp.tokenUrl,
				flow: 'confidential',
				params: new URLSearchParams({
					grant_type: 'authorization_code',
					client_id: githubApp.clientId,
					code: 'fixture-code',
				}).toString(),
			},
		})
		expect(result.status).toBe(200)
		expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
			githubApp.tokenUrl,
			expect.objectContaining({
				body: expect.stringContaining('client_secret=team-github-secret'),
			}),
		)
		expect(
			await resolveTokenEndpointClientSecret({
				env,
				userId: teamId,
				provider: 'github',
				clientId: githubApp.clientId,
				tokenUrl: githubApp.tokenUrl,
				deviceAuthorizationUrl: 'https://github.com/login/device/other',
			}),
		).toBeNull()
	} finally {
		fetchMock.mockRestore()
	}
})

test('website integration, MCP server, and package reads only list what the caller can read', async () => {
	const { env, db, sqlite, teamId, teamOwner, otherMember, userFor } =
		await setup()
	const request = new Request('https://kody.local/connect/oauth')
	expect(
		(
			await connectAccountOAuth({
				env,
				user: teamOwner,
				request,
				refresh: {} as never,
				fields: {
					...githubApp,
					scopes: ['repo'],
					allowedHosts: ['api.github.com'],
					tokenPayload: { access_token: 'fixture-shared-token' },
				},
			})
		).status,
	).toBe(200)
	const credentialId = (await findIntegrationCredentialId({
		env,
		userId: teamId,
		name: 'github',
	}))!
	await insertMcpServerSettingRow({
		db,
		row: {
			id: 'team-mcp-server',
			user_id: teamId,
			name: 'linear',
			url: 'https://mcp.example.com/mcp',
			enabled: true,
			logo_key: null,
			logo_content_type: null,
			logo_source: null,
			favicon_source_host: null,
			usage_mode: 'any',
			allowedPackageIds: [],
			last_error: null,
		},
	})
	await insertSavedPackage(
		db,
		{
			id: 'team-package',
			user_id: teamId,
			name: '@test-team/tools',
			kody_id: 'tools',
			description: 'test package',
			tags_json: '[]',
			search_text: null,
			source_id: 'source-team-package',
			has_app: 0,
			has_skills: 0,
			hidden: 0,
			is_private: 1,
			created_at: now,
			updated_at: now,
		},
		null,
		{ stamp: false },
	)
	const grantRead = (
		resourceType: 'credential' | 'package',
		resourceId: string,
		permission: string,
	) => {
		const grantId = `grant-${resourceId}`
		sqlite
			.prepare(
				`INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type,
				   subject_id, preset, created_by_user_id, created_at, updated_at)
				 VALUES (?, ?, ?, ?, 'user', ?, 'read', ?, ?, ?)`,
			)
			.run(
				grantId,
				teamId,
				resourceType,
				resourceId,
				otherMember.mcpUser.userId,
				teamOwner.mcpUser.userId,
				now,
				now,
			)
		sqlite
			.prepare(
				`INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?)`,
			)
			.run(grantId, permission)
		sqlite
			.prepare(`UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?`)
			.run(teamId)
	}
	const read = async (user: WebsiteUser) => {
		const integrations = await loadAccountIntegrationsData(env, user, {
			includeSavedPackages: true,
		})
		const mcp = await loadAccountMcpServersData({ env, user })
		return {
			integrations: integrations.integrations.map((entry) => entry.name),
			apps: integrations.apps.map((app) => ({
				slug: app.slug,
				connections: app.connections.map((entry) => entry.name),
				count: app.connectionCount,
			})),
			packages: integrations.savedPackages.map((entry) => entry.id),
			lookup: (await loadAccountIntegrationByName(env, user, 'github'))?.name,
			summary: (await loadExistingConnectionSummary(env, user, 'github'))
				?.appSlug,
			servers: mcp.servers.map((server) => server.id),
			usagePackages: mcp.savedPackages.map((entry) => entry.id),
			packageOptions: (await loadIntegrationPackageOptions(env, user)).map(
				(entry) => entry.id,
			),
		}
	}
	const everything = {
		integrations: ['github'],
		apps: [{ slug: 'github', connections: ['github'], count: 1 }],
		packages: ['team-package'],
		lookup: 'github',
		summary: 'github',
		servers: ['team-mcp-server'],
		usagePackages: ['team-package'],
		packageOptions: ['team-package'],
	}
	expect(await read(teamOwner)).toEqual(everything)
	expect(await read(otherMember)).toEqual({
		integrations: [],
		apps: [{ slug: 'github', connections: [], count: 0 }],
		packages: [],
		lookup: undefined,
		summary: undefined,
		servers: [],
		usagePackages: [],
		packageOptions: [],
	})
	const chooser = await loadConnectOauthChooser({
		env,
		userId: teamId,
		listScope: await loadResourceListScope(
			{ env, request: otherMember.request },
			'integration:read',
			'credential',
		),
	})
	expect(chooser.options.some((option) => option.kind === 'connection')).toBe(
		false,
	)
	const readApprovalPackages = async (user: WebsiteUser) =>
		(
			await loadAccountMcpServersData({
				env,
				user,
				packageOptions: { approvalPackageId: ' team-package ' },
			})
		).savedPackages
	expect(await readApprovalPackages(otherMember)).toEqual([])

	grantRead('credential', credentialId, 'integration:read')
	grantRead('credential', 'team-mcp-server', 'integration:read')
	grantRead('package', 'team-package', 'package:read')
	// Effective permissions are memoized per request; a new page load re-reads grants.
	const grantedMember = userFor('other', { id: teamId, role: 'member' })
	expect(await read(grantedMember)).toEqual(everything)
	expect(await readApprovalPackages(grantedMember)).toEqual([
		{ id: 'team-package', kodyId: 'tools' },
	])
})

test('credential detail changes package access without a value', async () => {
	const { env, teamOwner: user, teamId: userId, teamMember } = await setup()
	const request = new Request('https://kody.local/credentials')
	const fields = {
		name: 'accessKey',
		scope: 'user' as const,
		allowedHosts: ['example.com'],
		allowedPackages: ['pkg_one'],
		value: '',
	}
	const save = (value: string) =>
		saveAccountSecret({
			env,
			user,
			request,
			fields: { ...fields, value },
		})
	expect((await save('')).data).toMatchObject({
		ok: false,
		error: 'Secret value is required.',
	})
	const created = await save('stored-key')
	expect(created.data).toMatchObject({ ok: true })
	if (!created.data.ok || !created.data.credentialId)
		throw new Error('Missing credential')
	const credentialId = created.data.credentialId
	const { resolveSecret, saveSecret } =
		await import('#worker/secrets/service.ts')
	await expect(
		saveSecret({
			env,
			userId,
			name: fields.name,
			scope: 'user',
			audit: null,
			value: '  ',
		}),
	).rejects.toThrow('Secret value is required.')
	const access = {
		env,
		user,
		credentialId,
		name: fields.name,
		allowedPackages: [],
	}
	expect(
		(await saveAccountSecretAccess({ ...access, user: teamMember })).status,
	).toBe(403)
	await expect(
		saveAccountSecretAccess({ ...access, credentialId: 'stale' }),
	).rejects.toThrow('Credential changed')
	for (const allowedPackages of [[], ['pkg_two']]) {
		expect(
			(await saveAccountSecretAccess({ ...access, allowedPackages })).data,
		).toEqual({ ok: true })
		expect(
			await resolveSecret({ env, userId, name: fields.name, scope: 'user' }),
		).toMatchObject({
			credentialId,
			value: 'stored-key',
			allowedHosts: fields.allowedHosts,
			allowedPackages,
		})
	}
})
