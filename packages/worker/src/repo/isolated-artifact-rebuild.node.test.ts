import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { getStagedJson, putStagedJson } from './chunked-kv-staging.ts'
import type { PublishedPackageArtifactBuildTarget } from '#worker/package-runtime/package-artifact-targets.ts'
import {
	createIsolatedArtifactRebuildRunner,
	type IsolatedArtifactReuseScanOutcome,
	isolatedArtifactRebuildStagingKeyBelongsToUser,
	isolatedArtifactRebuildStagingKeyForUser,
	isolatedArtifactRebuildStagingKeyPrefix,
} from './isolated-artifact-rebuild.ts'
import { runPackageCheckArtifactBuild } from './package-check-artifact-build.ts'

test('staging keys are user-namespaced and ownership-checked', () => {
	const key = isolatedArtifactRebuildStagingKeyForUser('user-1')
	expect(key.startsWith('repo-artifact-rebuild-staging:v1:user-1:')).toBe(true)
	expect(
		isolatedArtifactRebuildStagingKeyBelongsToUser({
			stagingKey: key,
			userId: ownerIdFromStored('user-2'),
		}),
	).toBe(false)
	expect(
		isolatedArtifactRebuildStagingKeyBelongsToUser({
			stagingKey: 'repo-checks-staging:v1:user-1:abc',
			userId: ownerIdFromStored('user-1'),
		}),
	).toBe(false)
})

test('createIsolatedArtifactRebuildRunner returns null without bindings', () => {
	expect(createIsolatedArtifactRebuildRunner(undefined)).toBeNull()
	expect(createIsolatedArtifactRebuildRunner({} as Env)).toBeNull()
	expect(
		createIsolatedArtifactRebuildRunner({
			REPO_SESSION: {},
		} as unknown as Env),
	).toBeNull()
	expect(
		createIsolatedArtifactRebuildRunner({
			BUNDLE_ARTIFACTS_KV: {},
		} as unknown as Env),
	).toBeNull()
})

test('stage and touch both honor a custom staging TTL', async () => {
	const { kv } = createMemoryKvNamespace()
	const put = vi.spyOn(kv, 'put')
	const runner = createIsolatedArtifactRebuildRunner({
		BUNDLE_ARTIFACTS_KV: kv,
		REPO_SESSION: {},
	} as unknown as Env)!
	const ttl = 3600
	const key = await runner.stage({
		userId: ownerIdFromStored('user-1'),
		sourceFiles: { 'package.json': '{}' },
		stagingTtlSeconds: ttl,
	})
	expect(put).toHaveBeenCalledWith(key, expect.any(String), {
		expirationTtl: ttl,
	})
	put.mockClear()
	await runner.touch(key, ttl)
	expect(put).toHaveBeenCalledWith(key, expect.any(String), {
		expirationTtl: ttl,
	})
})

test('runner touches staging TTL, fans out one target chunk per throwaway DO, and maps reset errors', async () => {
	const { kv: memory } = createMemoryKvNamespace()
	const put = vi.fn(memory.put.bind(memory))
	const get = vi.fn(memory.get.bind(memory))
	const del = vi.fn(memory.delete.bind(memory))
	const runIsolatedArtifactRebuild = vi.fn(async () => ({
		ok: true,
		message: 'rebuilt',
	}))
	const idFromName = vi.fn((name: string) => ({ name }))
	const getStub = vi.fn(() => ({ runIsolatedArtifactRebuild }))
	const runner = createIsolatedArtifactRebuildRunner({
		REPO_SESSION: { idFromName, get: getStub },
		BUNDLE_ARTIFACTS_KV: { put, get, delete: del },
	} as unknown as Env)
	expect(runner).not.toBeNull()
	if (!runner) throw new Error('expected runner')

	const stagingKey = `${isolatedArtifactRebuildStagingKeyPrefix}user-1:stage-1`
	const staged = { sourceFiles: { 'package.json': '{}' } }
	await putStagedJson({
		kv: memory,
		key: stagingKey,
		value: staged,
		expirationTtl: 60,
	})
	put.mockClear()
	await runner.touch(stagingKey)
	expect(put).toHaveBeenCalledWith(stagingKey, expect.any(String), {
		expirationTtl: 15 * 60,
	})
	expect(put).toHaveBeenCalledWith(`${stagingKey}:chunk:0`, expect.anything(), {
		expirationTtl: 15 * 60,
	})
	await expect(getStagedJson({ kv: memory, key: stagingKey })).resolves.toEqual(
		staged,
	)

	const target = {
		kind: 'module' as const,
		artifactName: '.',
		entryPoint: 'src/index.ts',
		bundleKind: 'module' as const,
	}
	const runInput = {
		stagingKey,
		sourceId: 'source-1',
		userId: ownerIdFromStored('user-1'),
		publishedCommit: 'commit-1',
		targets: [target],
	}
	const outcome = await runner.run({
		...runInput,
		baseUrl: 'https://kody.test',
	})
	expect(outcome.ok).toBe(true)
	expect(idFromName).toHaveBeenCalledWith(
		expect.stringMatching(/^isolated-artifact-rebuild-user-1-/),
	)
	expect(runIsolatedArtifactRebuild).toHaveBeenCalledWith({
		...runInput,
		baseUrl: 'https://kody.test',
	})

	runIsolatedArtifactRebuild.mockRejectedValueOnce(
		new Error(
			"Durable Object's isolate exceeded its memory limit and was reset.",
		),
	)
	const resetOutcome = await runner.run(runInput)
	expect(resetOutcome.ok).toBe(false)
	expect(resetOutcome.message).toContain(
		"The build exceeded the isolated rebuild runner's memory limit even on its own (Cloudflare resets the isolate without reporting peak memory usage or the numeric limit).",
	)
	expect(resetOutcome.message).toContain(
		'search({ entity: "guide:heavy_work_offload" })',
	)
	expect(resetOutcome.results).toEqual([
		expect.objectContaining({ ok: false, target }),
	])
	expect(resetOutcome).not.toHaveProperty('retrySmallerBatch')

	runIsolatedArtifactRebuild.mockRejectedValueOnce(
		new Error('Durable Object exceeded its CPU time limit and was reset.'),
	)
	const cpuResetOutcome = await runner.run(runInput)
	expect(cpuResetOutcome.ok).toBe(false)
	expect(cpuResetOutcome.message).toContain(
		"The build exceeded the isolated rebuild runner's CPU time limit even on its own (Cloudflare resets the isolate without reporting CPU time used or the numeric limit).",
	)
	expect(cpuResetOutcome).not.toHaveProperty('retrySmallerBatch')

	// Several builds shared the isolate, so none is "too large on its own".
	runIsolatedArtifactRebuild.mockRejectedValueOnce(
		new Error('Durable Object exceeded its CPU time limit and was reset.'),
	)
	await expect(
		runner.run({
			...runInput,
			targets: [
				target,
				{ ...target, kind: 'app' as const, bundleKind: 'app' as const },
			],
		}),
	).resolves.toMatchObject({ ok: false, retrySmallerBatch: true })

	// Deploy resets must not be remapped to "package too large" — callers retry.
	runIsolatedArtifactRebuild.mockRejectedValueOnce(
		new Error('Durable Object reset because its code was updated.'),
	)
	await expect(runner.run(runInput)).rejects.toThrow(
		'Durable Object reset because its code was updated.',
	)

	await runner.discard(stagingKey)
	expect(del).toHaveBeenCalledWith(stagingKey)
	expect(del).toHaveBeenCalledWith(`${stagingKey}:chunk:0`)
})

test('a singleton build check RPC memory limit is an actionable bundle failure', async () => {
	const { build, runIsolatedArtifactBuildCheck, target } = buildCheckHarness()
	runIsolatedArtifactBuildCheck.mockRejectedValueOnce(
		new Error('Worker has exceeded memory limit.'),
	)

	const result = await build([target])
	expect(result).toMatchObject({ kind: 'bundle', ok: false })
	expect(result.message).toContain('src/index.ts (module)')
	expect(result.message).toContain('even on its own')
	expect(result.message).toContain('Split very large entrypoints')
	expect(result.message).toContain('kody dev check --build local')
	expect(runIsolatedArtifactBuildCheck).toHaveBeenCalledTimes(1)
})

test('a build check RPC memory limit in a cause splits the distinct builds', async () => {
	const { build, runIsolatedArtifactBuildCheck, target } = buildCheckHarness()
	const other = {
		...target,
		entryPoint: 'src/other.ts',
		artifactName: './other',
	}
	runIsolatedArtifactBuildCheck.mockRejectedValueOnce(
		new Error('RPC failed', {
			cause: new Error('Worker has exceeded memory limit.'),
		}),
	)

	await expect(build([target, other])).resolves.toMatchObject({
		kind: 'bundle',
		ok: true,
	})
	expect(
		runIsolatedArtifactBuildCheck.mock.calls.map(
			([request]) => request.targets,
		),
	).toEqual([[target, other], [target], [other]])

	const deployReset = new Error(
		'Durable Object reset because its code was updated.',
	)
	runIsolatedArtifactBuildCheck.mockRejectedValueOnce(deployReset)
	await expect(build([target])).rejects.toBe(deployReset)
})

test('a slow comparison split refreshes staged files before retry and before the build', async () => {
	let now = Date.now()
	const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
	try {
		const {
			build,
			target,
			runner,
			runIsolatedArtifactReuseScan,
			runIsolatedArtifactBuildCheck,
		} = buildCheckHarness()
		const touch = vi.spyOn(runner, 'touch').mockResolvedValue(undefined)
		const other = {
			...target,
			entryPoint: 'src/other.ts',
			artifactName: './other',
		}
		const source = {
			id: 'src',
			manifest_path: 'package.json',
			source_root: '/',
		}
		runIsolatedArtifactReuseScan.mockImplementation(async () => {
			now += 1100
			if (runIsolatedArtifactReuseScan.mock.calls.length === 1)
				throw new Error('Worker has exceeded memory limit.')
			return { ok: true, reusableIndexes: [] }
		})
		await expect(build([target, other], source)).resolves.toMatchObject({
			ok: true,
		})
		expect(runIsolatedArtifactReuseScan).toHaveBeenCalledTimes(3)
		expect(touch).toHaveBeenCalledTimes(3)
		expect(touch).toHaveBeenCalledWith('staging-key', 120)
		const order = runIsolatedArtifactReuseScan.mock.invocationCallOrder
		expect(touch.mock.invocationCallOrder[0]).toBeLessThan(order[1]!)
		expect(touch.mock.invocationCallOrder[1]).toBeLessThan(order[2]!)
		expect(touch.mock.invocationCallOrder[2]).toBeLessThan(
			runIsolatedArtifactBuildCheck.mock.invocationCallOrder[0]!,
		)
	} finally {
		clock.mockRestore()
	}
})
function buildCheckHarness() {
	const runIsolatedArtifactReuseScan = vi.fn(
		async (): Promise<IsolatedArtifactReuseScanOutcome> => ({
			ok: true,
			reusableIndexes: [],
		}),
	)

	const runIsolatedArtifactBuildCheck = vi.fn(
		async ({
			targets,
		}: {
			targets: Array<PublishedPackageArtifactBuildTarget>
		}) => ({
			ok: true,
			message: 'Built.',
			results: targets.map((target) => ({
				target,
				ok: true,
				message: 'Built.',
			})),
		}),
	)
	const { kv } = createMemoryKvNamespace()
	const runner = createIsolatedArtifactRebuildRunner({
		REPO_SESSION: {
			idFromName: (name: string) => ({ name }),
			get: () => ({
				runIsolatedArtifactBuildCheck,
				runIsolatedArtifactReuseScan,
			}),
		},
		BUNDLE_ARTIFACTS_KV: kv,
	} as unknown as Env)
	if (!runner) throw new Error('expected runner')
	const target = {
		kind: 'module',
		bundleKind: 'module',
		artifactName: '.',
		entryPoint: 'src/index.ts',
	} satisfies PublishedPackageArtifactBuildTarget
	return {
		target,
		runner,
		runIsolatedArtifactReuseScan,
		runIsolatedArtifactBuildCheck,
		build: (
			targets: Array<PublishedPackageArtifactBuildTarget>,
			reuseSource?: { id: string; manifest_path: string; source_root: string },
			onChunkDone?: (progress: {
				done: number
				total: number
			}) => Promise<void>,
		) =>
			runPackageCheckArtifactBuild({
				onChunkDone,
				runner,
				stagingKey: 'staging-key',
				stagingTtlSeconds: 120,
				reuseSource,
				manifestContent: JSON.stringify({
					name: '@example/check',
					kody: { id: 'check', description: 'Check fixture.' },
				}),
				userId: ownerIdFromStored('user-1'),
				baseUrl: 'https://kody.test',
				targets,
			}),
	}
}

test('a stalled progress observer does not block artifact builds', async () => {
	const { build, target } = buildCheckHarness()
	const progress = vi.fn(() => new Promise<void>(() => {}))
	await expect(build([target], undefined, progress)).resolves.toMatchObject({
		ok: true,
	})
	expect(progress.mock.calls).toHaveLength(2)
})

test('targets that build the same bundle share one isolate chunk', async () => {
	const { chunkArtifactTargetsPerIsolate, isolatedArtifactRebuildChunkSize } =
		await import('./isolated-artifact-rebuild.ts')
	// The reported shape: an export and five jobs on one entry file that
	// statically imports a large kody:@ package.
	const jobTargets = [
		'daily-week-0635-0650',
		'daily-week-0640-0655',
		'daily-week-0645',
		'daily-week-0700',
		'daily-week-check',
	].map((artifactName) => ({
		kind: 'job' as const,
		artifactName,
		entryPoint: 'src/job.ts',
		bundleKind: 'module' as const,
	}))
	const targets = [
		{
			kind: 'module' as const,
			artifactName: '.',
			entryPoint: 'src/job.ts',
			bundleKind: 'module' as const,
		},
		{
			kind: 'importable-module' as const,
			artifactName: '.',
			entryPoint: 'src/job.ts',
			bundleKind: 'importable-module' as const,
		},
		...jobTargets,
	]
	const chunks = chunkArtifactTargetsPerIsolate(targets)
	expect(chunks).toHaveLength(1)
	expect(new Set(chunks[0])).toEqual(new Set(targets))
	const distinctEntries = Array.from(
		{ length: isolatedArtifactRebuildChunkSize + 1 },
		(_, index) => ({
			kind: 'job' as const,
			artifactName: `job-${index}`,
			entryPoint: `src/job-${index}.ts`,
			bundleKind: 'module' as const,
		}),
	)
	expect(
		chunkArtifactTargetsPerIsolate([...distinctEntries, ...jobTargets]).map(
			(chunk) => chunk.length,
		),
	).toEqual([isolatedArtifactRebuildChunkSize, 1 + jobTargets.length])
})

test('memoized builders build an export and the jobs on its entry once', async () => {
	const {
		buildPublishedPackageArtifactTargetBundle,
		memoizePublishedPackageArtifactBuilders,
	} =
		await import('#worker/package-runtime/published-bundle-artifact-persist.ts')
	const calls: Array<string> = []
	const bundle = (label: string) => async (args: { entryPoint: string }) => {
		calls.push(`${label}:${args.entryPoint}`)
		return { mainModule: 'bundle.js', modules: {}, dependencies: [] }
	}
	const builders = memoizePublishedPackageArtifactBuilders({
		buildAppBundle: bundle('app'),
		buildAppClientBundle: bundle('app-client'),
		buildModuleBundle: bundle('module'),
		buildImportableModuleBundle: bundle('importable-module'),
	})
	const targets: Array<PublishedPackageArtifactBuildTarget> = [
		{ kind: 'module', entryPoint: 'src/job.ts', bundleKind: 'module' },
		{
			kind: 'importable-module',
			entryPoint: 'src/job.ts',
			bundleKind: 'importable-module',
		},
		...['a', 'b', 'c', 'd', 'e'].map(
			(artifactName): PublishedPackageArtifactBuildTarget => ({
				kind: 'job',
				artifactName,
				entryPoint: 'src/job.ts',
				bundleKind: 'module',
			}),
		),
		{
			kind: 'job',
			artifactName: 'f',
			entryPoint: 'src/other.ts',
			bundleKind: 'module',
		},
	]
	const built = await Promise.all(
		targets.map((target) =>
			buildPublishedPackageArtifactTargetBundle({ ...builders, target }),
		),
	)
	expect(calls.sort()).toEqual([
		'importable-module:src/job.ts',
		'module:src/job.ts',
		'module:src/other.ts',
	])
	expect(built[0]).toBe(built[2])
})

test('the reuse scan spreads a 65-artifact package over throwaway isolates and maps indexes back', async () => {
	const { isolatedArtifactReuseScanChunkSize } =
		await import('./isolated-artifact-rebuild.ts')
	const targets = Array.from({ length: 65 }, (_, index) => ({
		kind: 'module' as const,
		artifactName: `./export-${index}`,
		entryPoint: `src/export-${index}.ts`,
		bundleKind: 'module' as const,
	}))
	// Every third target changed since the published commit.
	let active = 0
	let peak = 0
	let limit = 16
	let failSecond = false
	const runIsolatedArtifactReuseScan = vi.fn(
		async (request: {
			targets: Array<{ entryPoint: string }>
		}): Promise<IsolatedArtifactReuseScanOutcome> => {
			peak = Math.max(peak, ++active)
			await Promise.resolve()
			active--
			if (
				failSecond &&
				request.targets.length === 16 &&
				request.targets[0]?.entryPoint === 'src/export-16.ts'
			)
				throw new Error(
					"Durable Object's isolate exceeded its memory limit and was reset.",
				)
			if (request.targets.length > limit)
				throw new Error('Worker has exceeded memory limit.')
			return {
				ok: true,
				reusableIndexes: request.targets.flatMap((target, index) =>
					Number(target.entryPoint.match(/\d+/)![0]) % 3 === 0 ? [] : [index],
				),
			}
		},
	)
	const idFromName = vi.fn((name: string) => ({ name }))
	const runner = createIsolatedArtifactRebuildRunner({
		REPO_SESSION: {
			idFromName,
			get: vi.fn(() => ({ runIsolatedArtifactReuseScan })),
		},
		BUNDLE_ARTIFACTS_KV: { put: vi.fn(), get: vi.fn(), delete: vi.fn() },
	} as unknown as Env)
	if (!runner) throw new Error('expected runner')
	const request = {
		stagingKey: `${isolatedArtifactRebuildStagingKeyPrefix}user-1:stage-1`,
		userId: ownerIdFromStored('user-1'),
		source: { id: 'source-1', manifest_path: 'package.json', source_root: '/' },
		targets,
	}
	const refresh = vi.fn(async () => {})
	const outcome = await runner.reuseScan(request, refresh)
	expect(refresh).not.toHaveBeenCalled()
	expect(
		runIsolatedArtifactReuseScan.mock.calls.map(
			([chunk]) => chunk.targets.length,
		),
	).toEqual([
		isolatedArtifactReuseScanChunkSize,
		isolatedArtifactReuseScanChunkSize,
		isolatedArtifactReuseScanChunkSize,
		isolatedArtifactReuseScanChunkSize,
		1,
	])
	expect(new Set(idFromName.mock.calls.map(([name]) => name)).size).toBe(5)
	expect(outcome).toEqual({
		ok: true,
		reusableIndexes: targets.flatMap((_, index) =>
			index % 3 === 0 ? [] : [index],
		),
	})

	// Only the second chunk fails. The healthy sibling must never be re-read.
	failSecond = true
	runIsolatedArtifactReuseScan.mockClear()
	await expect(runner.reuseScan(request, refresh)).resolves.toEqual(outcome)
	expect(
		runIsolatedArtifactReuseScan.mock.calls.map(
			([chunk]) => chunk.targets.length,
		),
	).toEqual([16, 16, 8, 8, 16, 16, 1])

	expect(refresh).toHaveBeenCalledTimes(5)
	failSecond = false
	limit = 1
	runIsolatedArtifactReuseScan.mockClear()
	await expect(runner.reuseScan(request, refresh)).resolves.toEqual(outcome)
	expect(runIsolatedArtifactReuseScan).toHaveBeenCalledTimes(4 * 31 + 1)
	expect(peak).toBe(2)

	limit = 0
	const oneChunk = { ...request, targets: targets.slice(0, 16) }
	runIsolatedArtifactReuseScan.mockClear()
	await expect(runner.reuseScan(oneChunk, refresh)).resolves.toMatchObject({
		ok: false,
		message: expect.stringContaining('src/export-0.ts'),
	})
	expect(runIsolatedArtifactReuseScan).toHaveBeenCalledTimes(5)

	const error = new Error('Durable Object reset because its code was updated.')
	runIsolatedArtifactReuseScan.mockClear().mockRejectedValueOnce(error)
	await expect(runner.reuseScan(oneChunk, refresh)).rejects.toBe(error)
	expect(runIsolatedArtifactReuseScan).toHaveBeenCalledTimes(1)

	const failure = { ok: false as const, message: 'staging data expired' }
	runIsolatedArtifactReuseScan.mockClear().mockResolvedValueOnce(failure)
	await expect(runner.reuseScan(oneChunk, refresh)).resolves.toEqual(failure)
	expect(runIsolatedArtifactReuseScan).toHaveBeenCalledTimes(1)
})

test('persistUploaded runs one batch on a throwaway DO and maps an isolate reset to the caller message', async () => {
	const runIsolatedUploadedBuildPersist = vi.fn(async () => ({
		ok: true,
		message: 'stored',
		results: [],
	}))
	const idFromName = vi.fn((name: string) => ({ name }))
	const runner = createIsolatedArtifactRebuildRunner({
		REPO_SESSION: {
			idFromName,
			get: () => ({ runIsolatedUploadedBuildPersist }),
		},
		BUNDLE_ARTIFACTS_KV: {},
	} as unknown as Env)
	if (!runner) throw new Error('expected runner')
	const target = {
		kind: 'module' as const,
		artifactName: '.',
		entryPoint: 'src/index.ts',
		bundleKind: 'module' as const,
	}
	const request = {
		stagingKey: `${isolatedArtifactRebuildStagingKeyPrefix}user-1:stage-1`,
		buildId: 'pb_1',
		sourceId: 'source-1',
		userId: ownerIdFromStored('user-1'),
		publishedCommit: 'commit-1',
		baseUrl: 'https://kody.test',
		targets: [target],
	}
	await expect(
		runner.persistUploaded(request, 'batch too big'),
	).resolves.toEqual({
		ok: true,
		message: 'stored',
		results: [],
	})
	expect(runIsolatedUploadedBuildPersist).toHaveBeenCalledWith(request)
	expect(idFromName).toHaveBeenCalledWith(
		expect.stringMatching(/^isolated-artifact-rebuild-user-1-/),
	)
	runIsolatedUploadedBuildPersist.mockRejectedValueOnce(
		new Error(
			"Durable Object's isolate exceeded its memory limit and was reset.",
		),
	)
	await expect(
		runner.persistUploaded(request, 'batch too big'),
	).resolves.toEqual({
		ok: false,
		message: 'batch too big',
		results: [{ ok: false, message: 'batch too big', target }],
	})
	const multiple = {
		...request,
		targets: [target, { ...target, entryPoint: 'src/another.ts' }],
	}
	runIsolatedUploadedBuildPersist.mockRejectedValueOnce(
		new Error('Durable Object exceeded its CPU time limit and was reset.'),
	)
	await expect(
		runner.persistUploaded(multiple, (kind) => `batch too big (${kind})`),
	).resolves.toMatchObject({
		ok: false,
		message: 'batch too big (cpu)',
		retrySmallerBatch: true,
	})
})
