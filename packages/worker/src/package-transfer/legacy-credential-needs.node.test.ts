import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import {
	pruneCredentialMappingsAfterPublish,
	prunePublishedCredentialMappings,
} from '#worker/repo/prune-published-credential-mappings.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { optionalOrgAuditWriter } from '#worker/orgs/org-audit.ts'
import { adminStaleCredentialMappingsCleanupCapability } from '#mcp/capabilities/admin/admin-stale-credential-mappings-cleanup.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	buildPublishedCredentialNeedsKvKey,
	buildPublishedSourceManifestSnapshotKvKey,
	buildPublishedSourceSnapshotKvKey,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { scanCredentialSourceUsage } from '#worker/package-transfer/credentials.ts'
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
	expect(
		await prunePublishedCredentialMappings({
			...input,
			apply: true,
			audit: optionalOrgAuditWriter(input.env, { userId: 'person-brad' }),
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

test('stale mapping cleanup preserves an unreadable importer and returns the next page', async () => {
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
		VALUES (?, ?, ?, 'removed', 'org', ?, ?, ?)`)
	map.run('map-beta', src, pkgB, JSON.stringify([credentialId]), now, now)
	for (let index = 0; index < 20; index += 1) {
		const kodyId = `cleanup-${index}`
		const id = addPackage(sqlite, kodyId, 'export default () => 1')
		sqlite
			.prepare('UPDATE entity_sources SET entity_id = ? WHERE id = ?')
			.run(id, `src-${kodyId}`)
		putManifest(kodyId)
		map.run(`map-${kodyId}`, src, id, JSON.stringify([credentialId]), now, now)
	}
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
	const apply = (cursor?: string) =>
		adminStaleCredentialMappingsCleanupCapability.handler(
			{ org_id: src, apply: true, cursor },
			ctx,
		)
	const first = await apply()
	expect(first.next_cursor).not.toBeNull()
	const second = await apply(first.next_cursor!)
	expect(second.next_cursor).toBeNull()
	expect(first.packages_unreadable + second.packages_unreadable).toBe(1)
	expect(first.deleted_count + second.deleted_count).toBe(20)
	expect(sqlite.prepare('SELECT id FROM credential_mappings').all()).toEqual([
		{ id: 'map-beta' },
	])
})
