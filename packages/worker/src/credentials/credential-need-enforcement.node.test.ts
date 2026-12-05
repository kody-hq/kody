import type * as CloudflareWorkersModule from 'cloudflare:workers'
import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personalOrgId,
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { afterEach, expect, test, vi } from 'vitest'
import { expandSecretPlaceholders } from '#mcp/fetch-gateway.ts'
import * as declaredProvider from '#mcp/secrets/secret-providers/declared-provider.ts'
import { SecretProviderGrantDeniedError } from '#mcp/secrets/secret-providers/errors.ts'
import * as secretProviderService from '#mcp/secrets/secret-providers/service.ts'
import { findSecret, saveSecret } from '#mcp/secrets/service.ts'
import * as featureFlags from '#worker/feature-flags/service.ts'
import { createOrganization } from '#worker/orgs/create-organization.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { grantCreatorAccess } from '#worker/orgs/creator-access.ts'
import { insertSavedPackage } from '#worker/package-registry/repo.ts'
import * as runtimeArtifacts from '#worker/package-runtime/published-runtime-artifacts.ts'
import * as entitySources from '#worker/repo/entity-sources.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { seedActivatedPermissionCoverage } from '#worker/test-support/activated-permission-coverage.ts'
import {
	createAuditTestDb,
	createTestOrgAuditWriter,
} from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { openCredentialClient } from './credential-client.ts'
import type { CredentialCallMapJson } from './credential-call-map.ts'
import {
	findDeclaredNeed,
	isCredentialReferenceDeclared,
	type CredentialNeedReference,
} from './credential-need-enforcement.ts'
import * as needsClosure from './credential-needs-closure.ts'
import {
	savedCredentialNeeds,
	type CredentialNeed,
} from './credential-needs.ts'
import * as stampPresence from './credential-stamp-presence.ts'
import { resolveCredential } from './resolve-credential.ts'

vi.mock('cloudflare:workers', async (importOriginal) => ({
	...(await importOriginal<typeof CloudflareWorkersModule>()),
	waitUntil: () => {},
}))

vi.mock(
	'#worker/test-support/apply-all-migrations.ts',
	async (importOriginal) =>
		(await import('./cached-migrations.test-support.ts')).withCachedMigrations(
			await importOriginal(),
		),
)

const now = '2026-10-15T00:00:00.000Z'
const keyValue = 're_live_secret_value_123'

afterEach(() => {
	vi.restoreAllMocks()
})

async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const env = {
		APP_DB: db,
		AUDIT_DB: createAuditTestDb(),
		...createInMemoryUserMeterEnv().env,
		COOKIE_SECRET: 'test-cookie-secret',
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as unknown as Env
	const stableUserId = testStableUserIdFromEmail('bea@example.com')
	const personId = personIdFromStored(stableUserId)
	await provisionPersonalOrg(db, {
		stableUserId,
		username: 'bea',
		createdAt: now,
	})
	const created = await createOrganization(
		db,
		{} as Pick<Env, 'BUNDLE_ARTIFACTS_KV'>,
		{
			personId,
			audit: createTestOrgAuditWriter(),
			slug: 'acme-tools',
			displayName: 'Acme',
		},
	)
	if (!created.ok) throw new Error(created.error)
	const acme = await db
		.prepare(`SELECT id FROM orgs WHERE slug = 'acme-tools'`)
		.first<{ id: string }>()
	const acmeId = ownerIdFromStored(acme!.id)
	const personalId = personalOrgId(personId)
	await db
		.prepare('DELETE FROM unified_permission_coverage WHERE org_id IN (?, ?)')
		.bind(acmeId, personalId)
		.run()
	const storeSecret = async (ownerId: OwnerId, name: string) => {
		await saveSecret({
			env,
			userId: ownerId,
			scope: 'user',
			name,
			value: keyValue,
			audit: null,
		})
		await db
			.prepare(
				`UPDATE secret_entries
				SET kind = 'secret', provider = ?, allowed_hosts = ?
				WHERE name = ? AND bucket_id IN (
					SELECT id FROM secret_buckets WHERE user_id = ? AND scope = 'user'
				)`,
			)
			.bind(name, JSON.stringify(['api.resend.com']), name, ownerId)
			.run()
		const { credentialId } = await findSecret({ env, userId: ownerId, name })
		if (!credentialId) throw new Error('Missing fixture credential')
		await grantCreatorAccess({
			env,
			orgId: ownerId,
			creatorUserId: stableUserId,
			resources: [
				{
					resourceType: 'credential',
					resourceId: credentialId,
					family: 'secret',
				},
			],
			audit: createTestOrgAuditWriter(),
		})
	}
	const savePackage = async (input: {
		ownerId: OwnerId
		name: string
		internetVisible?: boolean
	}) => {
		const packageId = crypto.randomUUID()
		await insertSavedPackage(
			db,
			{
				id: packageId,
				user_id: input.ownerId,
				name: input.name,
				kody_id: input.name.split('/')[1]!,
				description: 'test package',
				tags_json: '[]',
				search_text: null,
				source_id: `source-${packageId}`,
				has_app: 0,
				has_skills: 0,
				hidden: 0,
				is_private: 1,
				is_internet_visible: input.internetVisible ? 1 : 0,
				created_at: now,
				updated_at: now,
			},
			null,
			{ stamp: false },
		)
		await grantCreatorAccess({
			env,
			orgId: input.ownerId,
			creatorUserId: stableUserId,
			resources: [{ resourceType: 'package', resourceId: packageId }],
			audit: createTestOrgAuditWriter(),
		})
		return packageId
	}
	const requestIn = (orgId: OwnerId, role: OrgRole = 'owner') =>
		deriveRequestContext({
			user: { userId: personId, username: 'bea' },
			source: { kind: 'mcp-oauth' },
			orgBinding: { org: { id: orgId, slug: 'acme-tools' }, role },
		})
	const fill = (input: {
		orgId: OwnerId
		packageId: string | null
		header: string
		legacyCredentialPicks?: CredentialCallMapJson
	}) =>
		expandSecretPlaceholders({
			request: new Request('https://api.resend.com/emails', {
				headers: { Authorization: input.header },
			}),
			props: {
				baseUrl: 'https://example.com',
				userId: input.orgId,
				email: null,
				request: requestIn(input.orgId),
				legacyCredentialPicks: input.legacyCredentialPicks,
				storageContext: input.packageId
					? {
							sessionId: null,
							appId: input.packageId,
							packageId: input.packageId,
							storageId: input.packageId,
						}
					: null,
				...(input.packageId
					? { grantedSecretAuthorityPackageIds: [input.packageId] }
					: {}),
			},
			env,
		}).then((expanded) => expanded.request.headers.get('Authorization'))
	const clientContext = (orgId: OwnerId, packageId: string | null) => ({
		env,
		callerContext: {
			baseUrl: 'https://example.com',
			request: requestIn(orgId),
			user: null,
		} as unknown as McpCallerContext,
		binding: 'run:test',
		packageId,
	})
	return {
		db,
		env,
		acmeId,
		personalId,
		requestIn,
		storeSecret,
		savePackage,
		fill,
		clientContext,
	}
}

function need(
	key: string,
	extra: Partial<CredentialNeed> = {},
): CredentialNeed {
	return { key, provider: key, description: 'test', multiple: false, ...extra }
}

function enforcement(enabled: boolean) {
	vi.spyOn(featureFlags, 'isFeatureGloballyEnabled').mockResolvedValue(enabled)
}

function stamp(present: boolean) {
	vi.spyOn(stampPresence, 'packageCarriesCredentialStamp').mockResolvedValue(
		present,
	)
}

function declare(stored: Array<CredentialNeed>, fresh = stored) {
	return vi
		.spyOn(needsClosure, 'loadPublishedCredentialNeeds')
		.mockImplementation(async (input) => (input.fresh ? fresh : stored))
}

test('with the flag off a team package fills any placeholder, as today', async () => {
	const t = await setup()
	await t.storeSecret(t.acmeId, 'RESEND')
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/mailer',
	})
	enforcement(false)
	declare([])
	await expect(
		t.fill({ orgId: t.acmeId, packageId, header: 'Bearer {{secret:RESEND}}' }),
	).resolves.toBe(`Bearer ${keyValue}`)
})

test.each([false, true])(
	'package declarations govern gateway, direct reads, and credential(key) after activation: %s',
	async (activated) => {
		const t = await setup()
		await t.storeSecret(t.acmeId, 'resend')
		const packageId = await t.savePackage({
			ownerId: t.acmeId,
			name: '@acme/mailer',
		})
		if (activated) await seedActivatedPermissionCoverage(t.db, t.acmeId)
		enforcement(false)
		stamp(false)
		const declarations = declare([])
		const fill = () =>
			t.fill({ orgId: t.acmeId, packageId, header: 'Bearer {{secret:resend}}' })
		const read = () =>
			resolveCredential({
				env: t.env,
				orgId: t.acmeId,
				actor: t.requestIn(t.acmeId),
				packageStamp: { kind: 'attested', packageId },
				baseUrl: 'https://example.com',
				credential: {
					use: 'secret',
					name: 'resend',
					scope: 'user',
					storageContext: { sessionId: null, appId: null, packageId },
				},
			})
		const key = () =>
			openCredentialClient(t.clientContext(t.acmeId, packageId), {
				key: 'resend',
			})
		if (activated) {
			await expect(fill()).rejects.toThrow('credential_need_undeclared')
			await expect(read()).rejects.toMatchObject({
				code: 'credential_need_undeclared',
			})
			await expect(key()).rejects.toMatchObject({
				body: { code: 'credential_need_undeclared' },
			})
			declarations.mockResolvedValue([need('resend')])
		}
		await expect(fill()).resolves.toBe(`Bearer ${keyValue}`)
		await expect(read()).resolves.toMatchObject({ found: true })
		await expect(key()).resolves.toMatchObject({ key: 'resend' })
	},
)

test.each([false, true])(
	'the gateway ignores legacy call picks after activation: %s',
	async (activated) => {
		const t = await setup()
		await t.storeSecret(t.acmeId, 'resend')
		const { credentialId } = await findSecret({
			env: t.env,
			userId: t.acmeId,
			name: 'resend',
		})
		if (!credentialId) throw new Error('Missing fixture credential')
		if (activated) await seedActivatedPermissionCoverage(t.db, t.acmeId)
		const fill = t.fill({
			orgId: t.acmeId,
			packageId: null,
			header: 'Bearer {{secret:mail}}',
			legacyCredentialPicks: { mail: [{ id: credentialId }] },
		})
		if (activated) await expect(fill).rejects.toThrow(/mail/)
		else await expect(fill).resolves.toBe(`Bearer ${keyValue}`)
	},
)

test('a stamped package fills only declared slots even when the flag is off', async () => {
	const t = await setup()
	await t.storeSecret(t.acmeId, 'RESEND')
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/mailer',
	})
	enforcement(false)
	stamp(true)
	declare([])
	const error = await t
		.fill({ orgId: t.acmeId, packageId, header: 'Bearer {{secret:RESEND}}' })
		.catch((caught: unknown) => caught as Error)
	expect(error).toMatchObject({
		code: 'credential_need_undeclared',
		key: 'RESEND',
	})
	expect((error as Error).message).not.toContain(keyValue)

	declare([need('RESEND')])
	await expect(
		t.fill({ orgId: t.acmeId, packageId, header: 'Bearer {{secret:RESEND}}' }),
	).resolves.toBe(`Bearer ${keyValue}`)
})

test('a stamped package owned by another org is still limited to its declarations', async () => {
	const t = await setup()
	await t.storeSecret(t.personalId, 'RESEND')
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/mailer',
	})
	enforcement(false)
	stamp(true)
	declare([need('RESEND')])
	const declared = await t
		.fill({
			orgId: t.personalId,
			packageId,
			header: 'Bearer {{secret:RESEND}}',
		})
		.catch((caught: unknown) => caught)
	expect(declared).not.toMatchObject({ code: 'credential_need_undeclared' })

	declare([])
	await expect(
		t.fill({
			orgId: t.personalId,
			packageId,
			header: 'Bearer {{secret:RESEND}}',
		}),
	).rejects.toMatchObject({ code: 'credential_need_undeclared' })
})

test('stamp presence follows a package owned by another org', async () => {
	const t = await setup()
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/mailer',
	})
	vi.spyOn(runtimeArtifacts, 'hasPublishedRuntimeArtifacts').mockReturnValue(
		true,
	)
	vi.spyOn(runtimeArtifacts, 'readPublishedCredentialStamp').mockResolvedValue({
		version: 1,
		keys: ['RESEND'],
		depStamps: [],
		stampHash: 'abc',
	})
	vi.spyOn(entitySources, 'getEntitySourceById').mockResolvedValue({
		published_commit: 'commit-1',
		user_id: t.acmeId,
	} as unknown as Awaited<ReturnType<typeof entitySources.getEntitySourceById>>)
	await expect(
		stampPresence.packageCarriesCredentialStamp({
			env: t.env,
			request: null,
			orgId: t.personalId,
			packageId,
		}),
	).resolves.toBe(true)
})

test('a stamped package limits its author; an unstamped author package does not', async () => {
	const t = await setup()
	await t.storeSecret(t.personalId, 'RESEND')
	const own = await t.savePackage({
		ownerId: t.personalId,
		name: '@bea/mailer',
	})
	enforcement(false)
	stamp(true)
	declare([])
	await expect(
		t.fill({
			orgId: t.personalId,
			packageId: own,
			header: 'Bearer {{secret:RESEND}}',
		}),
	).rejects.toMatchObject({ code: 'credential_need_undeclared' })

	stamp(false)
	await expect(
		t.fill({
			orgId: t.personalId,
			packageId: own,
			header: 'Bearer {{secret:RESEND}}',
		}),
	).resolves.toBe(`Bearer ${keyValue}`)
})

test('a stamped package secret read by name is limited even when the flag is off', async () => {
	const t = await setup()
	await t.storeSecret(t.acmeId, 'RESEND')
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/mailer',
	})
	enforcement(false)
	stamp(true)
	declare([])
	const read = (name: string) =>
		resolveCredential({
			env: t.env,
			orgId: t.acmeId,
			actor: t.clientContext(t.acmeId, packageId).callerContext.request,
			packageStamp: { kind: 'attested', packageId },
			baseUrl: 'https://example.com',
			credential: {
				use: 'secret',
				name,
				scope: 'user',
				storageContext: {
					sessionId: null,
					appId: null,
					packageId,
				},
			},
		})
	await expect(read('RESEND')).rejects.toMatchObject({
		code: 'credential_need_undeclared',
	})
	declare([need('RESEND')])
	await expect(read('RESEND')).resolves.toMatchObject({ found: true })

	declare([need('RESEND', { kind: 'signing' })])
	await expect(read('RESEND')).resolves.toMatchObject({ found: true })
})

test('a stamped package webhook secret stays on the legacy access path', async () => {
	const t = await setup()
	await t.storeSecret(t.acmeId, 'RESEND')
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/mailer',
	})
	enforcement(false)
	stamp(true)
	declare([])
	await expect(
		resolveCredential({
			env: t.env,
			orgId: t.acmeId,
			actor: t.clientContext(t.acmeId, packageId).callerContext.request,
			packageStamp: { kind: 'attested', packageId },
			baseUrl: 'https://example.com',
			credential: { use: 'webhook-secret', name: 'RESEND' },
		}),
	).resolves.toMatchObject({ found: true })
})

test('with the flag on a team package fills only what it declares', async () => {
	const t = await setup()
	await t.storeSecret(t.acmeId, 'RESEND')
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/mailer',
	})
	enforcement(true)
	declare([])
	const error = await t
		.fill({ orgId: t.acmeId, packageId, header: 'Bearer {{secret:RESEND}}' })
		.catch((caught: unknown) => caught as Error)
	expect(error).toMatchObject({
		code: 'credential_need_undeclared',
		key: 'RESEND',
	})
	expect((error as Error).message).not.toContain(packageId)
	expect((error as Error).message).not.toContain(keyValue)

	declare([need('RESEND')])
	await expect(
		t.fill({ orgId: t.acmeId, packageId, header: 'Bearer {{secret:RESEND}}' }),
	).resolves.toBe(`Bearer ${keyValue}`)

	// Ad hoc code (no package stamp) is never limited.
	await expect(
		t.fill({
			orgId: t.acmeId,
			packageId: null,
			header: 'Bearer {{secret:RESEND}}',
		}),
	).resolves.toBe(`Bearer ${keyValue}`)
})

test('a dependency need declared after the package published counts through the fresh closure', async () => {
	const t = await setup()
	await t.storeSecret(t.acmeId, 'RESEND')
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/mailer',
	})
	enforcement(true)
	const closure = declare([], [need('RESEND')])
	await expect(
		t.fill({ orgId: t.acmeId, packageId, header: 'Bearer {{secret:RESEND}}' }),
	).resolves.toBe(`Bearer ${keyValue}`)
	expect(closure.mock.calls.map(([input]) => input.fresh)).toEqual([
		false,
		true,
	])
})

test("the author's own personal package is exempt until it goes internet-visible", async () => {
	const t = await setup()
	await t.storeSecret(t.personalId, 'RESEND')
	enforcement(true)
	declare([])
	const own = await t.savePackage({
		ownerId: t.personalId,
		name: '@bea/mailer',
	})
	await expect(
		t.fill({
			orgId: t.personalId,
			packageId: own,
			header: 'Bearer {{secret:RESEND}}',
		}),
	).resolves.toBe(`Bearer ${keyValue}`)

	const visible = await t.savePackage({
		ownerId: t.personalId,
		name: '@bea/public-mailer',
		internetVisible: true,
	})
	await expect(
		t.fill({
			orgId: t.personalId,
			packageId: visible,
			header: 'Bearer {{secret:RESEND}}',
		}),
	).rejects.toMatchObject({ code: 'credential_need_undeclared' })

	const fork = await t.savePackage({
		ownerId: t.personalId,
		name: '@bea/forked',
	})
	await t.db
		.prepare(
			`INSERT INTO community_forks (
				id, listing_id, forker_user_id, origin_commit, forked_package_id,
				forked_source_id, target_kody_id
			) VALUES (?, 'listing', ?, 'origin', ?, 'source', 'forked')`,
		)
		.bind(crypto.randomUUID(), t.personalId, fork)
		.run()
	await expect(
		t.fill({
			orgId: t.personalId,
			packageId: fork,
			header: 'Bearer {{secret:RESEND}}',
		}),
	).rejects.toMatchObject({ code: 'credential_need_undeclared' })
})

test('credential(key) in a team package needs the key declared', async () => {
	const t = await setup()
	await t.storeSecret(t.acmeId, 'resend')
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/mailer',
	})
	enforcement(true)
	declare([])
	const refused = await openCredentialClient(
		t.clientContext(t.acmeId, packageId),
		{ key: 'resend' },
	).then(
		() => {
			throw new Error('Expected a rejection.')
		},
		(caught: unknown) => caught as Error & { body?: unknown },
	)
	expect(refused).toMatchObject({
		body: { code: 'credential_need_undeclared' },
	})

	await expect(
		openCredentialClient(t.clientContext(t.acmeId, null), { key: 'resend' }),
	).resolves.toMatchObject({ key: 'resend' })

	declare([need('resend', { kind: undefined })])
	await expect(
		openCredentialClient(t.clientContext(t.acmeId, packageId), {
			key: 'resend',
		}),
	).resolves.toMatchObject({ key: 'resend' })
})

test('credential(key) checks the calling package even when a sibling entry declares the key', async () => {
	const t = await setup()
	await t.storeSecret(t.acmeId, 'resend')
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/mailer',
	})
	enforcement(true)
	declare([])
	await expect(
		openCredentialClient(
			{
				...t.clientContext(t.acmeId, packageId),
				runNeeds: async () =>
					new Map(
						savedCredentialNeeds([need('resend')]).map((item) => [
							item.key,
							item,
						]),
					),
			},
			{ key: 'resend' },
		),
	).rejects.toMatchObject({ body: { code: 'credential_need_undeclared' } })
	// Reading the entry package's mappings does not widen declared use.
	await expect(
		openCredentialClient(
			{
				...t.clientContext(t.acmeId, packageId),
				runNeeds: async () =>
					new Map(
						savedCredentialNeeds([need('resend')]).map((item) => [
							item.key,
							item,
						]),
					),
				runEntries: async () => ({
					packageIds: ['entry-package'],
					entryByKey: new Map([['resend', 'entry-package']]),
				}),
			},
			{ key: 'resend' },
		),
	).rejects.toMatchObject({ body: { code: 'credential_need_undeclared' } })
})

test('credential(key) resolves a key only the fresh closure declares as declared', async () => {
	const t = await setup()
	await t.storeSecret(t.acmeId, 'resend')
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/mailer',
	})
	enforcement(true)
	declare([], [need('MAIL', { kind: 'secret', provider: 'resend' })])
	await expect(
		openCredentialClient(
			{
				...t.clientContext(t.acmeId, packageId),
				runNeeds: async () => new Map(),
			},
			{ key: 'MAIL' },
		),
	).resolves.toMatchObject({ key: 'MAIL', name: 'resend' })
})

test('credential.named is refused in a personal package limited to its declarations', async () => {
	const t = await setup()
	await t.storeSecret(t.personalId, 'RESEND')
	declare([])
	const visible = await t.savePackage({
		ownerId: t.personalId,
		name: '@bea/public-mailer',
		internetVisible: true,
	})
	const own = await t.savePackage({
		ownerId: t.personalId,
		name: '@bea/mailer',
	})
	const openNamed = (packageId: string) =>
		openCredentialClient(t.clientContext(t.personalId, packageId), {
			name: 'RESEND',
		})

	enforcement(false)
	stamp(false)
	await expect(openNamed(visible)).resolves.toMatchObject({ name: 'RESEND' })
	await expect(openNamed(own)).resolves.toMatchObject({ name: 'RESEND' })

	stamp(true)
	await expect(openNamed(own)).rejects.toMatchObject({
		body: { code: 'credential_denied' },
	})
	stamp(false)

	enforcement(true)
	await expect(openNamed(visible)).rejects.toMatchObject({
		body: { code: 'credential_denied' },
	})
	await expect(openNamed(own)).resolves.toMatchObject({ name: 'RESEND' })
})

test('a missing stamp stays legacy and any stored blob fail-closes', () => {
	expect(stampPresence.storedCredentialStampEnforces(null)).toBe(false)
	expect(stampPresence.storedCredentialStampEnforces(undefined)).toBe(false)
	expect(
		stampPresence.storedCredentialStampEnforces({
			version: 1,
			stampHash: 'abc',
			keys: ['RESEND'],
			depStamps: [],
		}),
	).toBe(true)
	expect(
		stampPresence.storedCredentialStampEnforces({ version: 99, keys: [1] }),
	).toBe(true)
	expect(stampPresence.storedCredentialStampEnforces('not-a-stamp')).toBe(true)
})

test('a package with no artifact binding is unstamped', async () => {
	const t = await setup()
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/mailer',
	})
	await expect(
		stampPresence.packageCarriesCredentialStamp({
			env: t.env,
			request: null,
			orgId: t.acmeId,
			packageId,
		}),
	).resolves.toBe(false)
})

test('a declared slot counts only when its kind can fill the use', () => {
	const cases: Array<
		[CredentialNeedReference, Array<CredentialNeed>, boolean]
	> = [
		[{ use: 'secret', name: 'A', scope: null }, [need('A')], true],
		[
			{ use: 'secret', name: 'A', scope: 'user' },
			[need('A', { kind: 'secret' })],
			true,
		],
		[
			{ use: 'secret', name: 'A', scope: null },
			[need('A', { kind: 'oauth' })],
			false,
		],
		[
			{ use: 'secret', name: 'A', scope: null },
			[need('A', { kind: 'signing' })],
			true,
		],
		[{ use: 'secret', name: 'A', scope: 'package' }, [], true],
		[{ use: 'secret', name: 'A', scope: 'user' }, [], false],
		[{ use: 'integration', name: 'gh' }, [need('gh', { kind: 'oauth' })], true],
		[
			{ use: 'integration', name: 'gh' },
			[need('gh', { kind: 'secret' })],
			false,
		],
		[{ use: 'provider', provider: 'op' }, [need('op')], true],
		[
			{ use: 'provider', provider: '1password', boundPackage: '@acme/op' },
			[need('vault', { kind: 'secret-provider', package: '@acme/op' })],
			true,
		],
		[
			{ use: 'provider', provider: '1password', boundPackage: '@acme/fork' },
			[need('vault', { kind: 'secret-provider', package: '@acme/op' })],
			false,
		],
		[
			{ use: 'provider', provider: '1password', boundPackage: null },
			[need('vault', { kind: 'secret-provider', package: '@acme/op' })],
			false,
		],
		[
			{ use: 'key', key: 'vault' },
			[need('vault', { kind: 'secret-provider', package: '@acme/op' })],
			false,
		],
		[
			{ use: 'secret', name: 'vault', scope: null },
			[need('vault', { kind: 'secret-provider', package: '@acme/op' })],
			false,
		],
		[{ use: 'key', key: 'k' }, [need('k', { kind: 'signing' })], true],
		[{ use: 'key', key: 'k' }, [need('other')], false],
	]
	for (const [reference, needs, declared] of cases) {
		expect(
			isCredentialReferenceDeclared(reference, needs),
			JSON.stringify(reference),
		).toBe(declared)
	}
})

test('a prefix slot covers its key and key-purpose names, and nothing wider', () => {
	const google = need('google', { prefix: true })
	const cases: Array<
		[CredentialNeedReference, Array<CredentialNeed>, boolean]
	> = [
		[{ use: 'integration', name: 'google' }, [google], true],
		[{ use: 'integration', name: 'google-work' }, [google], true],
		[{ use: 'secret', name: 'google-work.v2', scope: null }, [google], true],
		[{ use: 'secret', name: 'google-work', scope: 'user' }, [google], true],
		// Not the key, a hyphen, then a purpose.
		[{ use: 'integration', name: 'googlework' }, [google], false],
		[{ use: 'integration', name: 'google-' }, [google], false],
		[{ use: 'integration', name: 'google--work' }, [google], false],
		[{ use: 'integration', name: 'google_work' }, [google], false],
		[{ use: 'integration', name: 'Google-work' }, [google], false],
		[{ use: 'integration', name: 'github' }, [google], false],
		[{ use: 'integration', name: 'my-google-work' }, [google], false],
		[{ use: 'integration', name: 'google-work/x' }, [google], false],
		[{ use: 'integration', name: `google-${'a'.repeat(60)}` }, [google], false],
		// Without prefix the slot is its exact key.
		[{ use: 'integration', name: 'google-work' }, [need('google')], false],
		// The slot kind still decides which use it fills.
		[
			{ use: 'integration', name: 'google-work' },
			[need('google', { prefix: true, kind: 'secret' })],
			false,
		],
		[
			{ use: 'secret', name: 'google-work', scope: null },
			[need('google', { prefix: true, kind: 'oauth' })],
			false,
		],
		// credential(key) and vault providers take the exact key.
		[{ use: 'key', key: 'google' }, [google], true],
		[{ use: 'key', key: 'google-work' }, [google], false],
		[{ use: 'provider', provider: 'google-work' }, [google], false],
	]
	for (const [reference, needs, declared] of cases) {
		expect(
			isCredentialReferenceDeclared(reference, needs),
			JSON.stringify(reference),
		).toBe(declared)
	}
	// An exact slot wins over a prefix, and the longest prefix wins.
	const exact = need('google-work', { kind: 'oauth' })
	const longer = need('google-work', { prefix: true })
	expect(
		findDeclaredNeed({ use: 'integration', name: 'google-work' }, [
			google,
			exact,
		]),
	).toBe(exact)
	expect(
		findDeclaredNeed({ use: 'integration', name: 'google-work-eu' }, [
			google,
			longer,
		]),
	).toBe(longer)
})

test('a limited package fills a prefix slot name and is refused outside it', async () => {
	const t = await setup()
	await t.storeSecret(t.acmeId, 'resend-billing')
	await t.storeSecret(t.acmeId, 'stripe')
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/mailer',
	})
	for (const stamped of [true, false]) {
		enforcement(!stamped)
		stamp(stamped)
		declare([need('resend', { prefix: true })])
		await expect(
			t.fill({
				orgId: t.acmeId,
				packageId,
				header: 'Bearer {{secret:resend-billing}}',
			}),
		).resolves.toBe(`Bearer ${keyValue}`)
		await expect(
			t.fill({
				orgId: t.acmeId,
				packageId,
				header: 'Bearer {{secret:stripe}}',
			}),
		).rejects.toMatchObject({
			code: 'credential_need_undeclared',
			key: 'stripe',
		})
	}
})

test('a stamped package uses a vault provider only through a declared secret-provider slot', async () => {
	const t = await setup()
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/deploy',
	})
	await saveSecret({
		env: t.env,
		userId: t.acmeId,
		scope: 'user',
		name: 'opToken',
		value: 'op-sa-token',
		audit: null,
	})
	const providerPackageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/op',
	})
	await t.db
		.prepare(
			`INSERT INTO secret_provider_bindings (
				user_id, provider_id, package_id, door_secret_name, config_json
			) VALUES (?, '1password', ?, 'opToken', '{}')`,
		)
		.bind(t.acmeId, providerPackageId)
		.run()
	const binding = await t.db
		.prepare(
			"SELECT id FROM secret_provider_bindings WHERE user_id = ? AND provider_id = '1password'",
		)
		.bind(t.acmeId)
		.first<{ id: string }>()
	if (!binding) throw new Error('Missing fixture binding')
	await grantCreatorAccess({
		env: t.env,
		orgId: t.acmeId,
		creatorUserId: t.requestIn(t.acmeId).actor?.userId,
		resources: [
			{ resourceType: 'credential', resourceId: binding.id, family: 'secret' },
		],
		audit: createTestOrgAuditWriter(),
	})
	const ref = 'i/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/password'
	const header = `Bearer {{secret/1password:${ref}}}`
	enforcement(false)
	stamp(true)

	declare([])
	const undeclared = await t
		.fill({ orgId: t.acmeId, packageId, header })
		.catch((caught: unknown) => caught as Error)
	expect(undeclared).toMatchObject({ code: 'credential_need_undeclared' })
	expect((undeclared as Error).message).toContain('"kind": "secret-provider"')

	declare([need('vault', { kind: 'secret-provider', package: '@acme/other' })])
	const wrongPackage = await t
		.fill({ orgId: t.acmeId, packageId, header })
		.catch((caught: unknown) => caught as Error)
	expect(wrongPackage).toMatchObject({ code: 'credential_need_undeclared' })
	expect((wrongPackage as Error).message).toContain(
		'binds provider "1password" to package "@acme/op"',
	)

	declare([need('vault', { kind: 'secret-provider', package: '@acme/op' })])
	// Declared: the normal grant check still blocks an ungranted ref.
	vi.spyOn(declaredProvider, 'readDeclaredSecretProviderId').mockResolvedValue(
		'1password',
	)
	const ungranted = await t
		.fill({ orgId: t.acmeId, packageId, header })
		.catch((caught: unknown) => caught as Error)
	expect(ungranted).toBeInstanceOf(SecretProviderGrantDeniedError)

	const resolve = vi
		.spyOn(secretProviderService, 'resolveProviderSecret')
		.mockResolvedValue({
			provider: '1password',
			ref,
			canonicalRef: ref,
			value: 'vault-item-value',
			hosts: ['api.resend.com'],
		})
	await expect(t.fill({ orgId: t.acmeId, packageId, header })).resolves.toBe(
		'Bearer vault-item-value',
	)
	expect(resolve).toHaveBeenCalledWith(
		expect.objectContaining({
			provider: '1password',
			authorityPackageId: packageId,
		}),
	)
})

function heldSource(userId: string) {
	vi.spyOn(entitySources, 'getEntitySourceById').mockResolvedValue({
		id: 'source-held',
		published_commit: 'held-commit',
		serving_commit: 'served-commit',
		held_commit: 'held-commit',
		user_id: userId,
	} as unknown as Awaited<ReturnType<typeof entitySources.getEntitySourceById>>)
}

test("a commit held for approval does not widen the running code's declarations", async () => {
	const t = await setup()
	await t.storeSecret(t.acmeId, 'RESEND')
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/mailer',
	})
	enforcement(false)
	stamp(true)
	heldSource(t.acmeId)
	const loadNeeds = vi
		.spyOn(needsClosure, 'loadPublishedCredentialNeeds')
		.mockImplementation(async (input) =>
			input.source?.published_commit === 'held-commit' ? [need('RESEND')] : [],
		)
	await expect(
		t.fill({ orgId: t.acmeId, packageId, header: 'Bearer {{secret:RESEND}}' }),
	).rejects.toMatchObject({ code: 'credential_need_undeclared' })
	expect(loadNeeds).toHaveBeenCalledWith(
		expect.objectContaining({
			source: expect.objectContaining({ published_commit: 'served-commit' }),
		}),
	)
})

test('stamp presence reads the commit everyone runs while a newer one is held', async () => {
	const t = await setup()
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/mailer',
	})
	vi.spyOn(runtimeArtifacts, 'hasPublishedRuntimeArtifacts').mockReturnValue(
		true,
	)
	const readStamp = vi
		.spyOn(runtimeArtifacts, 'readPublishedCredentialStamp')
		.mockImplementation(async (input) =>
			input.publishedCommit === 'held-commit'
				? { version: 1, keys: [], depStamps: [], stampHash: 'abc' }
				: null,
		)
	heldSource(t.acmeId)
	await expect(
		stampPresence.packageCarriesCredentialStamp({
			env: t.env,
			request: null,
			orgId: t.acmeId,
			packageId,
		}),
	).resolves.toBe(false)
	expect(readStamp).toHaveBeenCalledWith(
		expect.objectContaining({ publishedCommit: 'served-commit' }),
	)
})
