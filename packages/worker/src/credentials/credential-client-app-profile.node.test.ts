import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type * as CloudflareWorkers from 'cloudflare:workers'
import { expect, test, vi } from 'vitest'
import { authorizePackageWrite } from '#worker/authorization/authorize.ts'
import {
	ensurePackageAppProfile,
	loadPublisherAccess,
	packageAppProfileNeeds,
	recordPackageAppProfileGrantNeeds,
	replacePackageAppProfileGrants,
	resolvePackageAppProfileNeeds,
} from '#worker/package-runtime/package-app-profile.ts'
import { applyApprovedPackageAppProfileGrants } from '#worker/package-runtime/package-app-profile-publish.ts'
import {
	createPackageAppCredentialAuthority,
	loadPackageAppRunsAs,
	recordPackageAppPublisher,
} from '#worker/package-runtime/package-app-authority.ts'
import {
	resolvePinnedConnectTarget,
	savePinnedConnection,
} from '#worker/integrations/pinned-connect.ts'
import { upsertOauthApp } from '#worker/integrations/repo.ts'
import { isProfileDeniedCredentialResult } from '#worker/package-runtime/package-app.ts'
import { upsertGrant } from '#worker/orgs/access-writes.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { expandSecretPlaceholders } from '#worker/secrets/legacy-placeholder-gateway.ts'
import { saveSecret } from '#worker/secrets/service.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import {
	mappingFixtureNow as now,
	orgDefaultTarget,
	setupPackageCredentialMappingFixture,
} from '#worker/test-support/package-credential-mapping-fixture.ts'
import { normalizeCredentialCallMap } from './credential-call-map.ts'
import {
	openCredentialClient,
	openCredentialClients,
	toCredentialClientError,
	type CredentialClientContext,
} from './credential-client.ts'
import type { SavedCredentialNeed } from './credential-needs.ts'
import * as needsClosure from './credential-needs-closure.ts'
import { describePackageCredentialNeeds } from './package-credential-needs.ts'
import {
	buildPackageCredentialsView,
	loadPackageMappingScope,
} from './package-credential-mappings.ts'
import {
	resolveMappingChanges,
	writeMappingChanges,
} from './package-credential-mapping-changes.ts'
import { mappingOptions } from '../../client/routes/package-credentials-editing.ts'
import { grantPersonalCredentialToOrg } from './personal-credentials.ts'

const mocks = vi.hoisted(() => ({ loadPackageManifestBySourceId: vi.fn() }))

vi.mock('cloudflare:workers', async (importOriginal) => ({
	...(await importOriginal<typeof CloudflareWorkers>()),
	waitUntil: (promise: Promise<unknown>) => {
		void promise.catch(() => {})
	},
}))
vi.mock(
	'#worker/test-support/apply-all-migrations.ts',
	async (importOriginal) =>
		(await import('./cached-migrations.test-support.ts')).withCachedMigrations(
			await importOriginal(),
		),
)
vi.mock('#worker/package-registry/source.ts', async () => {
	const { createSubscriptionDiscoverySourceMocks } =
		await import('#worker/test-support/package-subscription-source-mocks.ts')
	return createSubscriptionDiscoverySourceMocks(
		mocks.loadPackageManifestBySourceId,
	)
})

const need: SavedCredentialNeed = {
	key: 'mail',
	kind: 'secret',
	provider: 'resend',
	description: 'Send the digest.',
	multiple: false,
	supplier: 'publisher',
	required: true,
}
const unfilled: SavedCredentialNeed = {
	...need,
	key: 'chat',
	provider: 'slack',
	description: 'Post the digest.',
}
const needs = [need, unfilled]

/**
 * An app whose dependency calls `credential('mail')`: the app acts for its
 * publisher through its own profile (ADR 0104), so the dependency's call
 * opens the credential only once the profile holds it.
 */
async function setup(declaredNeeds = needs) {
	const t = await setupPackageCredentialMappingFixture({
		loadPackageManifestBySourceId: mocks.loadPackageManifestBySourceId,
	})
	const credentialId = await t.storeKey('digest-mail', 'resend')
	const appPackageId = crypto.randomUUID()
	const { profileId } = await ensurePackageAppProfile({
		db: t.db,
		orgId: t.acmeId,
		packageId: appPackageId,
		publisherId: t.people.bea.personId,
		now,
	})
	// Each run reads access afresh, as a new request does.
	const contextForRun = (): CredentialClientContext => {
		const publisher = t.requestAs('bea', 'owner')
		const request = {
			...publisher,
			credential: {
				...publisher.credential,
				profileId,
				profileChain: [profileId],
				profileOrgId: t.acmeId,
			},
		} as RequestContext
		return {
			env: t.env,
			callerContext: {
				baseUrl: 'https://example.com',
				request,
				user: null,
			} as unknown as McpCallerContext,
			binding: 'run:test',
			packageId: t.savedPackage.id,
			callMap: normalizeCredentialCallMap(undefined),
			runNeeds: async () =>
				new Map(declaredNeeds.map((item) => [item.key, item])),
			packageAppAuthority: {
				issue: { runsAs: true },
				runsAsRequest: async () => request,
				visitorNeedRequest: async () => null,
				visitorNeedGrant: async () => null,
			},
		}
	}
	const open = async (key = need.key) =>
		await openCredentialClient(contextForRun(), { key }).then(
			(client) => ({ ok: true as const, value: client }),
			(error: unknown) => {
				const structured = toCredentialClientError(error)
				if (!structured) throw error
				return { ok: false as const, error: structured.body }
			},
		)
	const approve = async () =>
		await replacePackageAppProfileGrants({
			db: t.db,
			orgId: t.acmeId,
			profileId,
			publisherId: t.people.bea.personId,
			grants: [
				{
					resourceType: 'credential',
					resourceId: credentialId,
					permissions: ['secret:use'],
				},
			],
			now,
		})
	const openMany = async (key = need.key) =>
		await openCredentialClients(contextForRun(), { key })
	return { ...t, open, openMany, approve, credentialId }
}

test("a dependency's credential() inside an app fails with a clear error until the app's access is approved", async () => {
	const t = await setup()
	const denied = await t.open()
	expect(denied).toMatchObject({
		ok: false,
		error: {
			code: 'credential_denied',
			profileDenied: true,
			message: expect.stringContaining(
				"resolves to a credential this app's access does not include",
			),
		},
	})
	// The app runtime turns this result into the owner's app-call-denied item.
	expect(isProfileDeniedCredentialResult(denied)).toBe(true)

	await t.approve()
	const opened = await t.open()
	expect(opened).toMatchObject({ ok: true, value: { name: 'digest-mail' } })
	expect(isProfileDeniedCredentialResult(opened)).toBe(false)
})

test('a need nobody could fill still says it is unbound, not denied', async () => {
	const t = await setup()
	expect(await t.open(unfilled.key)).toMatchObject({
		ok: false,
		error: { code: 'credential_unbound' },
	})
	expect(isProfileDeniedCredentialResult(await t.open(unfilled.key))).toBe(
		false,
	)
})

test("an app cannot fall back to an approved org Key when its publisher's mapped personal Key needs approval", async () => {
	const declaredNeeds = [{ ...need, multiple: true }, unfilled]
	const t = await setup(declaredNeeds)
	await t.approve()
	expect(await t.open()).toMatchObject({
		ok: true,
		value: { name: 'digest-mail' },
	})

	const personId = t.people.bea.personId
	const personalOrgId = await loadPersonalOrgIdForPerson(t.db, personId)
	await saveSecret({
		env: t.env,
		userId: personalOrgId,
		scope: 'user',
		name: 'personal-mail',
		value: 'fixture-value',
		audit: null,
	})
	const { id } = (await t.db
		.prepare(
			`UPDATE secret_entries SET provider = 'resend', allowed_hosts = '["api.example.com"]'
			 WHERE name = 'personal-mail' AND bucket_id IN (
				SELECT id FROM secret_buckets WHERE user_id = ?
			 ) RETURNING id`,
		)
		.bind(personalOrgId)
		.first<{ id: string }>())!
	await grantPersonalCredentialToOrg({
		db: t.db,
		ownerPersonId: personId,
		credentialId: id,
		orgId: t.acmeId,
	})
	vi.mocked(needsClosure.loadPublishedCredentialNeeds).mockResolvedValue(
		declaredNeeds,
	)
	await recordPackageAppPublisher({
		db: t.db,
		scope: { orgId: t.acmeId, packageId: t.savedPackage.id },
		personId,
	})
	expect(
		await t.apply('bea', 'owner', [
			{
				target: orgDefaultTarget,
				needKey: need.key,
				credentials: [{ id }, { id: t.credentialId }],
			},
		]),
	).toMatchObject([{ error: null }])
	expect((await t.openMany()).map((client) => client.name)).toEqual([
		'digest-mail',
	])
	expect(
		await t.apply('bea', 'owner', [
			{ target: orgDefaultTarget, needKey: need.key, credentials: [{ id }] },
		]),
	).toMatchObject([{ error: null }])
	expect(await t.open()).toMatchObject({
		ok: false,
		error: { code: 'credential_denied', profileDenied: true },
	})

	const fillPlaceholderAsPublisher = async () => {
		const { request } = await expandSecretPlaceholders({
			request: new Request('https://api.example.com/send', {
				headers: { Authorization: 'Bearer {{secret:mail}}' },
			}),
			props: {
				baseUrl: 'https://example.com',
				userId: t.acmeId,
				email: null,
				request: t.requestAs('bea', 'owner'),
				claimedPackageId: t.savedPackage.id,
				storageContext: null,
			},
			env: t.env,
		})
		return request.headers.get('Authorization')
	}
	await expect(fillPlaceholderAsPublisher()).rejects.toThrow(
		'was not found for secret access',
	)
	await t.db
		.prepare('UPDATE secret_entries SET allowed_packages = ? WHERE id = ?')
		.bind(JSON.stringify([t.savedPackage.id]), id)
		.run()
	await expect(fillPlaceholderAsPublisher()).resolves.toBe(
		'Bearer fixture-value',
	)
	await recordPackageAppPublisher({
		db: t.db,
		scope: { orgId: t.acmeId, packageId: t.savedPackage.id },
		personId: t.people.ann.personId,
	})
	await expect(fillPlaceholderAsPublisher()).rejects.toThrow(
		'This credential need requires one available Key mapping.',
	)
})

test('a member app can map and use its publisher’s own pinned Google connection, but not another member’s', async () => {
	const t = await setupPackageCredentialMappingFixture({
		loadPackageManifestBySourceId: mocks.loadPackageManifestBySourceId,
	})
	const publisher = t.people.ann.personId
	const authorityScope = { orgId: t.acmeId, packageId: t.savedPackage.id }
	await t.db
		.prepare(
			`INSERT INTO users (username, email, stable_user_id, password_hash, email_verified_at)
			 VALUES ('ann', 'ann@example.com', ?, '', ?)`,
		)
		.bind(publisher, now)
		.run()
	await upsertOauthApp({
		db: t.db,
		row: {
			user_id: t.acmeId,
			slug: 'google',
			provider: 'google',
			label: 'Google',
			client_id: 'test-client',
			token_url: 'https://oauth2.googleapis.com/token',
			authorize_url: 'https://accounts.google.com/o/oauth2/v2/auth',
			device_authorization_url: null,
			api_base_url: 'https://www.googleapis.com',
			flow: 'pkce',
			use_pkce: 1,
			token_exchange_style: null,
			scope_separator: null,
			extra_authorize_params_json: '{}',
		},
	})
	const connect = async (person: 'ann' | 'bea', role: 'member' | 'owner') => {
		const request = t.requestAs(person, role)
		const target = await resolvePinnedConnectTarget({
			env: t.env,
			request,
			mcpUser: {
				userId: t.people[person].personId,
				username: person,
				email: `${person}@example.com`,
				displayName: person,
			},
			appSlug: 'google',
		})
		if (!target.ok) throw new Error(target.error)
		const result = await savePinnedConnection({
			env: t.env,
			request,
			target,
			scopes: [],
			allowedHosts: ['www.googleapis.com'],
			tokenRecord: { access_token: 'fixture-access-token' },
		})
		if (!result.ok) throw new Error(result.error)
		return result
	}
	const google = await connect('ann', 'member')
	const other = await connect('bea', 'owner')
	const googleNeed: SavedCredentialNeed = {
		...need,
		key: 'google',
		kind: 'oauth',
		provider: 'google',
	}
	vi.mocked(needsClosure.loadPublishedCredentialNeeds).mockResolvedValue([
		googleNeed,
	])
	await recordPackageAppPublisher({
		db: t.db,
		scope: authorityScope,
		personId: publisher,
	})
	const publisherRequest = t.requestAs('ann', 'member')
	const scope = await loadPackageMappingScope({
		env: t.env,
		baseUrl: 'https://example.com',
		request: publisherRequest,
		savedPackage: t.savedPackage,
		canManage: true,
	})
	const view = await buildPackageCredentialsView(scope)
	expect(mappingOptions(view.needs[0]!, orgDefaultTarget)).toMatchObject([
		{ id: google.credentialId, scope: 'org' },
	])
	const proposal = (id: string) => ({
		target: orgDefaultTarget,
		needKey: 'google',
		credentials: [{ id }],
	})
	expect(
		await resolveMappingChanges(await t.scopeFor('bea', 'owner'), [
			proposal(other.credentialId),
			proposal(google.credentialId),
		]),
	).toMatchObject([
		{ error: null, after: [{ id: other.credentialId }] },
		{ error: { code: 'credential_not_found' } },
	])
	expect(
		await describePackageCredentialNeeds({
			env: t.env,
			request: publisherRequest,
			ownerUserId: t.acmeId,
			sourceId: t.savedPackage.sourceId,
			packageId: t.savedPackage.id,
		}),
	).toMatchObject([
		{ source: 'auto', status: 'ready', yourOptions: [{ scope: 'org' }] },
	])

	await ensurePackageAppProfile({
		db: t.db,
		...authorityScope,
		publisherId: publisher,
		now,
	})
	const publisherAccess = await loadPublisherAccess({
		env: t.env,
		orgId: t.acmeId,
		publisherId: publisher,
	})
	const profileNeeds = packageAppProfileNeeds({
		...authorityScope,
		capabilities: [],
		surfacePermissionOf: () => null,
		capabilityEntries: [
			{
				kind: 'credential',
				credentialKind: 'oauth',
				credentialId: google.credentialId,
				name: google.integrationName,
				needKey: 'google',
				source: 'need',
				hosts: ['www.googleapis.com'],
				via: [],
			},
		],
		importedPackages: [],
	})
	const { grants, missing } = resolvePackageAppProfileNeeds({
		needs: profileNeeds,
		publisherAccess: publisherAccess!,
	})
	expect(missing).toEqual([])
	expect(grants).toMatchObject([
		{ resourceId: google.credentialId, permissions: ['integration:use'] },
	])
	await recordPackageAppProfileGrantNeeds({
		db: t.db,
		...authorityScope,
		commit: 'publisher-release',
		grants,
		siteRole: null,
	})
	const approver = t.people.cy.personId
	await t.db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.bind(t.acmeId, approver, now)
		.run()
	await upsertGrant({
		db: t.db,
		orgId: t.acmeId,
		resourceType: 'package',
		resourceId: t.savedPackage.id,
		family: 'package',
		subject: { type: 'user', id: approver },
		preset: 'manage',
		permissions: null,
		createdByUserId: t.people.bea.personId,
		audit: createTestOrgAuditWriter(),
	})
	await authorizePackageWrite(
		{ env: t.env, request: t.requestAs('cy', 'member') },
		t.savedPackage,
		'package:publish',
	)
	await expect(
		applyApprovedPackageAppProfileGrants({
			env: t.env,
			...authorityScope,
			commit: 'publisher-release',
			approvedByUserId: approver,
		}),
	).resolves.toMatchObject({ status: 'missing' })
	await upsertGrant({
		db: t.db,
		orgId: t.acmeId,
		resourceType: 'credential',
		resourceId: google.credentialId,
		family: 'integration',
		subject: { type: 'user', id: approver },
		preset: 'use',
		permissions: null,
		createdByUserId: publisher,
		audit: createTestOrgAuditWriter(),
	})
	expect(
		await applyApprovedPackageAppProfileGrants({
			env: t.env,
			...authorityScope,
			commit: 'publisher-release',
			approvedByUserId: approver,
		}),
	).toEqual({ status: 'granted', added: 1 })
	const runsAs = await loadPackageAppRunsAs({
		env: t.env,
		scope: authorityScope,
	})
	if (runsAs.status !== 'ready') throw new Error(runsAs.message)
	expect(runsAs.personId).toBe(publisher)
	const open = (
		request: RequestContext,
		asApp = false,
		input: { key: string } | { name: string } = { key: 'google' },
	) =>
		openCredentialClient(
			{
				env: t.env,
				callerContext: {
					request,
					baseUrl: 'https://example.com',
				} as McpCallerContext,
				binding: 'run:google',
				packageId: 'key' in input ? t.savedPackage.id : null,
				runNeeds: async () => new Map([[googleNeed.key, googleNeed]]),
				...(asApp
					? {
							packageAppAuthority: createPackageAppCredentialAuthority({
								env: t.env,
								scope: authorityScope,
								grantScope: null,
								visitorRequest: null,
								issue: { runsAs: true },
							}),
						}
					: {}),
			},
			input,
		)
	const expected = { name: google.integrationName, scope: 'org' }
	await expect(open(runsAs.request, true)).resolves.toMatchObject(expected)
	const changes = await resolveMappingChanges(scope, [
		proposal(google.credentialId),
	])
	expect(changes).toMatchObject([{ error: null }])
	await writeMappingChanges(scope, changes)
	await expect(open(runsAs.request, true)).resolves.toMatchObject(expected)
	const ownerRequest = t.requestAs('bea', 'owner')
	await expect(open(ownerRequest)).resolves.toMatchObject({
		name: other.integrationName,
		scope: 'org',
	})
	await expect(
		open(ownerRequest, false, { name: google.integrationName }),
	).rejects.toMatchObject({ body: { code: 'credential_not_found' } })
	await upsertGrant({
		db: t.db,
		orgId: t.acmeId,
		resourceType: 'credential',
		resourceId: google.credentialId,
		family: 'integration',
		subject: { type: 'user', id: t.people.bea.personId },
		preset: 'use',
		permissions: null,
		createdByUserId: publisher,
		audit: createTestOrgAuditWriter(),
	})
	await expect(
		open(t.requestAs('bea', 'owner'), false, { name: google.integrationName }),
	).resolves.toMatchObject(expected)
})

test('a publisher need never offers, accepts, or auto-resolves a personal MCP server', async () => {
	const t = await setupPackageCredentialMappingFixture({
		loadPackageManifestBySourceId: mocks.loadPackageManifestBySourceId,
	})
	const publisher = t.people.bea.personId
	const authorityScope = { orgId: t.acmeId, packageId: t.savedPackage.id }
	const personalOrg = await loadPersonalOrgIdForPerson(t.db, publisher)
	const mcpNeed: SavedCredentialNeed = {
		...need,
		key: 'tools',
		kind: 'mcp',
		provider: 'tools',
	}
	vi.mocked(needsClosure.loadPublishedCredentialNeeds).mockResolvedValue([
		mcpNeed,
	])
	await recordPackageAppPublisher({
		db: t.db,
		scope: authorityScope,
		personId: publisher,
	})
	const addServer = async (id: string, ownerId: string) => {
		await t.db
			.prepare(
				`INSERT INTO mcp_server_settings (id, user_id, name, url, enabled, provider)
				 VALUES (?, ?, ?, 'https://example.com/mcp', 1, 'tools')`,
			)
			.bind(id, ownerId, id)
			.run()
	}
	await addServer('personal-tools', personalOrg)
	await t.db
		.prepare(
			`INSERT INTO credential_org_grants (credential_id, user_id, org_id, created_at)
			 VALUES ('personal-tools', ?, ?, ?)`,
		)
		.bind(publisher, t.acmeId, now)
		.run()
	const readNeeds = () =>
		describePackageCredentialNeeds({
			env: t.env,
			request: t.requestAs('bea', 'owner'),
			ownerUserId: t.acmeId,
			sourceId: t.savedPackage.sourceId,
			packageId: t.savedPackage.id,
		})
	expect(await readNeeds()).toMatchObject([
		{ status: 'unbound', yourOptions: [] },
	])
	const getScope = () => t.scopeFor('bea', 'owner')
	const scope = await getScope()
	expect(scope.usable).toContainEqual(
		expect.objectContaining({ id: 'personal-tools', scope: 'personal' }),
	)
	const [refusal] = await resolveMappingChanges(scope, [
		{
			target: orgDefaultTarget,
			needKey: 'tools',
			credentials: [{ id: 'personal-tools' }],
		},
	])
	expect(refusal?.error?.code).toBe('credential_not_found')

	await addServer('org-tools', t.acmeId)
	const view = await buildPackageCredentialsView(await getScope())
	expect(mappingOptions(view.needs[0]!, orgDefaultTarget)).toMatchObject([
		{ id: 'org-tools', scope: 'org' },
	])
	expect(await readNeeds()).toMatchObject([
		{ status: 'ready', yourOptions: [{ name: 'org-tools', scope: 'org' }] },
	])
})
