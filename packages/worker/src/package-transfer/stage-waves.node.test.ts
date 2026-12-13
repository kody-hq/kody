import { expect, test, vi } from 'vitest'
import {
	buildPublishedSourceSnapshotKvKey,
	readPublishedSourceSnapshot,
	writePublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	PublishedPayloadLimitError,
	readPublishedPayloadJson,
} from '#worker/package-runtime/published-payload-kv.ts'
import { getStagedJson } from '#worker/repo/chunked-kv-staging.ts'
import {
	bytesToSnapshotString,
	snapshotStringToBytes,
} from '#universal/package-file-media.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import type { IsolatedArtifactRebuildRunner } from '#worker/repo/isolated-artifact-rebuild.ts'
import type { stagePackageTransferCommit } from '#worker/repo/published-source-sync.ts'
import { addPackage } from '#worker/test-support/credential-transfer.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { dst, seed, src } from '#worker/test-support/org-transfer.ts'
import { backgroundTransferStagingTtlSeconds } from './planning-windows.ts'
import {
	stageRenamedTransferRelease,
	TransferCheckpointRefused,
	type TransferStage,
} from './stage-release.ts'

const stage = vi.hoisted(() =>
	vi.fn<IsolatedArtifactRebuildRunner['stage']>(async () => 'test-tree'),
)
vi.mock(
	'#worker/repo/isolated-artifact-rebuild.ts',
	async (importOriginal) => ({
		...(await importOriginal<object>()),
		createIsolatedArtifactRebuildRunner: () => ({
			stage,
			buildCheck: (async ({ targets }) => ({
				ok: true,
				message: 'Built',
				results: targets.map((target) => ({
					ok: true,
					target,
					message: 'Built',
					stagedBundle: {
						key: target.entryPoint,
						sha256: target.entryPoint,
						dependencyPins: [],
					},
				})),
			})) satisfies IsolatedArtifactRebuildRunner['buildCheck'],
		}),
	}),
)
vi.mock('#worker/repo/published-source-sync.ts', () => ({
	stagePackageTransferCommit: (async (request) => {
		const staged = {
			ref: `refs/staged/${request.contentHash}`,
			commit: 'staged',
			branch: 'main',
		}
		await request.beforePush?.(staged)
		return staged
	}) satisfies typeof stagePackageTransferCommit,
}))

async function setup() {
	const { sqlite, db } = await seed()
	const { kv } = createMemoryKvNamespace()
	const env = { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as Env
	const packageId = addPackage(sqlite, 'fixture', 'export default 1')
	const sourceId = 'src-fixture'
	sqlite
		.prepare(
			"UPDATE entity_sources SET entity_id = ?, manifest_path = 'package.json' WHERE id = ?",
		)
		.run(packageId, sourceId)
	const exports = Object.fromEntries(
		Array.from({ length: 32 }, (_, i) => [`./entry-${i}`, `./entry-${i}.ts`]),
	)
	await writePublishedSourceSnapshot({
		env,
		source: (await getEntitySourceById(db, sourceId))!,
		files: {
			'package.json': JSON.stringify({
				name: '@bradhave/fixture',
				exports,
				kody: { description: 'Fixture' },
			}),
			...Object.fromEntries(
				Object.values(exports).map((file) => [
					file.slice(2),
					'export default 1',
				]),
			),
		},
	})
	return {
		sqlite,
		kv,
		input: {
			env,
			baseUrl: 'https://example.test',
			packageId,
			sourceId,
			from: { id: src, slug: 'bradhave' },
			to: { id: dst, slug: 'target' },
			targetName: '@target/fixture',
			renames: new Map(),
			stagingTtlSeconds: backgroundTransferStagingTtlSeconds,
		},
	}
}

test('starts at most three checkpoint waves and launches no new waves after a failure', async () => {
	const { input } = await setup()
	const started: Array<number> = []
	let active = 0
	let peak = 0
	const failWave = Promise.withResolvers<void>()
	const releaseWaves = Promise.withResolvers<void>()
	const run = stageRenamedTransferRelease({
		...input,
		checkpoint: async (name, work) => {
			const match = /-build-wave-(\d+)$/u.exec(name)
			if (!match) return await work()
			const index = Number(match[1])
			started.push(index)
			peak = Math.max(peak, ++active)
			try {
				if (index === 0) {
					await failWave.promise
					throw new Error('Wave checkpoint failed')
				}
				await releaseWaves.promise
				return await work()
			} finally {
				active--
			}
		},
	})
	const refused = run.catch((error: unknown) => error)
	await vi.waitFor(() => expect(started).toHaveLength(3))
	failWave.resolve()
	await vi.waitFor(() => expect(active).toBe(2))
	releaseWaves.resolve()
	expect(await refused).toMatchObject({
		message: expect.stringContaining('a staging checkpoint did not finish'),
	})
	expect(started).toEqual([0, 1, 2])
	expect(peak).toBe(3)
})

test('preserves a later checkpoint refusal over an earlier ordinary build failure', async () => {
	const { input } = await setup()
	const checkpointFailed = Promise.withResolvers<void>()
	const run = stageRenamedTransferRelease({
		...input,
		checkpoint: async (name, work) => {
			if (name.endsWith('-build-wave-1')) {
				checkpointFailed.resolve()
				throw new Error('Wave checkpoint failed')
			}
			if (name.endsWith('-build-wave-0')) {
				await checkpointFailed.promise
				const result = await work()
				return { ...result, completed: [] }
			}
			return await work()
		},
	})
	await expect(run).rejects.toThrow(TransferCheckpointRefused)
	await expect(run).rejects.toThrow('No fingerprint was issued.')
})

test('folds staged bundles in wave index order even when later waves finish first', async () => {
	const { input } = await setup()
	const firstWaveReady = Promise.withResolvers<void>()
	const completed = new Map<number, TransferStage['bundles']>()
	let peak = 0
	let active = 0
	const result = await stageRenamedTransferRelease({
		...input,
		checkpoint: async (name, work) => {
			const match = /-build-wave-(\d+)$/u.exec(name)
			if (!match) return await work()
			const index = Number(match[1])
			peak = Math.max(peak, ++active)
			if (index === 0) await firstWaveReady.promise
			const result = await work()
			active--
			completed.set(
				index,
				(result as { completed: TransferStage['bundles'] }).completed,
			)
			if (index === 1) firstWaveReady.resolve()
			return result
		},
	})
	expect(peak).toBe(3)
	expect([...completed.keys()].indexOf(1)).toBeLessThan(
		[...completed.keys()].indexOf(0),
	)
	const bundles = [...completed]
		.sort(([left], [right]) => left - right)
		.flatMap(([, bundles]) => bundles)
	expect(result).toMatchObject({ stage: { bundles } })
})

test('stages the tree, files, and release record for the background TTL', async () => {
	const { input, sqlite, kv } = await setup()
	const put = vi.spyOn(kv, 'put')
	const before = Date.now()
	const result = await stageRenamedTransferRelease({
		...input,
		checkpoint: async (_name, work) => await work(),
	})
	if (!('stage' in result)) throw new Error(JSON.stringify(result))
	const { ref, filesKey, expiresAt } = result.stage
	const ttl = backgroundTransferStagingTtlSeconds
	expect(expiresAt).toBeGreaterThanOrEqual(before + ttl * 1000)
	expect(expiresAt).toBeLessThanOrEqual(Date.now() + ttl * 1000)
	expect(stage).toHaveBeenLastCalledWith(
		expect.objectContaining({ stagingTtlSeconds: ttl }),
	)
	expect(put).toHaveBeenCalledWith(filesKey, expect.any(String), {
		expirationTtl: ttl,
	})
	expect(
		sqlite
			.prepare(
				'SELECT expires_at FROM package_transfer_staged_releases WHERE ref = ?',
			)
			.get(ref),
	).toEqual({ expires_at: expiresAt })
})

test.each(['new publish', 'pre-existing snapshot'])(
	'stages exact binary bytes over the old read budget from a %s',
	async (origin) => {
		const { input, kv } = await setup()
		const { env, sourceId } = input
		const source = (await getEntitySourceById(env.APP_DB, sourceId))!
		const identity = { env, sourceId, publishedCommit: source.published_commit }
		const snapshot = (await readPublishedSourceSnapshot(identity))!
		const path = 'static/asset.bin'
		const bytes = new Uint8Array(5 * 1024 * 1024)
		for (let index = 0; index < bytes.length; index++)
			bytes[index] = index % 256
		snapshot.files[path] = bytesToSnapshotString(bytes, path)
		const oldBudget = 8 * 1024 * 1024
		const legacy = JSON.stringify(snapshot)
		expect(new TextEncoder().encode(legacy).byteLength).toBeGreaterThan(
			oldBudget,
		)
		const key = buildPublishedSourceSnapshotKvKey({
			sourceId,
			publishedCommit: source.published_commit!,
		})
		if (origin === 'new publish') {
			expect(
				await writePublishedSourceSnapshot({
					env,
					source,
					files: snapshot.files,
				}),
			).toBe(key)
		} else {
			await kv.put(key, legacy)
		}
		const stored = await readPublishedPayloadJson<typeof snapshot>(kv, key)
		expect(stored?.version).toBe(1)
		expect(stored).not.toHaveProperty('base64Files')
		expect(stored?.files[path] === snapshot.files[path]).toBe(true)
		await expect(
			readPublishedSourceSnapshot({ ...identity, maxBytes: oldBudget }),
		).rejects.toBeInstanceOf(PublishedPayloadLimitError)
		const result = await stageRenamedTransferRelease({
			...input,
			checkpoint: async (_name, work) => await work(),
		})
		if (!('stage' in result)) throw new Error(JSON.stringify(result))
		const staged = await getStagedJson<Record<string, string>>({
			kv,
			key: result.stage.filesKey,
		})
		expect(await sha256Hex(snapshotStringToBytes(staged![path]!, path))).toBe(
			await sha256Hex(bytes),
		)
	},
)
