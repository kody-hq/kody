import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { applyD1Migrations, env, type D1Migration } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { PackageAppRuntimeBridge } from '#worker/package-runtime/package-app.ts'
import {
	storageRunnerRpc,
	storageRunnerTransferStub,
} from '#worker/storage-runner.ts'
import { buildPackageStorageId } from '#worker/storage-ids.ts'
import { purgePackagePreviews } from './purge.ts'
import {
	listActivePreviewStorage,
	registerActivePreviewStorage,
	reservePackagePreview,
	revokePackagePreview,
	sealPackagePreview,
} from './repo.ts'
import { previewRuntimeStorageId } from './runtime-identity.ts'

test('preview StorageRunner buckets start empty and cannot be used after revocation or purge', async () => {
	const db = env.APP_DB
	const { TEST_MIGRATIONS } = env as typeof env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(db, TEST_MIGRATIONS)
	const orgId = ownerIdFromStored(crypto.randomUUID())
	const sourcePackageId = crypto.randomUUID()
	const sourceId = crypto.randomUUID()
	const id = crypto.randomUUID()
	const now = new Date()
	await db
		.prepare(
			'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, ?, ?)',
		)
		.bind(orgId, orgId, now.toISOString(), now.toISOString())
		.run()
	await db
		.prepare(
			'INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id) VALUES (?, ?, ?, ?, ?, ?)',
		)
		.bind(sourcePackageId, orgId, '@test/app', 'app', '', sourceId)
		.run()
	const build = {
		db,
		id,
		orgId,
		creatorUserId: 'person',
		sourceCommit: 'commit',
	}
	await reservePackagePreview({ ...build, sourcePackageId, sourceId })
	const artifactDigest = 'sealed-build'
	expect(await sealPackagePreview({ ...build, artifactDigest })).not.toBeNull()

	const packageStorageId = buildPackageStorageId(sourcePackageId)
	const storageId = previewRuntimeStorageId(id, packageStorageId)
	expect(
		await registerActivePreviewStorage({
			db,
			id,
			orgId,
			artifactDigest,
			storageId,
		}),
	).not.toBeNull()
	const live = storageRunnerRpc({
		env,
		userId: orgId,
		storageId: packageStorageId,
	})
	const preview = storageRunnerRpc({ env, userId: orgId, storageId })
	const cleanup = storageRunnerTransferStub({ env, userId: orgId, storageId })
	await live.setValue({ key: 'example', value: 'live' })
	expect((await preview.getValue({ key: 'example' })).value).toBeNull()
	await preview.setValue({ key: 'example', value: 'preview' })
	await expect(cleanup.purgePreviewStorage()).resolves.toEqual({
		purged: false,
	})
	expect((await preview.getValue({ key: 'example' })).value).toBe('preview')
	const inventory = () =>
		listActivePreviewStorage({ db, id, orgId, artifactDigest })
	expect(await inventory()).toEqual([storageId])
	expect((await live.getValue({ key: 'example' })).value).toBe('live')

	const dependencyId = crypto.randomUUID()
	const liveDependency = storageRunnerRpc({
		env,
		userId: orgId,
		storageId: buildPackageStorageId(dependencyId),
	})
	await liveDependency.setValue({ key: 'example', value: 'live dependency' })
	const token = crypto.randomUUID()
	const bridge = new PackageAppRuntimeBridge(
		{
			props: {
				userId: orgId,
				packageId: sourcePackageId,
				sourceId,
				publishedCommit: build.sourceCommit,
				packageStorageGrantIds: [sourcePackageId, dependencyId],
				packageBindingToken: token,
				preview: { id, artifactDigest },
			},
		} as ExecutionContext,
		env,
	)
	const dependencyCall = (
		name: string,
		args: Record<string, unknown>,
		measureStorage?: boolean,
	) =>
		bridge.settle(
			'packageBoundCall',
			[{ token, packageId: dependencyId, op: 'packageStorage', name, args }],
			measureStorage,
		)
	const readDependency = () =>
		dependencyCall('packageStorageGet', { key: 'example' })
	expect(await readDependency()).toMatchObject({
		ok: true,
		value: { value: null },
	})
	expect(
		await dependencyCall('packageStorageSet', {
			key: 'example',
			value: 'preview dependency',
		}),
	).toMatchObject({ ok: true })
	expect(await readDependency()).toMatchObject({
		ok: true,
		value: { value: 'preview dependency' },
	})
	expect(
		await dependencyCall('packageStorageGet', { key: 'example' }, true),
	).toEqual({
		ok: true,
		value: { key: 'example', value: 'preview dependency' },
		storageTiming: {
			bridgeToDoMs: expect.any(Number),
			doReadMs: expect.any(Number),
		},
	})
	expect((await liveDependency.getValue({ key: 'example' })).value).toBe(
		'live dependency',
	)
	expect(await inventory()).toHaveLength(2)
	expect((await preview.getValue({ key: 'example' })).value).toBe('preview')

	await db
		.prepare('UPDATE orgs SET suspended_at = ? WHERE id = ?')
		.bind(now.toISOString(), orgId)
		.run()
	await expect(cleanup.purgePreviewStorage()).resolves.toEqual({
		purged: false,
	})
	await db
		.prepare('UPDATE orgs SET suspended_at = NULL WHERE id = ?')
		.bind(orgId)
		.run()
	expect((await preview.getValue({ key: 'example' })).value).toBe('preview')

	const generation = crypto.randomUUID()
	await db
		.prepare('UPDATE package_previews SET storage_generation = ? WHERE id = ?')
		.bind(generation, id)
		.run()
	await expect(preview.getValue({ key: 'example' })).rejects.toThrow(
		'Preview runtime is unavailable.',
	)
	const newId = previewRuntimeStorageId(id, packageStorageId, generation)
	expect(
		await registerActivePreviewStorage({
			db,
			id,
			orgId,
			artifactDigest,
			storageId: newId,
		}),
	).not.toBeNull()
	const reset = storageRunnerRpc({ env, userId: orgId, storageId: newId })
	expect(await inventory()).toEqual([newId])
	expect((await reset.getValue({ key: 'example' })).value).toBeNull()
	expect((await live.getValue({ key: 'example' })).value).toBe('live')
	expect(await purgePackagePreviews(env, new Date())).toEqual({
		clearedBuckets: 2,
		failures: 0,
	})
	expect((await cleanup.exportStorage({ pageSize: 10 })).entries).toEqual([])
	expect((await reset.getValue({ key: 'example' })).value).toBeNull()

	await revokePackagePreview({ db, id, orgId })
	expect(await readDependency()).toMatchObject({
		ok: false,
		error: { message: 'Preview runtime is unavailable.' },
	})
	await expect(
		preview.setValue({ key: 'example', value: 'late' }),
	).rejects.toThrow('Preview runtime is unavailable.')
	expect(
		await purgePackagePreviews(env, new Date(Date.now() + 6 * 60_000)),
	).toEqual({ clearedBuckets: 1, failures: 0 })
	expect((await cleanup.exportStorage({ pageSize: 10 })).entries).toEqual([])
	await expect(preview.getValue({ key: 'example' })).rejects.toThrow(
		'Preview runtime is unavailable.',
	)
	await expect(
		preview.getValue({ key: 'example', measureTiming: true }),
	).rejects.toThrow('Preview runtime is unavailable.')
})
