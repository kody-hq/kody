import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import {
	applyPublishedCredentialMappingPrune,
	planPublishedCredentialMappingPrune,
	pruneCredentialMappingsAfterPublish,
	prunePublishedCredentialMappings,
} from '#worker/repo/prune-published-credential-mappings.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { optionalOrgAuditWriter } from '#worker/orgs/org-audit.ts'
import { adminStaleCredentialMappingsCleanupCapability } from '#mcp/capabilities/admin/admin-stale-credential-mappings-cleanup.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { openCredentialClient } from '#worker/credentials/credential-client.ts'
import { verifyCredentialClientHandle } from '#worker/credentials/credential-client-handle.ts'
import {
	buildPublishedCredentialNeedsKvKey,
	buildPublishedBundleArtifactKvKey,
	buildPublishedSourceManifestSnapshotKvKey,
	buildPublishedSourceSnapshotKvKey,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { scanCredentialSourceUsage } from '#worker/package-transfer/credentials.ts'
import { readCredentialNeedsForPrune } from '#worker/package-transfer/credential-needs-for-scan.ts'
import { resolveSavedPackageImport } from '#worker/package-runtime/package-import-resolution.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import {
	dst,
	now,
	pkgA,
	pkgB,
	pkgC,
	src,
} from '#worker/test-support/org-transfer.ts'
import {
	kvValues,
	seedCredential,
	insertArtifact,
	gammaDependency,
	declareExampleNeed,
	transfer,
	testEnv,
	addPackage,
} from '#worker/test-support/credential-transfer.ts'

vi.mock('#mcp/memory/memory-vectorize.ts', () => ({
	memoryVectorId: (memoryId: string) => `memory_${memoryId}`,
	deleteMemoryVector: vi.fn(async () => {}),
	upsertMemoryVector: vi.fn(async () => {}),
}))

vi.mock('#worker/package-registry/source.ts', async (importOriginal) => ({
	...(await importOriginal<
		typeof import('#worker/package-registry/source.ts')
	>()),
	loadServingPackageManifestBySourceId: async () => ({
		manifest: { kody: {} },
	}),
}))

vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({ listJobsForUser: async () => [] }),
}))

vi.mock('#worker/mcp-client/hub-transfer.ts', () => ({
	mcpClientHubTransferStub: () => ({
		listServerIdsForTransfer: async () => [],
	}),
}))

test.each([
	{ target: 'org', ids: 'moved', directKind: 'mapping' },
	{ target: 'mine', ids: 'moved', directKind: 'mapping' },
	{ target: 'enablement', ids: 'moved', directKind: 'mapping' },
	{ target: 'org', ids: 'missing', directKind: 'code' },
	{ target: 'org', ids: 'none', directKind: null },
	{ target: null, ids: 'none', directKind: 'code' },
])(
	'scan reports direct need resolution for $target/$ids',
	async ({ target, ids, directKind }) => {
		const { sqlite, db, credentialId } = await seedCredential()
		declareExampleNeed(sqlite, 'beta')
		if (target === 'enablement')
			sqlite.exec(`
				INSERT INTO enablements (
					id, org_id, package_id, trigger_kind, trigger_name, instance_id,
					enabler_user_id, origin, enabled_at, updated_at
				) VALUES ('enablement-fixture', '${src}', '${pkgB}', 'cron',
					'fixture', 'fixture', 'person-brad', 'enabled', '${now}', '${now}');
			`)
		if (target) {
			sqlite
				.prepare(
					`INSERT INTO credential_mappings (
					id, org_id, package_id, need_key, target, person_user_id,
					enablement_id, credential_ids_json, created_at, updated_at
				) VALUES ('fixture-mapping', ?, ?, 'example', ?, ?, ?, ?, ?, ?)`,
				)
				.run(
					src,
					pkgB,
					target,
					target === 'org' ? '' : 'person-brad',
					target === 'enablement' ? 'enablement-fixture' : '',
					JSON.stringify(
						ids === 'none' ? [] : [ids === 'moved' ? credentialId : 'missing'],
					),
					now,
					now,
				)
		}
		const { source_users, unknown } = await scanCredentialSourceUsage({
			env: testEnv(db),
			from: { id: src, slug: 'source-fixture' },
			credentialIds: new Set([credentialId]),
			packageIds: new Set([pkgA, pkgC]),
			cursor: null,
		})
		expect(unknown).toEqual([])
		expect(source_users).toEqual(
			directKind
				? [
						{
							credential: 'API_KEY',
							kind: directKind,
							subject: expect.stringMatching(/\/beta$/),
						},
					]
				: [],
		)
		if (target === 'enablement') return
		const env = testEnv(db)
		const callerContext = createMcpCallerContext({
			source: { kind: 'session' },
			baseUrl: 'https://kody.test',
			orgBinding: { org: { id: src, slug: 'source-fixture' }, role: 'owner' },
			user: {
				userId: personIdFromStored('person-brad'),
				username: 'fixture',
				email: 'fixture@example.test',
				displayName: 'Fixture',
				roles: [],
			},
		})
		const binding = 'run:fixture'
		const runtime = openCredentialClient(
			{ env, callerContext, binding, packageId: pkgB },
			{ key: 'example' },
		)
		if (!directKind) {
			await expect(runtime).rejects.toThrow('credential_unbound')
			return
		}
		const opened = await runtime
		const handle = await verifyCredentialClientHandle({
			env,
			token: opened.handle,
			request: callerContext.request,
			binding,
		})
		expect(handle.id).toBe(credentialId)
		expect(source_users[0]?.credential).toBe(opened.name)
	},
)

test('the scan counts provider picks that differ by caller scope', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareExampleNeed(sqlite, 'beta')
	sqlite.exec(`
		INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id)
		VALUES ('fixture-member', 'member@example.test', 'x', 'person-fixture', '${dst}');
		INSERT INTO org_memberships (org_id, user_id, role, created_at)
		VALUES ('${src}', 'person-fixture', 'member', '${now}');
		INSERT INTO grants (
			id, org_id, resource_type, resource_id, subject_type, subject_id,
			created_by_user_id, created_at, updated_at
		) VALUES ('fixture-package', '${src}', 'package', '${pkgB}', 'user',
			'person-fixture', 'person-brad', '${now}', '${now}');
		INSERT INTO grant_permissions (grant_id, permission)
		VALUES ('fixture-package', 'package:execute');
		INSERT INTO secret_buckets (id, user_id, scope, binding_key)
		VALUES ('fixture-personal', '${dst}', 'user', '');
		INSERT INTO secret_entries (bucket_id, name, encrypted_value, provider)
		VALUES ('fixture-personal', 'PERSONAL_KEY', 'fixture-value', 'example');
		INSERT INTO credential_org_grants (credential_id, user_id, org_id, created_at)
		SELECT id, 'person-fixture', '${src}', '${now}' FROM secret_entries
		WHERE name = 'PERSONAL_KEY';
	`)
	const env = testEnv(db)
	const openAs = (userId: string, role: 'owner' | 'member') =>
		openCredentialClient(
			{
				env,
				callerContext: createMcpCallerContext({
					source: { kind: 'session' },
					baseUrl: 'https://kody.test',
					orgBinding: { org: { id: src, slug: 'source-fixture' }, role },
					user: {
						userId: personIdFromStored(userId),
						username: 'fixture',
						email: 'fixture@example.test',
						displayName: 'Fixture',
						roles: [],
					},
				}),
				binding: 'run:fixture',
				packageId: pkgB,
			},
			{ key: 'example' },
		)
	await expect(openAs('person-brad', 'owner')).resolves.toMatchObject({
		name: 'API_KEY',
	})
	await expect(openAs('person-fixture', 'member')).resolves.toMatchObject({
		name: 'PERSONAL_KEY',
	})
	const scan = await scanCredentialSourceUsage({
		env,
		from: { id: src, slug: 'source-fixture' },
		credentialIds: new Set([credentialId]),
		packageIds: new Set([pkgA, pkgC]),
		cursor: null,
	})
	expect(scan.source_users).toEqual([
		{ credential: 'API_KEY', kind: 'code', subject: '@bradhave/beta' },
	])
})

test('a visible org mapping prevents an unmapped provider match in every caller pool', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareExampleNeed(sqlite, 'beta')
	sqlite.exec(`
		INSERT INTO secret_entries (bucket_id, name, encrypted_value, provider)
		SELECT bucket_id, 'MAPPED_KEY', encrypted_value, provider
		FROM secret_entries WHERE id = '${credentialId}';
		INSERT INTO credential_mappings (id, org_id, package_id, need_key, target,
			credential_ids_json, created_at, updated_at)
		SELECT 'fixture-mapping', '${src}', '${pkgB}', 'example', 'org',
			json_array(id), '${now}', '${now}'
		FROM secret_entries WHERE name = 'MAPPED_KEY';
	`)
	const scan = await scanCredentialSourceUsage({
		env: testEnv(db),
		from: { id: src, slug: 'source-fixture' },
		credentialIds: new Set([credentialId]),
		packageIds: new Set([pkgA, pkgC]),
		cursor: null,
	})
	expect(scan.unknown).toEqual([])
	expect(scan.source_users).toEqual([])
})

test.each([
	{ label: 'dependency opens', packageId: pkgC, keyPackageId: pkgB },
	{ label: 'importer opens', packageId: pkgB, keyPackageId: pkgC },
])(
	'an inherited credential is reported when the $label it',
	async ({ packageId, keyPackageId }) => {
		const { sqlite, db, credentialId } = await seedCredential()
		const need = {
			key: 'example',
			provider: 'example',
			description: 'Example.',
			multiple: false,
		}
		insertArtifact(sqlite, { kodyId: 'gamma', needs: [need] })
		insertArtifact(sqlite, {
			kodyId: 'beta',
			dependencies: [gammaDependency],
			needs: [{ ...need, from: gammaDependency.packageName }],
		})
		sqlite.exec(`
		INSERT INTO secret_buckets (id, user_id, scope, binding_key)
		VALUES ('package-key', '${src}', 'package', '${keyPackageId}');
		INSERT INTO secret_entries (bucket_id, name, encrypted_value, provider)
		VALUES ('package-key', 'example', 'fixture-value', 'example');
	`)
		const env = testEnv(db)
		const callerContext = createMcpCallerContext({
			source: { kind: 'session' },
			baseUrl: 'https://kody.test',
			orgBinding: { org: { id: src, slug: 'source-fixture' }, role: 'owner' },
			user: {
				userId: personIdFromStored('person-brad'),
				username: 'fixture',
				email: 'fixture@example.test',
				displayName: 'Fixture',
				roles: [],
			},
		})
		await expect(
			openCredentialClient(
				{
					env,
					callerContext,
					binding: 'run:fixture',
					packageId,
					runEntries: async () => ({
						packageIds: [pkgB],
						entryByKey: new Map([['example', pkgB]]),
					}),
				},
				{ key: 'example' },
			),
		).resolves.toMatchObject({ name: 'API_KEY' })
		const { source_users, unknown } = await scanCredentialSourceUsage({
			env,
			from: { id: src, slug: 'source-fixture' },
			credentialIds: new Set([credentialId]),
			packageIds: new Set([pkgA, pkgC]),
			cursor: null,
		})
		expect(unknown).toEqual([])
		expect(source_users).toEqual([
			{
				credential: 'API_KEY',
				kind: 'code',
				subject: `@bradhave/beta through ${gammaDependency.packageName}`,
			},
		])
	},
)

test('a republished importer matches a redirected need to the recorded dependency', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	consoleWarn.mockImplementation(() => {})
	const oldName = '@haveman/gamma'
	sqlite.exec(`
		INSERT INTO package_owner_redirects
			(old_owner_id, old_slug, package_id, transfer_id, created_at)
		VALUES ('${dst}', 'gamma', '${pkgC}', 'fixture-transfer', '${now}');
		INSERT INTO secret_buckets (id, user_id, scope, binding_key)
		VALUES ('importer-key', '${src}', 'package', '${pkgB}');
		INSERT INTO secret_entries (bucket_id, name, encrypted_value, provider)
		VALUES ('importer-key', 'example', 'fixture-value', 'example');
	`)
	await expect(
		resolveSavedPackageImport({
			db,
			userId: src,
			specifier: `kody:${oldName}`,
		}),
	).resolves.toMatchObject({
		row: { id: pkgC, name: gammaDependency.packageName },
	})
	expect(consoleWarn).toHaveBeenCalledWith(
		'package-import-redirect',
		expect.objectContaining({ deprecation: expect.stringContaining(oldName) }),
	)
	const need = {
		key: 'example',
		provider: 'example',
		description: 'Example.',
		multiple: false,
	}
	insertArtifact(sqlite, { kodyId: 'gamma', needs: [need] })
	insertArtifact(sqlite, {
		kodyId: 'beta',
		dependencies: [gammaDependency],
		needs: [{ ...need, from: oldName }],
	})
	const args = {
		env: testEnv(db),
		from: { id: src, slug: 'source-fixture' },
		credentialIds: new Set([credentialId]),
		packageIds: new Set([pkgA, pkgC]),
		cursor: null,
	}
	const { source_users, unknown, digests } =
		await scanCredentialSourceUsage(args)
	expect(unknown).toEqual([])
	expect(source_users).toEqual([
		{
			credential: 'API_KEY',
			kind: 'code',
			subject: `@bradhave/beta through ${oldName}`,
		},
	])
	sqlite.exec(
		`DELETE FROM package_owner_redirects WHERE transfer_id = 'fixture-transfer'`,
	)
	const rescanned = await scanCredentialSourceUsage(args)
	expect(rescanned.digests).not.toEqual(digests)
	expect(rescanned.unknown).toEqual([
		{
			package: '@bradhave/beta',
			reason: `could not identify the credential need's declaring package: ${oldName}`,
		},
	])
})

test('a legacy importer stays unknown after its dependency republishes', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const artifact = { sourceId: 'src-beta', publishedCommit: 'commit-1' }
	insertArtifact(sqlite, { kodyId: 'beta', dependencies: [gammaDependency] })
	kvValues.delete(buildPublishedCredentialNeedsKvKey(artifact))
	kvValues.set(
		buildPublishedSourceSnapshotKvKey(artifact),
		JSON.stringify({
			version: 1,
			...artifact,
			manifestPath: 'package.json',
			sourceRoot: '',
			files: {
				'package.json': JSON.stringify({
					name: '@bradhave/beta',
					exports: { '.': './index.ts' },
					kody: { description: 'Example package.' },
				}),
				'index.ts': "export { default } from 'kody:@bradhave/gamma'",
			},
		}),
	)
	const args = {
		env: testEnv(db),
		from: { id: src, slug: 'bradhave' },
		credentialIds: new Set([credentialId]),
		packageIds: new Set([pkgA, pkgC]),
		cursor: null,
	}
	const before = await scanCredentialSourceUsage(args)
	expect(before.unknown).toEqual([
		{
			package: '@bradhave/beta',
			reason: 'no stored needs closure; ask the package owner to republish',
		},
	])
	expect(before.source_users).toEqual([])
	expect((await scanCredentialSourceUsage(args)).cached).toBe(0)
	declareExampleNeed(sqlite, 'alpha')
	sqlite.exec(
		"UPDATE entity_sources SET published_commit = 'commit-2' WHERE id = 'src-gamma'",
	)
	const nested = { sourceId: 'src-gamma', publishedCommit: 'commit-2' }
	kvValues.set(
		buildPublishedSourceSnapshotKvKey(nested),
		JSON.stringify({
			version: 1,
			...nested,
			manifestPath: 'package.json',
			sourceRoot: '',
			files: {
				'package.json': JSON.stringify({
					name: '@bradhave/gamma',
					exports: { '.': './index.ts' },
					kody: { description: 'Example package.' },
				}),
				'index.ts': "export { default } from 'kody:@bradhave/alpha'",
			},
		}),
	)
	kvValues.set(
		buildPublishedSourceManifestSnapshotKvKey(nested),
		JSON.stringify({
			version: 1,
			...nested,
			manifestContent: JSON.stringify({
				name: '@bradhave/gamma',
				exports: { '.': './index.ts' },
				kody: { description: 'Example package.' },
			}),
		}),
	)
	kvValues.delete(buildPublishedCredentialNeedsKvKey(gammaDependency))
	sqlite.exec(
		"UPDATE published_bundle_artifacts SET published_commit = 'commit-2' WHERE source_id = 'src-gamma'",
	)
	const digests = await scanCredentialSourceUsage({
		...args,
		digestsOnly: true,
	})
	expect(digests.digests).not.toEqual(before.digests)
	const after = await scanCredentialSourceUsage(args)
	expect(after.cached).toBe(0)
	expect(after.unknown).toEqual([
		{
			package: '@bradhave/beta',
			reason: 'no stored needs closure; ask the package owner to republish',
		},
	])
	expect(after.source_users).toEqual([])
})

test('a manifest-only dependency does not make a legacy importer readable', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const root = { sourceId: 'src-beta', publishedCommit: 'commit-1' }
	const dependency = { sourceId: 'src-gamma', publishedCommit: 'commit-1' }
	insertArtifact(sqlite, { kodyId: 'beta', dependencies: [gammaDependency] })
	kvValues.delete(buildPublishedCredentialNeedsKvKey(root))
	kvValues.delete(buildPublishedCredentialNeedsKvKey(dependency))
	kvValues.set(
		buildPublishedSourceSnapshotKvKey(root),
		JSON.stringify({
			version: 1,
			...root,
			manifestPath: 'package.json',
			sourceRoot: '',
			files: {
				'package.json': JSON.stringify({
					name: '@bradhave/beta',
					exports: { '.': './index.ts' },
					kody: { description: 'Example package.' },
				}),
				'index.ts': "export { default } from 'kody:@bradhave/gamma'",
			},
		}),
	)
	kvValues.set(
		buildPublishedSourceManifestSnapshotKvKey(dependency),
		JSON.stringify({
			version: 1,
			...dependency,
			manifestContent: JSON.stringify({
				name: '@bradhave/gamma',
				exports: { '.': './index.ts' },
				kody: { description: 'Example package.' },
			}),
		}),
	)
	const result = await scanCredentialSourceUsage({
		env: testEnv(db),
		from: { id: src, slug: 'bradhave' },
		credentialIds: new Set([credentialId]),
		packageIds: new Set([pkgA, pkgC]),
		cursor: null,
	})
	expect(result.unknown).toEqual([
		{
			package: '@bradhave/beta',
			reason: 'no stored needs closure; ask the package owner to republish',
		},
	])
})

test('a legacy importer stays unknown across serving and pending dependency changes', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const root = { sourceId: 'src-beta', publishedCommit: 'commit-1' }
	declareExampleNeed(sqlite, 'gamma')
	insertArtifact(sqlite, { kodyId: 'beta', dependencies: [gammaDependency] })
	kvValues.delete(buildPublishedCredentialNeedsKvKey(root))
	kvValues.set(
		buildPublishedSourceSnapshotKvKey(root),
		JSON.stringify({
			version: 1,
			...root,
			manifestPath: 'package.json',
			sourceRoot: '',
			files: {
				'package.json': JSON.stringify({
					name: '@bradhave/beta',
					exports: { '.': './index.ts' },
					kody: { description: 'Example package.' },
				}),
				'index.ts': "export { default } from 'kody:@bradhave/gamma'",
			},
		}),
	)
	sqlite.exec(`UPDATE entity_sources SET published_commit = 'commit-2',
		held_commit = 'commit-2', serving_commit = 'commit-1' WHERE id = 'src-gamma'`)
	kvValues.set(
		buildPublishedCredentialNeedsKvKey({
			sourceId: 'src-gamma',
			publishedCommit: 'commit-2',
		}),
		'[]',
	)
	const args = {
		env: testEnv(db),
		from: { id: src, slug: 'bradhave' },
		credentialIds: new Set([credentialId]),
		packageIds: new Set([pkgA, pkgC]),
		cursor: null,
	}
	const held = await scanCredentialSourceUsage(args)
	expect(held.unknown).toEqual([
		{
			package: '@bradhave/beta',
			reason: 'no stored needs closure; ask the package owner to republish',
		},
	])
	expect(held.source_users).toEqual([])
	sqlite.exec(`UPDATE entity_sources SET serving_commit = 'commit-2',
		held_commit = NULL WHERE id = 'src-gamma'`)
	const approved = await scanCredentialSourceUsage(args)
	expect(approved.unknown).toEqual([
		{
			package: '@bradhave/beta',
			reason: 'no stored needs closure; ask the package owner to republish',
		},
	])
	expect(approved.cached).toBe(0)
	expect(approved.source_users).toEqual([])
	expect((await scanCredentialSourceUsage(args)).cached).toBe(0)
	sqlite.exec(`UPDATE entity_sources SET published_commit = 'commit-3',
		held_commit = 'commit-3' WHERE id = 'src-gamma'`)
	const pending = { sourceId: 'src-gamma', publishedCommit: 'commit-3' }
	kvValues.set(
		buildPublishedCredentialNeedsKvKey(pending),
		JSON.stringify([
			{
				key: 'newExample',
				provider: 'example',
				description: 'Example.',
				multiple: false,
			},
		]),
	)
	const pendingOnly = await scanCredentialSourceUsage(args)
	expect(pendingOnly.unknown).toEqual([
		{
			package: '@bradhave/beta',
			reason: 'no stored needs closure; ask the package owner to republish',
		},
	])
	expect(pendingOnly.cached).toBe(0)
	expect(pendingOnly.source_users).toEqual(held.source_users)
	sqlite.exec(`UPDATE entity_sources SET published_commit = 'commit-4',
		held_commit = 'commit-4' WHERE id = 'src-gamma'`)
	expect((await scanCredentialSourceUsage(args)).unknown).toEqual([
		{
			package: '@bradhave/beta',
			reason: 'no stored needs closure; ask the package owner to republish',
		},
	])
})

test('a renamed dependency does not make a legacy importer readable', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const artifact = { sourceId: 'src-beta', publishedCommit: 'commit-1' }
	declareExampleNeed(sqlite, 'gamma')
	insertArtifact(sqlite, { kodyId: 'beta', dependencies: [gammaDependency] })
	kvValues.delete(buildPublishedCredentialNeedsKvKey(artifact))
	kvValues.set(
		buildPublishedSourceSnapshotKvKey(artifact),
		JSON.stringify({
			version: 1,
			...artifact,
			manifestPath: 'package.json',
			sourceRoot: '',
			files: {
				'package.json': JSON.stringify({
					name: '@bradhave/beta',
					exports: { '.': './index.ts' },
					kody: { description: 'Example package.' },
				}),
				'index.ts': "export { default } from 'kody:@bradhave/gamma'",
			},
		}),
	)
	sqlite.exec(`
		UPDATE saved_packages SET name = '@bradhave/renamed', kody_id = 'renamed'
		 WHERE source_id = 'src-gamma';
		UPDATE entity_sources SET published_commit = 'commit-2' WHERE id = 'src-gamma';
	`)
	kvValues.set(
		buildPublishedCredentialNeedsKvKey({
			sourceId: 'src-gamma',
			publishedCommit: 'commit-2',
		}),
		'[]',
	)
	const result = await scanCredentialSourceUsage({
		env: testEnv(db),
		from: { id: src, slug: 'bradhave' },
		credentialIds: new Set([credentialId]),
		packageIds: new Set([pkgA, pkgC]),
		cursor: null,
	})
	expect(result.unknown).toEqual([
		{
			package: '@bradhave/beta',
			reason: 'no stored needs closure; ask the package owner to republish',
		},
	])
	expect(result.source_users).toEqual([])
})

test('cleanup keeps a live need pinned through a renamed legacy dependency', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const env = { ...testEnv(db), AUDIT_DB: createAuditTestDb() }
	const alphaPin = {
		sourceId: 'src-alpha',
		publishedCommit: 'commit-1',
		kodyId: 'alpha',
		packageName: '@bradhave/alpha',
		packageId: pkgA,
	}
	declareExampleNeed(sqlite, 'alpha')
	insertArtifact(sqlite, { kodyId: 'beta', dependencies: [gammaDependency] })
	insertArtifact(sqlite, { kodyId: 'gamma', dependencies: [alphaPin] })
	for (const [name, imported] of [
		['beta', 'gamma'],
		['gamma', 'alpha'],
		['alpha', null],
	] as const) {
		const identity = { sourceId: `src-${name}`, publishedCommit: 'commit-1' }
		const manifestContent = JSON.stringify({
			name: `@bradhave/${name}`,
			exports: { '.': './index.ts' },
			kody: { description: 'Example package.' },
		})
		if (imported) {
			kvValues.delete(buildPublishedCredentialNeedsKvKey(identity))
			kvValues.set(
				buildPublishedSourceSnapshotKvKey(identity),
				JSON.stringify({
					version: 1,
					...identity,
					manifestPath: 'package.json',
					sourceRoot: '',
					files: {
						'package.json': manifestContent,
						'index.ts': `export { default } from 'kody:@bradhave/${imported}'`,
					},
				}),
			)
		} else {
			kvValues.set(
				buildPublishedSourceManifestSnapshotKvKey(identity),
				JSON.stringify({
					version: 1,
					...identity,
					manifestContent,
				}),
			)
		}
	}
	sqlite.exec(`
		UPDATE saved_packages SET name = '@bradhave/renamed', kody_id = 'renamed'
		 WHERE source_id = 'src-gamma';
		UPDATE entity_sources SET published_commit = 'commit-2' WHERE id = 'src-alpha';
	`)
	const latest = { sourceId: 'src-alpha', publishedCommit: 'commit-2' }
	kvValues.set(buildPublishedCredentialNeedsKvKey(latest), '[]')
	kvValues.set(
		buildPublishedSourceManifestSnapshotKvKey(latest),
		JSON.stringify({
			version: 1,
			...latest,
			manifestContent: JSON.stringify({
				name: '@bradhave/alpha',
				exports: { '.': './index.ts' },
				kody: { description: 'Example package.' },
			}),
		}),
	)
	sqlite
		.prepare(`INSERT INTO credential_mappings (
		id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at
	) VALUES ('live-mapping', ?, ?, 'example', 'org', ?, ?, ?)`)
		.run(src, pkgB, JSON.stringify([credentialId]), now, now)
	const input = {
		env,
		ownerId: src,
		packageId: pkgB,
		sourceId: 'src-beta',
		publishedCommit: 'commit-1',
		apply: true,
		audit: optionalOrgAuditWriter(env, { userId: 'person-brad' }),
	}
	expect(await prunePublishedCredentialMappings(input)).toEqual({
		stale: 0,
		deleted: 0,
		unreadable: true,
	})
	sqlite.exec(
		"UPDATE published_bundle_artifacts SET dependencies_json = '[]' WHERE source_id = 'src-gamma'",
	)
	expect(await prunePublishedCredentialMappings(input)).toEqual({
		stale: 0,
		deleted: 0,
		unreadable: true,
	})
	expect(
		sqlite
			.prepare("SELECT id FROM credential_mappings WHERE id = 'live-mapping'")
			.get(),
	).toEqual({ id: 'live-mapping' })
})

test('publish prunes only undeclared mappings, at the serving commit, and audits once', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareExampleNeed(sqlite, 'beta')
	for (const key of ['example', 'removed']) {
		sqlite
			.prepare(
				`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at)
				 VALUES (?, ?, ?, ?, 'org', ?, ?, ?)`,
			)
			.run(
				`map-${key}`,
				src,
				pkgB,
				key,
				JSON.stringify([credentialId]),
				now,
				now,
			)
	}
	const auditDb = createAuditTestDb()
	const env = { ...testEnv(db), AUDIT_DB: auditDb }
	const publishedCommit = 'commit-1'
	kvValues.set(
		buildPublishedSourceManifestSnapshotKvKey({
			sourceId: 'src-beta',
			publishedCommit,
		}),
		JSON.stringify({
			version: 1,
			sourceId: 'src-beta',
			publishedCommit,
			manifestContent: JSON.stringify({
				name: '@bradhave/beta',
				exports: { '.': './index.ts' },
				kody: { description: 'Example package.' },
			}),
		}),
	)
	const source = {
		id: 'src-beta',
		user_id: src,
		entity_id: pkgB,
		entity_kind: 'package',
	}
	const readMappings = () =>
		sqlite
			.prepare('SELECT need_key FROM credential_mappings ORDER BY need_key')
			.all()
	expect(
		await prunePublishedCredentialMappings({
			env,
			ownerId: src,
			packageId: pkgB,
			sourceId: source.id,
			publishedCommit,
			apply: false,
			audit: null,
		}),
	).toEqual({ stale: 1, deleted: 0, unreadable: false })
	sqlite
		.prepare(
			"UPDATE entity_sources SET serving_commit = 'old-commit' WHERE id = ?",
		)
		.run(source.id)
	await pruneCredentialMappingsAfterPublish({
		env,
		source,
		publishedCommit,
		actorUserId: 'person-brad',
	})
	expect(readMappings()).toEqual([
		{ need_key: 'example' },
		{ need_key: 'removed' },
	])
	sqlite
		.prepare('UPDATE entity_sources SET serving_commit = ? WHERE id = ?')
		.run(publishedCommit, source.id)
	for (let attempt = 0; attempt < 2; attempt += 1)
		await pruneCredentialMappingsAfterPublish({
			env,
			source,
			publishedCommit,
			actorUserId: 'person-brad',
		})
	expect(readMappings()).toEqual([{ need_key: 'example' }])
	const audit = await auditDb
		.prepare('SELECT action, actor_user_id FROM org_audit_events')
		.all()
	expect(audit.results).toEqual([
		{ action: 'credential.mapping.pruned', actor_user_id: 'person-brad' },
	])
})

function retainFixtureBundles(
	identity: { sourceId: string; publishedCommit: string },
	dependencies: Array<unknown>,
) {
	for (const kind of ['module', 'importable-module'] as const) {
		const target = {
			...identity,
			kind,
			entryPoint: 'index.ts',
			artifactName: '.',
		}
		kvValues.set(
			buildPublishedBundleArtifactKvKey(target),
			JSON.stringify({
				...target,
				version: 1,
				mainModule: 'index.js',
				modules: { 'index.js': 'export default 1' },
				dependencies,
			}),
		)
	}
}

test('pruning keeps mappings declared by nested pinned or pending dependencies', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareExampleNeed(sqlite, 'alpha')
	insertArtifact(sqlite, {
		kodyId: 'gamma',
		dependencies: [{ sourceId: 'src-alpha', publishedCommit: 'commit-1' }],
	})
	insertArtifact(sqlite, { kodyId: 'beta', dependencies: [gammaDependency] })
	sqlite.exec(`
		UPDATE entity_sources SET serving_commit = 'commit-1', published_commit = 'commit-2',
			held_commit = 'commit-2' WHERE id = 'src-gamma';
		INSERT INTO published_bundle_artifacts (
			id, user_id, source_id, published_commit, artifact_kind, entry_point,
			kv_key, dependencies_json, created_at, updated_at
		)
		SELECT 'pending-gamma', user_id, source_id, 'commit-2', artifact_kind, 'pending.ts',
			'kv-pending-gamma', dependencies_json, created_at, updated_at
		FROM published_bundle_artifacts WHERE source_id = 'src-gamma';
	`)
	const pending = { sourceId: 'src-gamma', publishedCommit: 'commit-2' }
	const gammaPins = [{ sourceId: 'src-alpha', publishedCommit: 'commit-1' }]
	retainFixtureBundles({ ...pending, publishedCommit: 'commit-1' }, gammaPins)
	kvValues.set(
		buildPublishedCredentialNeedsKvKey(pending),
		JSON.stringify([
			{
				key: 'pending',
				provider: 'example',
				description: 'Example.',
				multiple: false,
			},
		]),
	)
	for (const [sourceId, publishedCommit, name] of [
		['src-beta', 'commit-1', 'beta'],
		['src-gamma', 'commit-1', 'gamma'],
		['src-gamma', 'commit-2', 'gamma'],
		['src-alpha', 'commit-1', 'alpha'],
	] as const) {
		kvValues.set(
			buildPublishedSourceManifestSnapshotKvKey({ sourceId, publishedCommit }),
			JSON.stringify({
				version: 1,
				sourceId,
				publishedCommit,
				manifestContent: JSON.stringify({
					name: `@bradhave/${name}`,
					exports: { '.': './index.ts' },
					kody: { description: 'Example package.' },
				}),
			}),
		)
	}
	const map = sqlite.prepare(`INSERT INTO credential_mappings (
		id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at
	) VALUES (?, ?, ?, ?, 'org', ?, ?, ?)`)
	for (const key of ['example', 'pending', 'removed'])
		map.run(key, src, pkgB, key, JSON.stringify([credentialId]), now, now)
	const input = {
		env: { ...testEnv(db), AUDIT_DB: createAuditTestDb() },
		ownerId: src,
		packageId: pkgB,
		sourceId: 'src-beta',
		publishedCommit: 'commit-1',
	}
	const auditWriter = optionalOrgAuditWriter(input.env, {
		userId: 'person-brad',
	})!
	const cleanup = adminStaleCredentialMappingsCleanupCapability.handler
	const ctx = {
		env: input.env,
		callerContext: createMcpCallerContext({
			source: { kind: 'session' },
			baseUrl: 'https://kody.test',
			user: {
				userId: personIdFromStored('person-brad'),
				username: 'fixture',
				email: 'fixture@example.test',
				displayName: 'Fixture',
				roles: ['admin'],
			},
		}),
	}
	const plan = await planPublishedCredentialMappingPrune(input)
	expect(plan.rows.map((row) => row.id)).toEqual(['removed'])
	const preview = await cleanup({ org_id: src }, ctx)
	sqlite.exec(
		"UPDATE entity_sources SET held_commit = NULL WHERE id = 'src-gamma'",
	)
	const changed = await cleanup({ org_id: src }, ctx)
	expect(changed.stale_mappings).toEqual(preview.stale_mappings)
	expect(changed.fingerprint).not.toBe(preview.fingerprint)
	await expect(
		cleanup(
			{
				org_id: src,
				apply: true,
				expectedFingerprint: preview.fingerprint,
			},
			ctx,
		),
	).rejects.toThrow('Stale credential mappings changed since preview.')
	sqlite.exec(`
		UPDATE entity_sources SET held_commit = 'commit-3' WHERE id = 'src-gamma';
		INSERT INTO published_bundle_artifacts (
			id, user_id, source_id, published_commit, artifact_kind, entry_point,
			kv_key, dependencies_json, created_at, updated_at
		)
		SELECT 'next-gamma', user_id, source_id, 'commit-3', artifact_kind, 'next.ts',
			'kv-next-gamma', dependencies_json, created_at, updated_at
		FROM published_bundle_artifacts WHERE id = 'pending-gamma';
	`)
	const next = { sourceId: 'src-gamma', publishedCommit: 'commit-3' }
	retainFixtureBundles(next, gammaPins)
	const manifest = kvValues.get(
		buildPublishedSourceManifestSnapshotKvKey(pending),
	)!
	kvValues.set(
		buildPublishedSourceManifestSnapshotKvKey(next),
		manifest.replace('commit-2', 'commit-3'),
	)
	kvValues.set(
		buildPublishedCredentialNeedsKvKey(next),
		JSON.stringify([
			{ key: 'removed', provider: 'example', description: '', multiple: false },
		]),
	)
	expect((await planPublishedCredentialMappingPrune(input)).rows).toEqual([])
	expect(
		await applyPublishedCredentialMappingPrune(
			{ ...input, audit: auditWriter },
			plan,
		),
	).toEqual([])
	sqlite.exec(
		"UPDATE entity_sources SET held_commit = 'commit-2' WHERE id = 'src-gamma'",
	)
	expect(
		await prunePublishedCredentialMappings({
			...input,
			apply: true,
			audit: auditWriter,
		}),
	).toEqual({ stale: 1, deleted: 1, unreadable: false })
	expect(
		sqlite
			.prepare('SELECT need_key FROM credential_mappings ORDER BY need_key')
			.all(),
	).toEqual([{ need_key: 'example' }, { need_key: 'pending' }])
	kvValues.delete(buildPublishedCredentialNeedsKvKey(pending))
	expect(
		await prunePublishedCredentialMappings({
			...input,
			apply: false,
			audit: null,
		}),
	).toEqual({ stale: 0, deleted: 0, unreadable: true })
})

test('an older stored closure does not hide a live webhook mapping from transfer or pruning', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const artifact = { sourceId: 'src-beta', publishedCommit: 'commit-1' }
	kvValues.set(
		buildPublishedSourceSnapshotKvKey(artifact),
		JSON.stringify({
			version: 1,
			...artifact,
			manifestPath: 'package.json',
			sourceRoot: '',
			files: {
				'package.json': JSON.stringify({
					name: '@bradhave/beta',
					exports: { '.': './index.ts', './hook': './hook.ts' },
					kody: {
						description: 'Example package.',
						webhooks: [
							{
								name: 'hook',
								export: './hook',
								verification: {
									type: 'hmac-sha256',
									header: 'x-signature',
									secretName: 'example',
									encoding: 'hex',
								},
							},
						],
					},
				}),
			},
		}),
	)
	sqlite
		.prepare(
			`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at)
		 VALUES ('map-hook', ?, ?, 'example', 'org', ?, ?, ?)`,
		)
		.run(src, pkgB, JSON.stringify([credentialId]), now, now)
	expect(
		(
			await transfer({
				db,
				from: src,
				to: dst,
				mode: 'dry-run',
				credentialIds: [credentialId],
			})
		).refusals.map((finding) => finding.code),
	).toContain('credential_used_in_source')
	expect(
		await prunePublishedCredentialMappings({
			env: testEnv(db),
			ownerId: src,
			packageId: pkgB,
			...artifact,
			apply: false,
			audit: null,
		}),
	).toEqual({ stale: 0, deleted: 0, unreadable: false })
	kvValues.delete(buildPublishedSourceSnapshotKvKey(artifact))
	expect(
		await prunePublishedCredentialMappings({
			env: testEnv(db),
			ownerId: src,
			packageId: pkgB,
			...artifact,
			apply: false,
			audit: null,
		}),
	).toEqual({ stale: 0, deleted: 0, unreadable: true })
})

test('cleanup names the missing revision and does not trust a newer bundle row', async () => {
	const { sqlite, db } = await seedCredential()
	const identity = { sourceId: 'src-beta', publishedCommit: 'commit-1' }
	const scan = () =>
		readCredentialNeedsForPrune({
			env: testEnv(db),
			ownerId: src,
			...identity,
		})
	sqlite
		.prepare(
			"UPDATE published_bundle_artifacts SET published_commit = 'commit-2' WHERE source_id = 'src-beta'",
		)
		.run()
	kvValues.set(
		buildPublishedSourceManifestSnapshotKvKey(identity),
		JSON.stringify({
			version: 1,
			...identity,
			manifestContent: JSON.stringify({
				name: '@bradhave/beta',
				exports: { '.': './index.ts' },
				kody: { description: 'Example package.' },
			}),
		}),
	)
	expect(await scan()).toEqual({
		unreadableReason:
			'No published_bundle_artifacts rows with dependencies_json for @bradhave/beta at commit commit-1 (source src-beta). Republish this package to regenerate its bundle dependency metadata.',
	})
	retainFixtureBundles(identity, [gammaDependency])
	const largeKey = buildPublishedBundleArtifactKvKey({
		...identity,
		kind: 'importable-module',
		entryPoint: 'index.ts',
		artifactName: '.',
	})
	kvValues.set(
		largeKey,
		JSON.stringify({
			...JSON.parse(kvValues.get(largeKey)!),
			modules: { 'index.js': 'x'.repeat(17 * 1024 * 1024) },
		}),
	)
	kvValues.set(
		buildPublishedSourceManifestSnapshotKvKey({
			sourceId: 'src-gamma',
			publishedCommit: 'commit-1',
		}),
		JSON.stringify({
			version: 1,
			sourceId: 'src-gamma',
			publishedCommit: 'commit-1',
			manifestContent: JSON.stringify({
				name: '@bradhave/gamma',
				exports: { '.': './index.ts' },
				kody: { description: 'Fixture' },
			}),
		}),
	)
	expect(await scan()).toMatchObject({
		checkedVersions: [
			['src-beta', 'commit-1'],
			['src-gamma', 'commit-1'],
		],
	})
	const largeBundle = kvValues.get(largeKey)!
	kvValues.set(largeKey, largeBundle.slice(0, -1))
	expect(await scan()).toEqual({
		unreadableReason: expect.stringContaining(
			'Retained bundle dependencies could not be read for @bradhave/beta',
		),
	})
	kvValues.set(largeKey, largeBundle)
	sqlite.exec(`
		UPDATE entity_sources SET published_commit = 'commit-2' WHERE id = 'src-beta';
		UPDATE published_bundle_artifacts
		SET published_commit = 'commit-1', artifact_name = '.', dependencies_json = '[]'
		WHERE source_id = 'src-beta';
	`)
	expect(await scan()).toMatchObject({
		checkedVersions: [
			['src-beta', 'commit-1'],
			['src-gamma', 'commit-1'],
		],
	})
})

test('stale mapping cleanup refuses an incomplete page and paginates after repair', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const putManifest = (kodyId: string, imports?: string) => {
		const identity = { sourceId: `src-${kodyId}`, publishedCommit: 'commit-1' }
		const manifestContent = JSON.stringify({
			name: `@bradhave/${kodyId}`,
			exports: { '.': './index.ts' },
			kody: { description: 'Example package.' },
		})
		if (imports) {
			kvValues.delete(buildPublishedCredentialNeedsKvKey(identity))
			kvValues.set(
				buildPublishedSourceSnapshotKvKey(identity),
				JSON.stringify({
					version: 1,
					...identity,
					manifestPath: 'package.json',
					sourceRoot: '',
					files: { 'package.json': manifestContent, 'index.ts': imports },
				}),
			)
		} else {
			kvValues.set(
				buildPublishedSourceManifestSnapshotKvKey(identity),
				JSON.stringify({
					version: 1,
					...identity,
					manifestContent,
				}),
			)
		}
	}
	putManifest('beta', "export { default } from 'kody:@bradhave/gamma'")
	kvValues.delete(
		buildPublishedCredentialNeedsKvKey({
			sourceId: 'src-gamma',
			publishedCommit: 'commit-1',
		}),
	)
	const map =
		sqlite.prepare(`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at)
		VALUES (?, ?, ?, ?, 'org', ?, ?, ?)`)
	map.run(
		'map-beta',
		src,
		pkgB,
		'example',
		JSON.stringify([credentialId]),
		now,
		now,
	)
	const addCleanupCandidate = (index: number) => {
		const kodyId = `cleanup-${index}`
		const id = addPackage(sqlite, kodyId, 'export default () => 1')
		sqlite
			.prepare('UPDATE entity_sources SET entity_id = ? WHERE id = ?')
			.run(id, `src-${kodyId}`)
		putManifest(kodyId)
		map.run(
			`map-${kodyId}`,
			src,
			id,
			'removed',
			JSON.stringify([credentialId]),
			now,
			now,
		)
	}
	for (let index = 0; index < 19; index += 1) addCleanupCandidate(index)
	const ctx = {
		env: { ...testEnv(db), AUDIT_DB: createAuditTestDb() },
		callerContext: createMcpCallerContext({
			source: { kind: 'session' },
			baseUrl: 'https://kody.test',
			user: {
				userId: personIdFromStored('person-brad'),
				username: 'fixture',
				email: 'fixture@example.test',
				displayName: 'Fixture',
				roles: ['admin'],
			},
		}),
	}
	const cleanup = adminStaleCredentialMappingsCleanupCapability.handler
	await expect(cleanup({ org_id: src }, ctx)).rejects.toThrow(
		'Credential cleanup refused: the scan is incomplete for @bradhave/beta. Stored credential needs are missing for src-beta@commit-1. No mappings were returned or deleted.',
	)
	await expect(cleanup({ org_id: src, apply: true }, ctx)).rejects.toThrow(
		'Credential cleanup refused: the scan is incomplete',
	)
	expect(
		sqlite.prepare('SELECT COUNT(*) AS count FROM credential_mappings').get(),
	).toEqual({ count: 20 })
	declareExampleNeed(sqlite, 'beta')
	addCleanupCandidate(19)
	const preview = await cleanup({ org_id: src, apply: false }, ctx)
	expect(preview).toMatchObject({ applied: false, deleted_count: 0 })
	expect(preview.fingerprint).toMatch(/^[a-f0-9]{64}$/)
	expect(await cleanup({ org_id: src }, ctx)).toEqual(preview)
	expect(preview.stale_mappings).toHaveLength(preview.stale_count)
	expect(preview.stale_mappings[0]).toEqual({
		package: expect.stringMatching(/\/cleanup-\d+$/),
		need: 'removed',
		credentials: [{ id: credentialId, name: 'API_KEY' }],
		mapping_id: expect.stringMatching(/^map-cleanup-\d+$/),
		target: 'org',
		reason: expect.stringMatching(
			/^No checked package version declares or resolves this need\. Checked stored credential needs and manifests for: src-cleanup-\d+@commit-1\.$/,
		),
	})
	const changedId = preview.stale_mappings[0]!.mapping_id
	sqlite
		.prepare(
			'UPDATE credential_mappings SET credential_ids_json = ? WHERE id = ?',
		)
		.run(JSON.stringify([credentialId, 'missing-fixture-key']), changedId)
	await expect(
		cleanup(
			{ org_id: src, apply: true, expectedFingerprint: preview.fingerprint },
			ctx,
		),
	).rejects.toThrow(
		'Stale credential mappings changed since preview. Run a new preview before applying. No mappings were deleted.',
	)
	expect(
		sqlite.prepare('SELECT COUNT(*) AS count FROM credential_mappings').get(),
	).toEqual({ count: 21 })
	const fresh = await cleanup({ org_id: src }, ctx)
	expect(fresh.fingerprint).not.toBe(preview.fingerprint)
	expect(
		fresh.stale_mappings.find((row) => row.mapping_id === changedId)
			?.credentials,
	).toEqual([
		{ id: credentialId, name: 'API_KEY' },
		{ id: 'missing-fixture-key', name: null },
	])
	const apply = (cursor?: string, expectedFingerprint?: string) =>
		adminStaleCredentialMappingsCleanupCapability.handler(
			{ org_id: src, apply: true, cursor, expectedFingerprint },
			ctx,
		)
	const first = await apply(undefined, fresh.fingerprint)
	expect(first.fingerprint).toBe(fresh.fingerprint)
	expect(first.stale_mappings).toEqual(fresh.stale_mappings)
	expect(first.next_cursor).not.toBeNull()
	const second = await apply(first.next_cursor!)
	expect(second.next_cursor).toBeNull()
	expect(first.packages_unreadable + second.packages_unreadable).toBe(0)
	expect([...first.unreadable_packages, ...second.unreadable_packages]).toEqual(
		[],
	)
	expect(first.deleted_count + second.deleted_count).toBe(20)
	expect(first.stale_mappings.length + second.stale_mappings.length).toBe(20)
	expect(sqlite.prepare('SELECT id FROM credential_mappings').all()).toEqual([
		{ id: 'map-beta' },
	])
})
