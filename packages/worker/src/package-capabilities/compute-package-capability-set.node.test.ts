import { expect, test, vi } from 'vitest'
import { createSubscriptionDiscoverySourceMocks } from '#worker/test-support/package-subscription-source-mocks.ts'
import * as needsClosure from '#worker/credentials/credential-needs-closure.ts'
import { listOrgReachableCredentials } from '#worker/credentials/credential-candidates.ts'
import { persistIntegrationTokens } from '#worker/integrations/credentials.ts'
import { upsertIntegration } from '#worker/integrations/service.ts'
import {
	ownCredentialNeeds,
	ownManifestCredentialNeeds,
	type CredentialNeed,
} from '#worker/credentials/credential-needs.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { writePublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import {
	mappingFixtureBaseUrl,
	setupPackageCredentialMappingFixture,
} from '#worker/test-support/package-credential-mapping-fixture.ts'
import {
	computePackageCapabilitySet,
	mergeOwnNeedsOntoClosure,
} from './compute-package-capability-set.ts'
import { diffCapabilityReview } from './capability-review-diff.ts'

const mocks = vi.hoisted(() => ({
	loadPackageManifestBySourceId: vi.fn(),
}))

vi.mock('#worker/package-registry/source.ts', () =>
	createSubscriptionDiscoverySourceMocks(mocks.loadPackageManifestBySourceId),
)

const publishedCommit = 'commit-1'

async function setup(input: {
	kody?: Record<string, unknown>
	files?: Record<string, string> | null
	closure?: Array<CredentialNeed>
	withDependency?: boolean
}) {
	const t = await setupPackageCredentialMappingFixture({
		loadPackageManifestBySourceId: mocks.loadPackageManifestBySourceId,
	})
	await t.db
		.prepare(
			`INSERT INTO entity_sources (
				id, user_id, entity_kind, entity_id, repo_id, published_commit,
				manifest_path, source_root, created_at, updated_at
			) VALUES (?, ?, 'package', ?, ?, ?, 'package.json', '/', ?, ?)`,
		)
		.bind(
			t.savedPackage.sourceId,
			t.acmeId,
			t.savedPackage.id,
			`repo-${t.savedPackage.id}`,
			publishedCommit,
			'2026-10-13T00:00:00.000Z',
			'2026-10-13T00:00:00.000Z',
		)
		.run()
	const manifest = {
		name: '@acme/digest',
		kody: { id: 'digest', description: 'digest', ...input.kody },
	}
	const parsedManifest = input.kody?.credentials
		? parseAuthoredPackageJson({
				content: JSON.stringify(manifest),
				mode: 'published',
			})
		: null
	mocks.loadPackageManifestBySourceId.mockResolvedValue({
		manifest: parsedManifest ?? manifest,
	})
	vi.spyOn(needsClosure, 'loadPublishedCredentialNeeds').mockResolvedValue(
		input.closure ??
			(parsedManifest ? ownManifestCredentialNeeds(parsedManifest) : []),
	)
	if (input.files !== null) {
		const source = await getEntitySourceById(t.db, t.savedPackage.sourceId)
		await writePublishedSourceSnapshot({
			env: t.env,
			source: source!,
			files: {
				'package.json': JSON.stringify(manifest),
				'app/router.ts': 'export default { fetch: () => new Response("hi") }',
				...input.files,
			},
		})
	}
	// Account-wide credentials the package never declares. Self-authored
	// packages can read these implicitly, which is not a declared need.
	const unrelated = [
		await t.storeKey('paypalClientId', 'paypal'),
		await t.storeKey('stripeCourseSecretKey', 'stripe'),
		await t.storeKey('discordOfficialGatewayWebhookMessageCreated', 'discord'),
	]
	const compute = (actorPersonId?: typeof t.people.bea.personId) =>
		computePackageCapabilitySet({
			actorPersonId,
			bundledDependencies: input.withDependency
				? [
						{
							sourceId: 'dep-source',
							packageId: 'dep-package',
							kodyId: 'dep',
							publishedCommit,
						},
					]
				: undefined,
			env: t.env,
			ownerUserId: t.acmeId,
			packageId: t.savedPackage.id,
			packageKodyId: t.savedPackage.kodyId,
			sourceId: t.savedPackage.sourceId,
			requestUrl: mappingFixtureBaseUrl,
			publishedCommit,
		})
	return { ...t, unrelated, compute }
}

test('a package that declares nothing reaches no credentials and no storage, even with many account credentials', async () => {
	const t = await setup({})

	const { capabilitySet } = await t.compute()

	expect(capabilitySet.entries).toEqual([])
})

test('a visitor-supplied OAuth need declares no publisher credential access', async () => {
	const t = await setup({
		kody: {
			app: { entry: 'app/router.ts' },
			credentials: {
				calendar: {
					kind: 'oauth',
					provider: 'google',
					description: 'Read the visitor’s calendar',
					supplier: 'executor',
				},
			},
		},
	})
	for (const name of ['google-one', 'google-two']) {
		await upsertIntegration({
			env: t.env,
			userId: t.acmeId,
			config: {
				name,
				clientId: 'test-client',
				flow: 'pkce',
				tokenUrl: 'https://oauth2.googleapis.com/token',
				authorization: {
					authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
					scopes: ['openid'],
				},
				requiredHosts: ['www.googleapis.com'],
			},
			audit: null,
		})
		await persistIntegrationTokens({
			env: t.env,
			userId: t.acmeId,
			name,
			accessToken: 'fixture-token',
			refreshPolicy: 'not_applicable',
			audit: null,
		})
	}
	const reachable = await listOrgReachableCredentials({
		db: t.db,
		orgId: t.acmeId,
	})
	expect(
		reachable
			.filter(({ kind, provider }) => kind === 'oauth' && provider === 'google')
			.map(({ name }) => name)
			.sort(),
	).toEqual(['google-one', 'google-two'])
	const { capabilitySet, declarations } = await t.compute()
	expect(capabilitySet.entries).toEqual([])
	expect(declarations.credentialNeeds).toEqual([
		expect.objectContaining({ needKey: 'calendar', provider: 'google' }),
	])
})

test('a declared credential need lists only the credentials that fill it', async () => {
	const t = await setup({
		kody: {
			credentials: {
				resend: { description: 'Send the digest' },
			},
		},
	})
	const resendId = await t.storeKey('RESEND_KEY', 'resend')

	const { capabilitySet } = await t.compute()

	expect(capabilitySet.entries).toEqual([
		expect.objectContaining({
			kind: 'credential',
			credentialId: resendId,
			name: 'RESEND_KEY',
			source: 'need',
			needKey: 'resend',
			credentialKind: 'secret',
			hosts: ['api.example.com'],
			via: ['digest'],
		}),
	])
	for (const id of t.unrelated) {
		expect(
			capabilitySet.entries.map((entry) => entry.credentialId),
		).not.toContain(id)
	}
})

test('a declared need nothing fills is reported as unbound without changing the fingerprint', async () => {
	const t = await setup({
		kody: {
			credentials: {
				resend: { description: 'Send the digest' },
			},
		},
	})

	const { capabilitySet, declarations } = await t.compute()

	expect(capabilitySet.entries).toEqual([])
	expect(declarations.unboundNeeds).toEqual([
		{
			needKey: 'resend',
			description: 'Send the digest',
			provider: 'resend',
			via: ['digest'],
		},
	])

	const resendId = await t.storeKey('RESEND_KEY', 'resend')
	const bound = await t.compute()
	expect(bound.capabilitySet.entries).toEqual([
		expect.objectContaining({ credentialId: resendId, needKey: 'resend' }),
	])
	expect(bound.declarations.unboundNeeds).toEqual([])
	expect(
		diffCapabilityReview({
			before: capabilitySet.entries,
			after: bound.capabilitySet.entries,
			beforeDeclarations: declarations,
			afterDeclarations: bound.declarations,
		}).map(({ group, change }) => ({ group, change })),
	).toEqual([
		{ group: 'credential', change: 'added' },
		{ group: 'host', change: 'added' },
	])

	// setup() re-mocks the manifest, so compare against a no-needs package last.
	const empty = await setup({})
	expect(capabilitySet.fingerprint).toBe(
		(await empty.compute()).capabilitySet.fingerprint,
	)
})

test('declared manifest capability fields are reported for display', async () => {
	const t = await setup({ kody: { jobs: { nightly: {} } } })

	const { declarations } = await t.compute()

	expect(declarations.manifestFields).toEqual([
		{ field: 'jobs', via: ['digest'] },
	])
	expect(declarations.unboundNeeds).toEqual([])
})

test('an anonymous realtime opt-in is a capability entry that changes the fingerprint', async () => {
	const off = await (
		await setup({ kody: { app: { entry: 'app/router.ts' } } })
	).compute()
	expect(off.capabilitySet.entries).toEqual([])

	const receive = await (
		await setup({
			kody: {
				app: { entry: 'app/router.ts', realtime: { anonymous: 'receive' } },
			},
		})
	).compute()
	expect(receive.capabilitySet.entries).toEqual([
		{
			kind: 'realtime',
			anonymousRealtime: 'receive',
			hosts: [],
			via: ['digest'],
		},
	])

	const twoWay = await (
		await setup({
			kody: {
				app: { entry: 'app/router.ts', realtime: { anonymous: 'two-way' } },
			},
		})
	).compute()
	expect(twoWay.capabilitySet.entries).toEqual([
		expect.objectContaining({ kind: 'realtime', anonymousRealtime: 'two-way' }),
	])

	const fingerprints = new Set([
		off.capabilitySet.fingerprint,
		receive.capabilitySet.fingerprint,
		twoWay.capabilitySet.fingerprint,
	])
	expect(fingerprints.size).toBe(3)
})

test('an anonymous realtime opt-in without an app adds no entry', async () => {
	const t = await setup({
		kody: { app: { entry: '', realtime: { anonymous: 'two-way' } } },
	})

	const { capabilitySet } = await t.compute()

	expect(capabilitySet.entries).toEqual([])
})

test('a credential mapped to a declared need is listed even when its provider would not auto-resolve', async () => {
	const t = await setup({
		kody: {
			credentials: {
				resend: { description: 'Send the digest' },
			},
		},
	})
	const [, mappedId] = t.unrelated
	const now = '2026-10-13T00:00:00.000Z'
	await t.db
		.prepare(
			`INSERT INTO credential_mappings (
				id, org_id, package_id, need_key, target, credential_ids_json,
				created_at, updated_at
			) VALUES (?, ?, ?, 'resend', 'org', ?, ?, ?)`,
		)
		.bind(
			'mapping-1',
			t.acmeId,
			t.savedPackage.id,
			JSON.stringify([mappedId]),
			now,
			now,
		)
		.run()

	const before = await t.compute()
	expect(before.capabilitySet.entries).toEqual([
		expect.objectContaining({
			kind: 'credential',
			credentialId: mappedId,
			source: 'need',
			needKey: 'resend',
		}),
	])

	await t.db
		.prepare(`UPDATE credential_mappings SET credential_ids_json = ?`)
		.bind(JSON.stringify([]))
		.run()
	expect((await t.compute()).capabilitySet.fingerprint).not.toBe(
		before.capabilitySet.fingerprint,
	)
})

test('a need inherited from a dependency lists the credential mapped to it on this package', async () => {
	const t = await setup({
		closure: [
			{
				key: 'chat',
				provider: 'slack',
				description: 'Post the digest',
				multiple: false,
			},
		],
	})
	const [mappedId] = t.unrelated
	const now = '2026-10-13T00:00:00.000Z'
	await t.db
		.prepare(
			`INSERT INTO credential_mappings (
				id, org_id, package_id, need_key, target, credential_ids_json,
				created_at, updated_at
			) VALUES ('mapping-chat', ?, ?, 'chat', 'org', ?, ?, ?)`,
		)
		.bind(t.acmeId, t.savedPackage.id, JSON.stringify([mappedId]), now, now)
		.run()

	expect((await t.compute()).capabilitySet.entries).toEqual([
		expect.objectContaining({
			kind: 'credential',
			credentialId: mappedId,
			source: 'need',
			needKey: 'chat',
		}),
	])
})

test('mergeOwnNeedsOntoClosure keeps a live manifest visitor opt-in over a stale stored closure', () => {
	const closure = ownCredentialNeeds({
		database: { description: 'Rooms.' },
	})
	const own = ownManifestCredentialNeeds(
		parseAuthoredPackageJson({
			content: JSON.stringify({
				name: '@acme/rooms',
				kody: {
					description: 'Rooms.',
					credentials: {
						database: {
							description: 'Rooms.',
							ownerCredentialForVisitors: true,
						},
					},
				},
			}),
			mode: 'published',
		}),
	)
	expect(mergeOwnNeedsOntoClosure({ closure, own })).toEqual([
		expect.objectContaining({
			key: 'database',
			ownerCredentialForVisitors: true,
		}),
	])
	expect(
		mergeOwnNeedsOntoClosure({
			closure: own,
			own: ownCredentialNeeds({ database: { description: 'Rooms.' } }),
		}),
	).toEqual([
		expect.objectContaining({
			key: 'database',
			ownerCredentialForVisitors: true,
		}),
	])
})

test('a stale stored closure without the visitor flag still fingerprints visitor sharing from the live manifest', async () => {
	const t = await setup({
		kody: {
			credentials: {
				resend: {
					description: 'Send the digest',
					ownerCredentialForVisitors: true,
				},
			},
		},
		closure: ownCredentialNeeds({
			resend: { description: 'Send the digest' },
		}),
	})
	const resendId = await t.storeKey('RESEND_KEY', 'resend')
	const withFlag = await t.compute()
	expect(withFlag.capabilitySet.entries).toEqual([
		expect.objectContaining({
			credentialId: resendId,
			needKey: 'resend',
			ownerCredentialForVisitors: true,
		}),
	])

	vi.mocked(needsClosure.loadPublishedCredentialNeeds).mockResolvedValue(
		ownCredentialNeeds({ resend: { description: 'Send the digest' } }),
	)
	mocks.loadPackageManifestBySourceId.mockResolvedValue({
		manifest: {
			name: '@acme/digest',
			kody: {
				id: 'digest',
				description: 'digest',
				credentials: { resend: { description: 'Send the digest' } },
			},
		},
	})
	const withoutFlag = await t.compute()
	expect(withoutFlag.capabilitySet.fingerprint).not.toBe(
		withFlag.capabilitySet.fingerprint,
	)
	expect(withoutFlag.capabilitySet.entries).toEqual([
		expect.objectContaining({
			credentialId: resendId,
			source: 'need',
			needKey: 'resend',
		}),
	])
	expect(withoutFlag.capabilitySet.entries[0]).not.toHaveProperty(
		'ownerCredentialForVisitors',
	)
})

test('a need that shares a credential with visitors lists it as its own entry, even when also granted', async () => {
	const t = await setup({
		kody: {
			credentials: {
				resend: {
					description: 'Send the digest',
					ownerCredentialForVisitors: true,
				},
			},
		},
	})
	const resendId = await t.storeKey('RESEND_KEY', 'resend')
	const shared = await t.compute()
	expect(shared.capabilitySet.entries).toEqual([
		expect.objectContaining({
			credentialId: resendId,
			source: 'need',
			needKey: 'resend',
			ownerCredentialForVisitors: true,
		}),
	])

	await t.db
		.prepare(`UPDATE secret_entries SET allowed_packages = ? WHERE id = ?`)
		.bind(JSON.stringify([t.savedPackage.id]), resendId)
		.run()
	const granted = await t.compute()
	expect(
		granted.capabilitySet.entries.map((entry) => [
			entry.source,
			entry.ownerCredentialForVisitors ?? false,
		]),
	).toEqual(
		expect.arrayContaining([
			['grant', false],
			['need', true],
		]),
	)
	expect(granted.capabilitySet.entries).toHaveLength(2)

	vi.mocked(needsClosure.loadPublishedCredentialNeeds).mockResolvedValue(
		ownCredentialNeeds({ resend: { description: 'Send the digest' } }),
	)
	mocks.loadPackageManifestBySourceId.mockResolvedValue({
		manifest: {
			name: '@acme/digest',
			kody: {
				id: 'digest',
				description: 'digest',
				credentials: { resend: { description: 'Send the digest' } },
			},
		},
	})
	const unshared = await t.compute()
	expect(unshared.capabilitySet.entries).toEqual([
		expect.objectContaining({ credentialId: resendId, source: 'grant' }),
	])
	expect(unshared.capabilitySet.fingerprint).not.toBe(
		granted.capabilitySet.fingerprint,
	)
})

test('a secret mount and an explicit grant to this package are listed; other credentials are not', async () => {
	const t = await setup({
		kody: {
			secretMounts: { mail: { name: 'MAIL_TOKEN', scope: 'user' } },
		},
	})
	const mailId = await t.storeKey('MAIL_TOKEN', 'mailer')
	const grantedId = await t.storeKey('GRANTED_TOKEN', 'granted')
	await t.db
		.prepare(`UPDATE secret_entries SET allowed_packages = ? WHERE id = ?`)
		.bind(JSON.stringify([t.savedPackage.id]), grantedId)
		.run()

	const { capabilitySet } = await t.compute()

	expect(
		capabilitySet.entries.map((entry) => [entry.credentialId, entry.source]),
	).toEqual(
		expect.arrayContaining([
			[mailId, 'mount'],
			[grantedId, 'grant'],
		]),
	)
	expect(capabilitySet.entries).toHaveLength(2)
})

test('package storage is listed when the published source uses it, or when the source cannot be read', async () => {
	const uses = await setup({
		files: {
			'app/store.ts':
				"import { packageStorage } from 'kody:runtime'\nexport const store = packageStorage()",
		},
	})
	expect((await uses.compute()).capabilitySet.entries).toEqual([
		expect.objectContaining({
			kind: 'storage',
			storageId: uses.savedPackage.id,
		}),
	])

	const unknown = await setup({ files: null })
	expect((await unknown.compute()).capabilitySet.entries).toEqual([
		expect.objectContaining({ kind: 'storage' }),
	])
})

test('the fingerprint ignores account credentials the package does not declare', async () => {
	const t = await setup({})
	const before = (await t.compute()).capabilitySet.fingerprint

	await t.storeKey('anotherAccountKey', 'other')

	expect((await t.compute()).capabilitySet.fingerprint).toBe(before)
})

test('an app entry graph that only uses readOnlyPackageStorage() lists read-only storage', async () => {
	const app = { app: { entry: './app/router.ts' } }
	const reader = await setup({
		kody: app,
		files: {
			'app/router.ts':
				"import { readOnlyPackageStorage } from 'kody:runtime'\nexport default { fetch: async () => Response.json(await readOnlyPackageStorage().get('x')) }",
			'src/job.ts':
				"import { packageStorage } from 'kody:runtime'\nexport default () => packageStorage().set('x', 1)",
		},
	})
	expect((await reader.compute()).capabilitySet.entries).toEqual([
		expect.objectContaining({
			kind: 'storage',
			storageId: reader.savedPackage.id,
			storageAccess: 'read',
		}),
	])

	const mixed = await setup({
		kody: app,
		files: {
			'app/router.ts':
				"import { readOnlyPackageStorage, packageStorage } from 'kody:runtime'\nexport default { fetch: async () => { await packageStorage().set('x', 1); return Response.json(await readOnlyPackageStorage().get('x')) } }",
		},
	})
	const [entry] = (await mixed.compute()).capabilitySet.entries
	expect(entry).toMatchObject({ kind: 'storage' })
	expect(entry?.storageAccess).toBeUndefined()
})

test('a package without an app keeps read and write even when it only uses readOnlyPackageStorage()', async () => {
	const t = await setup({
		files: {
			'src/job.ts':
				"import { readOnlyPackageStorage } from 'kody:runtime'\nexport default () => readOnlyPackageStorage().get('x')",
		},
	})
	const [entry] = (await t.compute()).capabilitySet.entries
	expect(entry).toMatchObject({ kind: 'storage', storageId: t.savedPackage.id })
	expect(entry?.storageAccess).toBeUndefined()
})

test('only an explicit app mapping keeps new provider candidates out of the approval fingerprint', async () => {
	const t = await setup({
		withDependency: true,
		kody: {
			app: { entry: 'app/router.ts' },
			credentials: { mail: { description: 'Send mail' } },
		},
	})
	const first = await t.storeKey('first', 'mail')
	await t.db
		.prepare(`INSERT INTO credential_mappings(id,org_id,package_id,need_key,target,credential_ids_json,created_at,updated_at)
 VALUES('mail-pick',?,?,'mail','org',?,'now','now')`)
		.bind(t.acmeId, t.savedPackage.id, JSON.stringify([first]))
		.run()
	const before = await t.compute(t.people.bea.personId)
	expect(before.capabilitySet.entries).toContainEqual(
		expect.objectContaining({ credentialId: first }),
	)
	const second = await t.storeKey('second', 'mail')
	await t.grantUse(second, 'ann')
	const fallback = await t.compute(t.people.ann.personId)
	expect(fallback.capabilitySet.entries).toContainEqual(
		expect.objectContaining({ credentialId: second }),
	)
	expect(
		(await t.compute(t.people.bea.personId)).capabilitySet.fingerprint,
	).toBe(before.capabilitySet.fingerprint)
	await t.db
		.prepare(
			"UPDATE secret_entries SET expires_at='2020-01-01T00:00:00.000Z' WHERE id=?",
		)
		.bind(first)
		.run()
	const expired = await t.compute(t.people.bea.personId)
	expect(expired.capabilitySet.entries).toContainEqual(
		expect.objectContaining({ credentialId: second }),
	)
	expect(expired.capabilitySet.entries).not.toContainEqual(
		expect.objectContaining({ credentialId: first }),
	)
	await t.db
		.prepare('UPDATE secret_entries SET expires_at=NULL WHERE id=?')
		.bind(first)
		.run()
	await t.db
		.prepare("DELETE FROM credential_mappings WHERE id='mail-pick'")
		.run()
	expect(
		(await t.compute(t.people.bea.personId)).capabilitySet.fingerprint,
	).not.toBe(before.capabilitySet.fingerprint)
})
