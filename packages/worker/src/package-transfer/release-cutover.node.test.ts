import { expect, test, vi } from 'vitest'
import { kvValueMaxBytes } from '#worker/chunked-kv.ts'
import { loadPublishedCredentialNeeds } from '#worker/credentials/credential-needs-closure.ts'
import { runOrgResourceTransfer } from '#worker/org-transfer/apply.ts'
import {
	buildPublishedBundleArtifactKvKey,
	buildPublishedCredentialNeedsKvKey,
	buildPublishedSourceSnapshotKvKey,
	bundleArtifactVersion,
	readPublishedSourceSnapshot,
	writePublishedBundleArtifact,
	writePublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	getStagedJson,
	putStagedJson,
} from '#worker/repo/chunked-kv-staging.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import type { IsolatedArtifactRebuildRunner } from '#worker/repo/isolated-artifact-rebuild.ts'
import type { stagePackageTransferCommit } from '#worker/repo/published-source-sync.ts'
import { writeStagedCheckBundle } from '#worker/repo/staged-check-bundle.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { addPackage } from '#worker/test-support/credential-transfer.ts'
import {
	createEffects,
	dst,
	dumpOwnedRows,
	now,
	pkgA,
	pkgB,
	seed,
	src,
} from '#worker/test-support/org-transfer.ts'
import { prepareTransferReleaseCutover } from './release-cutover.ts'
import {
	guardDependencyRewrite,
	type DependencyRewrite,
} from './dependency-rewrites.ts'
import { reviewTransferReleases } from './release-plan.ts'
import {
	fingerprintTransferRelease,
	stageRenamedTransferRelease,
	transferSnapshotRepoFiles,
	type TransferStage,
} from './stage-release.ts'
import {
	expireTransferReleases,
	reconcileTransferReleases,
} from './reconcile-releases.ts'
import { rewriteTransferRelease } from './renamed-release.ts'
import { collectEventDispatchEdits } from './rewrite-event-dispatch.ts'
import type { PackageTransferDetails } from './review.ts'
import { packageTransferScope, runPackageTransfer } from './run.ts'
import { createPackageTransferTimings } from './timings.ts'
import { expectWindowedDryRunToMatch } from './planning-windows.test-support.ts'

const git = vi.hoisted(() => ({
	verify: vi.fn(),
	reconcile: vi.fn(),
	delete: vi.fn(),
	stage: vi.fn<typeof stagePackageTransferCommit>(),
}))
const buildCheck = vi.hoisted(() =>
	vi.fn<IsolatedArtifactRebuildRunner['buildCheck']>(),
)
const approvedCapabilities = [
	{ kind: 'realtime', anonymousRealtime: 'receive' },
]
vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({ listJobsForUser: async () => [] }),
}))
vi.mock('#worker/org-transfer/storage-copy.ts', async (importOriginal) => ({
	...(await importOriginal<object>()),
	isOwnerStorageEmpty: async () => true,
}))
vi.mock('#worker/mcp-client/hub-transfer.ts', () => ({
	mcpClientHubTransferStub: ({ userId }: { userId: string }) => ({
		listServerIdsForTransfer: async () => (userId === src ? ['server-1'] : []),
	}),
}))
vi.mock('#worker/repo/published-source-sync.ts', () => ({
	verifyStagedPackageTransferCommit: git.verify,
	reconcileStagedPackageTransferBranch: git.reconcile,
	deleteStagedPackageTransferRef: git.delete,
	stagePackageTransferCommit: git.stage,
}))
vi.mock(
	'#worker/repo/isolated-artifact-rebuild.ts',
	async (importOriginal) => ({
		...(await importOriginal<object>()),
		isolatedArtifactRebuildStagingTtlSeconds: 600,
		createIsolatedArtifactRebuildRunner: () => ({
			stage: async () => 'test-staging-key',
			discard: async () => {},
			buildCheck,
		}),
	}),
)
vi.mock(
	'#worker/package-capabilities/compute-package-capability-set.ts',
	() => ({
		computePackageCapabilitySet: async () => ({
			capabilitySet: {
				fingerprint: 'approved-capabilities',
				entries: approvedCapabilities,
			},
			dependencySnapshot: { root: { kodyId: 'alpha' } },
		}),
	}),
)

let stage: TransferStage

test('profiles a seven-package dry run without exceeding two concurrent build chunks', async () => {
	const { sqlite, db } = await seed()
	const { kv } = createMemoryKvNamespace()
	const env = { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as Env
	const selections = [18, 5, 345, 16, 13, 11, 15].map((count, index) => {
		const name = `cell-${index}`
		return { name, count, id: addPackage(sqlite, name, 'export default 1') }
	})
	for (const { name, count, id } of selections) {
		const sourceId = `src-${name}`
		sqlite
			.prepare(
				"UPDATE entity_sources SET entity_id = ?, manifest_path = 'package.json' WHERE id = ?",
			)
			.run(id, sourceId)
		const exports = Object.fromEntries(
			Array.from({ length: Math.ceil(count / 2) }, (_, i) => [
				`./entry-${i}`,
				`./entry-${i}.ts`,
			]),
		)
		await writePublishedSourceSnapshot({
			env,
			source: (await getEntitySourceById(db, sourceId))!,
			files: {
				'package.json': JSON.stringify({
					name: `@bradhave/${name}`,
					version: '1.0.0',
					exports,
					kody: { description: 'Fixture' },
				}),
				...Object.fromEntries(
					Object.values(exports).map((path) => [
						path.slice(2),
						'export default 1',
					]),
				),
			},
		})
	}
	let active = 0
	let peak = 0
	let driftWave = 'none'
	let verifyCredentialRead = false
	let evidenceOutcome: 'built' | 'failed' = 'built'
	const previousBuild = buildCheck.getMockImplementation()
	const previousStage = git.stage.getMockImplementation()
	buildCheck.mockImplementation(
		async ({
			targets,
			verifyCredentialImports,
			saveStagedBundles,
			stagedBundleScope,
		}) => {
			if (verifyCredentialImports && !saveStagedBundles) {
				const ok = evidenceOutcome === 'built'
				return {
					ok,
					message: evidenceOutcome,
					results: targets.map((target) => ({
						ok,
						target,
						message: evidenceOutcome,
						credentialImportGraphs: [
							[
								{
									importer: null,
									specifier: 'kody:@bradhave/cell-1/entry-0',
									pin: { sourceId: 'src-cell-1', publishedCommit: 'commit-1' },
								},
							],
						],
					})),
				}
			}
			peak = Math.max(peak, ++active)
			await new Promise<void>((resolve) => setTimeout(resolve, 25))
			active--
			const publishedCommit =
				driftWave === stagedBundleScope ? 'dep-two' : 'dep-one'
			return {
				ok: true,
				message: 'Built',
				results: targets.map((target) => ({
					ok: true,
					target,
					message: 'Built',
					stagedBundle: {
						key: 'fixture',
						sha256: 'fixture',
						dependencyPins: [
							{ sourceId: 'dependency', publishedCommit },
							...(verifyCredentialRead
								? [
										{
											sourceId: 'src-cell-0',
											publishedCommit: 'commit-1',
											packageName: '@bradhave/cell-0',
										},
									]
								: []),
						],
					},
				})),
			}
		},
	)
	git.stage.mockImplementation(async (request) => {
		const identity = {
			ref: `refs/kody/staged/${request.contentHash}`,
			commit: `staged-${request.repoId}`,
			branch: 'main',
		}
		await request.beforePush?.(identity)
		return identity
	})
	try {
		const input = {
			env,
			baseUrl: 'https://example.test',
			actor: { userId: 'person-brad', username: null },
			fromOrgId: src,
			toOrgId: dst,
			packageIds: selections.map(({ id }) => id),
			mode: 'dry-run' as const,
		}
		const result = await runPackageTransfer(input)
		sqlite
			.prepare(`INSERT INTO published_bundle_artifacts (
			id, user_id, source_id, published_commit, artifact_kind, entry_point,
			kv_key, dependencies_json, created_at, updated_at
		) VALUES ('advisory-a', ?, 'src-beta', 'commit-1', 'module', 'a', 'advisory-a', '[]', ?, ?),
		         ('advisory-b', ?, 'src-beta', 'commit-1', 'module', 'b', 'advisory-b', '[]', ?, ?)`)
			.run(src, now, now, src, now, now)
		const get = kv.get.bind(kv)
		const reads = vi
			.spyOn(kv, 'get')
			.mockImplementation((key, ...options) =>
				String(key) === 'advisory-b'
					? new Promise(() => {})
					: get(key, ...options),
			)
		vi.useFakeTimers({ shouldAdvanceTime: true })
		let partial
		try {
			const run = runPackageTransfer(input)
			await vi.waitFor(() =>
				expect(
					reads.mock.calls.some(([key]) => String(key) === 'advisory-b'),
				).toBe(true),
			)
			await vi.advanceTimersByTimeAsync(30_000)
			partial = await run
		} finally {
			vi.useRealTimers()
			reads.mockRestore()
		}
		expect(partial.fingerprint).toBe(result.fingerprint)
		expect(partial.sourceReferenceScan).toMatchObject({
			scanned: 1,
			next_cursor: 'advisory-a',
		})
		const repeated = await runPackageTransfer({
			...input,
			sourceReferenceCursor: partial.sourceReferenceScan!.next_cursor!,
		})
		expect(repeated.fingerprint).toBe(result.fingerprint)
		expect(repeated.refusals).toEqual(result.refusals)
		expect(result.applied).toBe(false)
		expect(result.refusals).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					message: expect.stringContaining('128 build targets'),
				}),
			]),
		)
		expect(
			result.timings?.filter(({ phase }) => phase === 'staging'),
		).toHaveLength(7)
		expect(
			result.timings?.filter(({ phase }) => phase === 'builds'),
		).toHaveLength(6)
		expect(result.timings?.map(({ phase }) => phase)).toEqual(
			expect.arrayContaining([
				'graph',
				'moved_package_credentials',
				'source_reference_scan',
			]),
		)
		expect(result.timings?.every(({ completed }) => completed)).toBe(true)
		expect(peak).toBe(2)
		await expectWindowedDryRunToMatch(input)
		const factory = selections[2]!
		const checkpoints = new Map<string, unknown>()
		const checkpoint = async <T>(name: string, work: () => Promise<T>) => {
			if (checkpoints.has(name)) return checkpoints.get(name) as T
			const result = await work()
			checkpoints.set(name, result)
			return result
		}
		const stageInput = {
			env,
			baseUrl: input.baseUrl,
			packageId: factory.id,
			sourceId: `src-${factory.name}`,
			from: { id: src, slug: 'bradhave' },
			to: { id: dst, slug: 'target' },
			targetName: `@target/${factory.name}`,
			renames: new Map(),
		}
		const beforeBackground = buildCheck.mock.calls.length
		const buildTimings = createPackageTransferTimings()
		const background = await stageRenamedTransferRelease({
			...stageInput,
			checkpoint,
			timings: buildTimings,
		})
		expect(background).toHaveProperty('stage')
		if (!('stage' in background)) throw new Error('Expected a staged release')
		expect(background.stage.bundles.length).toBeGreaterThan(128)
		expect(buildCheck.mock.calls.length).toBeGreaterThan(beforeBackground)
		const waves = [...checkpoints.values()].filter(
			(value) => value && typeof value === 'object' && 'completed' in value,
		) as Array<{ completed: Array<unknown> }>
		expect(waves.length).toBeGreaterThan(1)
		expect(buildTimings.report()).toEqual([
			expect.objectContaining({
				phase: 'builds',
				package_id: factory.id,
				completed: true,
				build_progress: {
					current_step: null,
					steps_completed: waves.length,
					steps_total: waves.length,
					steps: waves.map((_, index) => ({
						step: index + 1,
						elapsed_ms: expect.any(Number),
						status: 'complete',
					})),
				},
			}),
		])
		expect(
			waves.every(
				({ completed }) => completed.length > 0 && completed.length <= 8,
			),
		).toBe(true)
		const afterBackground = buildCheck.mock.calls.length
		const releaseCheckpoint = [...checkpoints.keys()].find((name) =>
			name.endsWith('-release'),
		)!
		checkpoints.delete(releaseCheckpoint)
		const resumed = await stageRenamedTransferRelease({
			...stageInput,
			checkpoint,
		})
		expect(resumed).toMatchObject({
			stage: {
				contentHash: background.stage.contentHash,
				bundles: background.stage.bundles,
			},
		})
		expect(buildCheck).toHaveBeenCalledTimes(afterBackground)
		const sharedEntries = Object.fromEntries(
			Array.from({ length: 10 }, (_, index) => [
				`./shared-${index}`,
				'./entry-0.ts',
			]),
		)
		await writePublishedSourceSnapshot({
			env,
			source: (await getEntitySourceById(db, stageInput.sourceId))!,
			files: {
				'package.json': JSON.stringify({
					name: `@bradhave/${factory.name}`,
					version: '1.0.0',
					exports: sharedEntries,
					kody: { description: 'Fixture' },
				}),
				'entry-0.ts': 'export default 1',
			},
		})
		const shared = await stageRenamedTransferRelease({
			...stageInput,
			checkpoint,
		})
		expect(shared).toHaveProperty('stage')
		expect(
			buildCheck.mock.calls
				.slice(afterBackground)
				.map(([request]) => request.targets.length),
		).toEqual([20])
		const prepare = vi.spyOn(db, 'prepare')
		try {
			await expect(
				runPackageTransfer({
					...input,
					background: { deadline: Date.now(), checkpoint },
				}),
			).rejects.toThrow('No fingerprint was issued')
			expect(prepare).not.toHaveBeenCalled()
		} finally {
			prepare.mockRestore()
		}
		expect(buildCheck).toHaveBeenCalledTimes(afterBackground + 1)
		buildCheck.mockImplementationOnce(async ({ targets }) => {
			const message =
				'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.'
			return {
				ok: false,
				message,
				results: targets.map((target) => ({ ok: false, target, message })),
			}
		})
		const overloadedTimings = createPackageTransferTimings()
		expect(
			await stageRenamedTransferRelease({
				...stageInput,
				checkpoint: async (_name, work) => await work(),
				timings: overloadedTimings,
			}),
		).toMatchObject({ failure: 'renamed_build_failed' })
		expect(overloadedTimings.report()[0]?.build_progress).toEqual({
			current_step: null,
			steps_completed: 0,
			steps_total: 1,
			steps: [
				{
					step: 1,
					status: 'failed',
					last_error_category: 'd1_overload',
					last_error_message: expect.stringContaining('D1 DB is overloaded'),
					elapsed_ms: expect.any(Number),
				},
			],
		})
		const originalBuild = buildCheck.getMockImplementation()!
		const retryError = vi.fn()
		buildCheck.mockImplementationOnce(async ({ targets }) => ({
			ok: false,
			message: 'Temporary KV error',
			results: targets.map((target) => ({
				ok: false,
				target,
				message: 'Temporary KV error',
				retryableStagedWrite: true,
			})),
		}))
		const retryCheckpoint = async <T>(name: string, work: () => Promise<T>) => {
			try {
				return await work()
			} catch (error) {
				retryError(name, error)
				return await work()
			}
		}
		expect(
			await stageRenamedTransferRelease({
				...stageInput,
				checkpoint: retryCheckpoint,
			}),
		).toHaveProperty('stage')
		expect(buildCheck.getMockImplementation()).toBe(originalBuild)
		expect(retryError).toHaveBeenCalledExactlyOnceWith(
			expect.stringMatching(/-build-wave-0$/),
			expect.objectContaining({
				message: 'A staged bundle write did not finish.',
			}),
		)
		verifyCredentialRead = true
		const credentialKey = buildPublishedSourceSnapshotKvKey({
			sourceId: 'src-cell-0',
			publishedCommit: 'commit-1',
		})
		const leafFiles = {
			'package.json': JSON.stringify({
				name: '@bradhave/cell-0',
				exports: { '.': './index.ts' },
				kody: { description: 'Fixture' },
			}),
			'index.ts': 'export default 1',
		}
		await writePublishedSourceSnapshot({
			env,
			source: (await getEntitySourceById(db, 'src-cell-0'))!,
			files: leafFiles,
		})
		let transientRead = true
		const credentialRead = vi
			.spyOn(kv, 'get')
			.mockImplementation((key, ...options) => {
				if (String(key) === credentialKey && transientRead) {
					transientRead = false
					return Promise.reject(new Error('Temporary credential KV read error'))
				}
				return get(key, ...options)
			})
		retryError.mockClear()
		const beforeRetry = buildCheck.mock.calls.length
		try {
			expect(
				await stageRenamedTransferRelease({
					...stageInput,
					checkpoint: retryCheckpoint,
				}),
			).toHaveProperty('stage')
		} finally {
			credentialRead.mockRestore()
			verifyCredentialRead = false
		}
		expect(retryError).toHaveBeenCalledExactlyOnceWith(
			expect.stringMatching(/-release$/),
			expect.objectContaining({
				message: 'Temporary credential KV read error',
			}),
		)
		expect(buildCheck).toHaveBeenCalledTimes(beforeRetry + 1)
		await writePublishedSourceSnapshot({
			env,
			source: (await getEntitySourceById(db, 'src-cell-0'))!,
			files: {
				...leafFiles,
				'index.ts': "export { default } from 'kody:@bradhave/cell-1/entry-0'",
			},
		})
		verifyCredentialRead = true
		try {
			const result = await stageRenamedTransferRelease({
				...stageInput,
				checkpoint: async (_name, work) => await work(),
			})
			expect(result).toHaveProperty('stage')
			if (!('stage' in result)) throw new Error('Expected staging to finish')
			expect(result.stage.bundles).not.toContainEqual(
				expect.objectContaining({
					target: expect.objectContaining({ entryPoint: 'index.ts' }),
				}),
			)
			expect(buildCheck).toHaveBeenLastCalledWith(
				expect.objectContaining({
					rootPackageId: selections[0]!.id,
					verifyCredentialImports: true,
					targets: [
						{
							kind: 'importable-module',
							bundleKind: 'importable-module',
							artifactName: '.',
							entryPoint: 'index.ts',
						},
					],
				}),
			)
			expect(buildCheck.mock.lastCall?.[0]).not.toHaveProperty(
				'saveStagedBundles',
			)
			evidenceOutcome = 'failed'
			const stagedBeforeFailure = git.stage.mock.calls.length
			await expect(
				stageRenamedTransferRelease({
					...stageInput,
					checkpoint: async (_name, work) => await work(),
				}),
			).rejects.toThrow(
				/Republish "@bradhave\/cell-0".*No fingerprint was issued/,
			)
			expect(git.stage).toHaveBeenCalledTimes(stagedBeforeFailure)
		} finally {
			verifyCredentialRead = false
			await writePublishedSourceSnapshot({
				env,
				source: (await getEntitySourceById(db, 'src-cell-0'))!,
				files: leafFiles,
			})
		}
		buildCheck.mockImplementationOnce(
			async ({ targets, verifyCredentialImports }) => {
				expect(verifyCredentialImports).toBe(true)
				return {
					ok: false,
					message: 'Rebuild failed',
					results: targets.map((target) => ({
						ok: false,
						target,
						message: 'Missing npm install; api_key=example-value-not-a-secret',
						unverifiedCredentialPackages: ['@target/wrapper'],
					})),
				}
			},
		)
		await expect(
			stageRenamedTransferRelease({
				...stageInput,
				checkpoint: async (_name, work) => await work(),
			}),
		).rejects.toThrow(
			/artifact build failed: .*Missing npm install; api_key=\[redacted\].*Staging attempted a credential source fallback for @target\/wrapper\..*No fingerprint was issued\./s,
		)
		await expect(
			runPackageTransfer({
				...input,
				background: {
					deadline: Date.now() + 600_000,
					checkpoint: async (name, work) => {
						if (name.endsWith('-build-wave-1'))
							throw new Error('Checkpoint retries exhausted')
						return await work()
					},
				},
			}),
		).rejects.toThrow(
			'a staging checkpoint did not finish. No fingerprint was issued.',
		)
		vi.useFakeTimers({ shouldAdvanceTime: true })
		try {
			const blockedWave = vi.fn(() => new Promise<never>(() => {}))
			const timings = createPackageTransferTimings()
			const run = runPackageTransfer({
				...input,
				background: {
					deadline: Date.now() + 600_000,
					timings,
					checkpoint: async (name, work) =>
						name.endsWith('-build-wave-1') ? await blockedWave() : await work(),
				},
			})
			const refused = run.catch((error: unknown) => error)
			await vi.waitFor(() => expect(blockedWave).toHaveBeenCalledOnce())
			await vi.advanceTimersByTimeAsync(600_000)
			expect(await refused).toMatchObject({
				message: expect.stringMatching(
					/No fingerprint was issued.*"current_step":2,"steps_completed":1,"steps_total":\d+,"error_category":"deadline"/u,
				),
			})
			expect(timings.report()).toContainEqual(
				expect.objectContaining({
					phase: 'builds',
					completed: false,
					build_progress: expect.objectContaining({
						current_step: 2,
						steps_completed: 1,
						steps_total: expect.any(Number),
						error_category: 'deadline',
						steps: [
							expect.objectContaining({ step: 1, status: 'complete' }),
							expect.objectContaining({
								step: 2,
								status: 'running',
								elapsed_ms: expect.any(Number),
							}),
						],
					}),
				}),
			)
		} finally {
			vi.useRealTimers()
		}
		driftWave = 'wave-1'
		await expect(
			runPackageTransfer({
				...input,
				background: {
					deadline: Date.now() + 600_000,
					checkpoint: async (_name, work) => await work(),
				},
			}),
		).rejects.toThrow(
			'a staged dependency changed revision between builds. No fingerprint was issued.',
		)
		if (process.env['KODY_PROFILE_TRANSFER'])
			process.stdout.write(
				`transfer fixture timings ${JSON.stringify(result.timings?.map(({ phase, elapsed_ms }) => [phase, elapsed_ms]))}\n`,
			)
	} finally {
		buildCheck.mockReset()
		if (previousBuild) buildCheck.mockImplementation(previousBuild)
		git.stage.mockReset()
		if (previousStage) git.stage.mockImplementation(previousStage)
	}
})

test('renames literal require specifiers in a source-root snapshot using repository paths', async () => {
	const manifestPath = 'packages/demo/package.json'
	const source = { source_root: 'packages/demo', manifest_path: manifestPath }
	const local = {
		'package.json': JSON.stringify({
			name: '@before/demo',
			version: '0.0.1',
			kody: { id: 'demo', description: 'Fixture package' },
		}),
		'index.ts': "const dep = require('kody:@before/lib/helpers')",
	}
	const files = transferSnapshotRepoFiles(source, local)
	expect(transferSnapshotRepoFiles(source, files)).toBe(files)
	const rewritten = await rewriteTransferRelease({
		files,
		manifestPath,
		targetName: '@after/demo',
		fromSlug: 'before',
		toSlug: 'after',
		renames: new Map([['@before/lib', '@after/lib']]),
	})
	expect(rewritten.edits).toEqual([manifestPath, 'packages/demo/index.ts'])
	expect(rewritten.files['packages/demo/index.ts']).toBe(
		'const dep = require("kody:@after/lib/helpers")',
	)
})

test('an over-budget published snapshot refuses staging before starting a build', async () => {
	const { db } = await seed()
	const { kv } = createMemoryKvNamespace()
	const env = { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as Env
	const sourceId = 'src-alpha'
	const source = (await getEntitySourceById(db, sourceId))!
	await kv.put(
		buildPublishedSourceSnapshotKvKey({
			sourceId,
			publishedCommit: source.published_commit!,
		}),
		JSON.stringify({ large: 'x'.repeat(16 * 1024 * 1024) }),
	)
	const builds = buildCheck.mock.calls.length
	expect(
		await stageRenamedTransferRelease({
			env,
			baseUrl: 'https://example.test',
			packageId: pkgA,
			sourceId,
			from: { id: src, slug: 'bradhave' },
			to: { id: dst, slug: 'haveman' },
			targetName: '@haveman/alpha',
			renames: new Map(),
		}),
	).toEqual({
		failure: 'published_source_read_failed',
		message:
			'Could not verify retained bundle dependencies for @haveman/alpha: the published release exceeds the 16 MiB transfer staging budget.',
	})
	expect(buildCheck.mock.calls).toHaveLength(builds)
})

test('verifies and rewrites normalized, guarded dispatches only within the emitter source root', async () => {
	const emit = `import { events } from 'kody:runtime'
export function publish(payload) {
	if (events) {
		events.dispatch({ topic: '@before/demo.updated', payload: payload.events })
		events.dispatch({ topic: '  @before/demo.updated  ', payload })
	}
}
`
	const manifestPath = 'packages/demo/package.json'
	const emitterPath = 'packages/demo/emit.js'
	const siblingPath = 'packages/demo-other/emit.js'
	const release = {
		files: {
			[manifestPath]: JSON.stringify({
				name: '@before/demo',
				version: '0.0.1',
				kody: {
					id: 'demo',
					description: 'Fixture package',
					emits: { '@before/demo.updated': { description: 'Update' } },
				},
			}),
			[emitterPath]: emit,
			[siblingPath]: emit,
			'packages/demo-other/config.js': 'not valid JavaScript.',
		},
		manifestPath,
		sourceRoot: 'packages/demo/',
		targetName: '@after/demo',
		fromSlug: 'before',
		toSlug: 'after',
		renames: new Map<string, string>(),
		requiredEmittedTopics: ['@after/demo.updated'],
	}
	const rewritten = await rewriteTransferRelease(release)
	expect(rewritten.edits).toEqual([manifestPath, emitterPath])
	expect(rewritten.files[emitterPath]).toBe(
		emit.replaceAll(/' *@before\/demo\.updated *'/gu, '"@after/demo.updated"'),
	)
	expect(rewritten.files[siblingPath]).toBe(emit)
	await expect(
		rewriteTransferRelease({
			...release,
			files: { ...release.files, [emitterPath]: '' },
		}),
	).rejects.toThrow('Could not verify dispatch')
	await expect(
		rewriteTransferRelease({
			...release,
			files: {
				...release.files,
				[emitterPath]: emit + '\nconst alias = events\n',
			},
		}),
	).rejects.toThrow('Could not verify dispatch')
})

test('dispatch verification allows type-only namespace imports but refuses runtime namespace imports', async () => {
	const check = (typeOnly: string) =>
		collectEventDispatchEdits(
			`import ${typeOnly}* as Runtime from 'kody:runtime'
import { events } from 'kody:runtime'
events.dispatch({ topic: '@before/demo.updated' })`,
			'emit.ts',
			new Map([['@before/demo.updated', '@after/demo.updated']]),
			new Set(),
		)
	await expect(check('type ')).resolves.toEqual([
		expect.objectContaining({ topic: '@after/demo.updated' }),
	])
	await expect(check('')).rejects.toThrow('Could not verify dispatch')
})

test('dispatch verification distinguishes payload keys from shorthand and computed references', async () => {
	const check = (payload: string) =>
		collectEventDispatchEdits(
			`import { events } from 'kody:runtime'
events.dispatch({ topic: '@before/demo.updated', payload: { ${payload} } })`,
			'emit.js',
			new Map([['@before/demo.updated', '@after/demo.updated']]),
			new Set(),
		)
	await expect(check('events: [], events() {}')).resolves.toEqual([
		expect.objectContaining({ topic: '@after/demo.updated' }),
	])
	await expect(check('events')).rejects.toThrow('Could not verify dispatch')
	await expect(check('[events]: []')).rejects.toThrow(
		'Could not verify dispatch',
	)
	await expect(check('events: events')).rejects.toThrow(
		'Could not verify dispatch',
	)
})

test('dispatch verification permits erased references but not runtime aliases', async () => {
	const check = (alias: string) =>
		collectEventDispatchEdits(
			`import { events } from 'kody:runtime'
type Dispatch = typeof events.dispatch
const dispatch = events.dispatch({ topic: '@before/demo.updated' }) as Dispatch
${alias}`,
			'emit.ts',
			new Map([['@before/demo.updated', '@after/demo.updated']]),
			new Set(),
		)
	await expect(check('')).resolves.toEqual([
		expect.objectContaining({ topic: '@after/demo.updated' }),
	])
	await expect(check('const alias = events as typeof events')).rejects.toThrow(
		'Could not verify dispatch',
	)
})

test('dispatch verification refuses oversized source and dense syntax', async () => {
	const check = (source: string) =>
		collectEventDispatchEdits(source, 'emit.ts', new Map(), new Set())
	await expect(check('!'.repeat(128 * 1024 + 1))).rejects.toThrow(
		'128 Ki code unit scan limit',
	)
	await expect(check('0;'.repeat(10_001))).rejects.toThrow(
		'20,000 syntax node scan limit',
	)
})

test('repoints a subscription in a rebuilt manifest without changing its handler', async () => {
	const subscription = {
		handler: './receive.ts',
		description: 'Receive updates',
	}
	const release = {
		files: {
			'emit.js': `import { events as runtimeEvents } from 'kody:runtime'
export default () => runtimeEvents.dispatch({
	topic: '@before/demo.updated',
	payload: { id: 42 },
})
`,
			'package.json': JSON.stringify({
				name: '@before/demo',
				version: '0.0.1',
				kody: {
					id: 'demo',
					description: 'Fixture package',
					emits: { '@before/demo.updated': { description: 'Update' } },
					subscriptions: { '@before/source.changed': subscription },
				},
			}),
		},
		manifestPath: 'package.json',
		targetName: '@after/demo',
		fromSlug: 'before',
		toSlug: 'after',
		renames: new Map<string, string>(),
		subscriptions: new Map([
			['@before/source.changed', '@after/source.changed'],
		]),
		requiredEmittedTopics: ['@after/demo.updated'],
	}
	const rewritten = await rewriteTransferRelease(release)
	expect(rewritten.manifest.kody.subscriptions).toEqual({
		'@after/source.changed': expect.objectContaining(subscription),
	})
	const subscriber = await rewriteTransferRelease({
		...release,
		targetName: '@after/subscriber',
		requiredEmittedTopics: [],
		subscriptions: new Map([['@before/demo.updated', '@after/demo.updated']]),
		files: {
			'package.json': release.files['package.json']
				.replace('"id":"demo"', '"id":"subscriber"')
				.replace('@before/source.changed', '@before/demo.updated'),
		},
	})
	const receive = vi.fn()
	const emit = new Function(
		'runtimeEvents',
		rewritten.files['emit.js']!.replace(/^import[^\n]*\n/u, '').replace(
			'export default',
			'return',
		),
	)({
		dispatch({ topic, payload }: { topic: string; payload: unknown }) {
			expect(rewritten.manifest.kody.emits).toHaveProperty([topic])
			if (
				subscriber.manifest.kody.subscriptions?.[topic]?.handler ===
				'./receive.ts'
			)
				receive(payload)
		},
	})
	await emit()
	expect(receive).toHaveBeenCalledExactlyOnceWith({ id: 42 })
	await expect(
		rewriteTransferRelease({
			...release,
			files: {
				...release.files,
				'emit.js': release.files['emit.js'].replace(
					"topic: '@before/demo.updated'",
					'topic: chooseTopic()',
				),
			},
		}),
	).rejects.toThrow('Could not verify dispatch')
	await expect(
		rewriteTransferRelease({
			...release,
			files: { 'package.json': release.files['package.json'] },
		}),
	).rejects.toThrow('Could not verify dispatch')
	await expect(
		rewriteTransferRelease({
			...release,
			requiredEmittedTopics: ['@after/demo.missing'],
		}),
	).rejects.toThrow(
		'The published release does not emit the required destination topic.',
	)
})

test('expiry gives other staged refs a turn when a batch fails', async () => {
	const { sqlite, db } = await seed()
	for (let index = 0; index < 11; index++) {
		sqlite
			.prepare(
				`INSERT INTO package_transfer_staged_releases
			 (repo_id, ref, source_id, branch, old_commit, staged_commit, expires_at)
			 VALUES ('repo', ?, 'src', 'main', 'old', 'new', ?)`,
			)
			.run(`ref-${index}`, index)
	}
	git.delete.mockImplementation(async ({ ref }) => {
		if (ref !== 'ref-10') throw new Error('Unavailable')
	})
	const env = { APP_DB: db } as Env
	await expireTransferReleases(env, new Date(100))
	expect(git.delete).not.toHaveBeenCalledWith(
		expect.objectContaining({ ref: 'ref-10' }),
	)
	await expireTransferReleases(env, new Date(101))
	expect(git.delete).toHaveBeenCalledWith(
		expect.objectContaining({ ref: 'ref-10' }),
	)
	expect(
		sqlite
			.prepare('SELECT COUNT(*) AS count FROM package_transfer_staged_releases')
			.get(),
	).toEqual({ count: 10 })
})

async function fixture(
	beforeCutover?: (
		kv: KVNamespace,
		closureKey: string,
		review: Parameters<typeof prepareTransferReleaseCutover>[0]['review'],
	) => Promise<void>,
	withExport = false,
) {
	const { sqlite, db } = await seed()
	const { kv } = createMemoryKvNamespace()
	const env = { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as Env
	const sourceId = 'src-alpha'
	const commit = 'renamed-commit'
	const closureKey = buildPublishedCredentialNeedsKvKey({
		sourceId,
		publishedCommit: commit,
	})
	const puts = vi.spyOn(kv, 'put')
	sqlite
		.prepare(
			"UPDATE entity_sources SET manifest_path = 'package.json' WHERE id = ?",
		)
		.run(sourceId)
	await writePublishedSourceSnapshot({
		env,
		source: (await getEntitySourceById(db, sourceId))!,
		files: {
			'package.json': JSON.stringify({
				name: '@bradhave/alpha',
				version: '1.0.0',
				...(withExport ? { exports: { '.': './index.ts' } } : {}),
				kody: {
					id: 'alpha',
					description: 'Fixture package',
					credentials: {
						fixture: { kind: 'secret', description: 'Fixture key' },
					},
				},
			}),
		},
	})
	git.stage.mockImplementation(async (request) => {
		const identity = {
			ref: `refs/kody/staged/${request.contentHash}`,
			commit,
			branch: 'main',
		}
		await request.beforePush?.(identity)
		stage = {
			...identity,
			packageId: pkgA,
			sourceId,
			repoId: request.repoId,
			expectedHead: request.publishedCommit,
			refHash: request.contentHash,
			filesKey: `package-transfer:files:${request.contentHash}`,
			expiresAt: Date.now() + 600_000,
			contentHash: await fingerprintTransferRelease(
				request.publishedCommit,
				request.files,
				[],
			),
			bundles: [],
		}
		return identity
	})
	sqlite
		.prepare(
			'UPDATE saved_packages SET is_internet_visible = 1 WHERE id IN (?, ?)',
		)
		.run(pkgA, pkgB)
	for (const [id, packageId] of [
		['approval-a', pkgA],
		['approval-b', pkgB],
	]) {
		sqlite
			.prepare(
				`INSERT INTO package_capability_approvals
			(id, package_id, owner_user_id, published_commit, fingerprint, capability_set_json,
			approved_by_user_id, approved_at, created_at)
			VALUES (?, ?, ?, 'commit-1', 'approved-capabilities', '{}', 'original', ?, ?)`,
			)
			.run(id!, packageId!, src, now, now)
	}
	const effects = createEffects({
		db,
		calls: [],
		backups: [],
		overrides: {
			reviewReleases: (input) =>
				reviewTransferReleases({
					...input,
					env,
					baseUrl: 'https://example.test',
					dependencyRewrites: (input.details as Partial<PackageTransferDetails>)
						.dependency_rewrites,
					mappingsMoved: [],
				}),
			async prepareReleaseCutover(input) {
				await beforeCutover?.(kv, closureKey, input.review)
				return prepareTransferReleaseCutover({ ...input, env })
			},
		},
	})
	const args = {
		db,
		effects,
		actorUserId: 'person-brad',
		fromOrgId: src,
		toOrgId: dst,
		skipOrphans: true,
		transferId: 'transfer',
	}
	const restage = (
		packageIds?: Array<string>,
		dependencyRewrites?: ReadonlyArray<DependencyRewrite>,
		expectedFingerprint?: string,
	) =>
		runOrgResourceTransfer({
			...args,
			mode: 'dry-run',
			expectedFingerprint,
			...(packageIds && {
				scope: packageTransferScope({
					env,
					baseUrl: 'https://example.test',
					packageIds,
					dependencyRewrites,
					transferId: args.transferId,
				}),
			}),
		})
	const dry = await restage()
	expect(dry.refusals).toEqual([])
	return {
		env,
		sqlite,
		dry,
		restage,
		closureKey,
		closureWrites: () =>
			puts.mock.calls.filter(([key]) => key === closureKey).length,
		apply: () =>
			runOrgResourceTransfer({
				...args,
				mode: 'apply',
				expectedFingerprint: dry.fingerprint,
			}),
	}
}

test('publishes 460 staged artifacts one at a time before committing their rows', async () => {
	const artifactCount = 460
	let failLastWrite = true
	let pending = 0
	let peakPending = 0
	let writes = 0
	const { sqlite, apply } = await fixture(async (kv, _closureKey, review) => {
		const release = review.reviewed.find(({ id }) => id === pkgA)!.release
		if (!('stage' in release)) throw new Error('Expected a staged release')
		const staged = release.stage
		const entryPoint = 'index.ts'
		const ref = await writeStagedCheckBundle({
			kv,
			stagingKey: 'fixture-cutover',
			bundle: {
				mainModule: entryPoint,
				modules: { [entryPoint]: 'export default 1' },
				dependencies: [],
			},
			writes: new Map(),
		})
		const publishedKeys = new Set<string>()
		staged.bundles = Array.from({ length: artifactCount }, (_, index) => {
			const target = {
				kind: 'module' as const,
				bundleKind: 'module' as const,
				entryPoint: `entry-${index}.ts`,
			}
			publishedKeys.add(
				buildPublishedBundleArtifactKvKey({
					...target,
					sourceId: staged.sourceId,
					publishedCommit: staged.commit,
				}),
			)
			return { ...ref, target }
		})
		const files = (await getStagedJson<Record<string, string>>({
			kv,
			key: staged.filesKey,
		}))!
		staged.contentHash = await fingerprintTransferRelease(
			staged.expectedHead,
			files,
			staged.bundles,
		)
		vi.mocked(kv.put).mockRestore()
		if (vi.isMockFunction(kv.get)) vi.mocked(kv.get).mockRestore()
		const get = kv.get.bind(kv)
		const put = kv.put.bind(kv)
		vi.spyOn(kv, 'get').mockImplementation((key, ...options) => {
			if (String(key).startsWith(`${ref.key}:chunk:`))
				peakPending = Math.max(peakPending, ++pending)
			return get(key, ...options)
		})
		vi.spyOn(kv, 'put').mockImplementation(async (key, value, options) => {
			if (publishedKeys.has(key)) {
				if (++writes === artifactCount && failLastWrite)
					throw new Error('Fixture artifact write failed')
				pending--
			}
			await put(key, value, options)
		})
	})

	const initial = dumpOwnedRows(sqlite)
	const artifacts = sqlite.prepare(
		'SELECT count(*) AS count FROM published_bundle_artifacts WHERE source_id = ? AND user_id = ?',
	)
	expect(await apply()).toMatchObject({ outcome: 'refused' })
	expect(peakPending).toBe(1)
	expect(writes).toBe(artifactCount)
	expect(dumpOwnedRows(sqlite)).toEqual(initial)
	expect(artifacts.get(stage.sourceId, dst)).toEqual({ count: 0 })

	failLastWrite = false
	pending = 0
	writes = 0
	expect(await apply()).toMatchObject({ outcome: 'applied' })
	expect(pending).toBe(0)
	expect(peakPending).toBe(1)
	expect(writes).toBe(artifactCount)
	expect(artifacts.get(stage.sourceId, dst)).toEqual({ count: artifactCount })
})

test('rewrites a retained dependency to a serving destination package and refuses target drift', async () => {
	const { env, sqlite, restage } = await fixture()
	const rewrite = { from: '@bradhave/beta', to: '@haveman/helper' }
	const helper = addPackage(sqlite, 'helper', 'export default 42')
	const unrelated = addPackage(sqlite, 'unrelated', 'export default 1')
	sqlite
		.prepare(
			"UPDATE entity_sources SET manifest_path = 'package.json' WHERE id = 'src-unrelated'",
		)
		.run()
	await writePublishedSourceSnapshot({
		env,
		source: (await getEntitySourceById(env.APP_DB, 'src-unrelated'))!,
		files: {
			'package.json': JSON.stringify({
				name: '@bradhave/unrelated',
				version: '1.0.0',
				kody: { description: 'Unrelated fixture' },
			}),
		},
	})
	sqlite
		.prepare(
			"UPDATE entity_sources SET published_commit = 'pending-commit', serving_commit = 'commit-1' WHERE id = 'src-unrelated'",
		)
		.run()
	sqlite
		.prepare('UPDATE saved_packages SET user_id = ?, name = ? WHERE id = ?')
		.run(dst, rewrite.to, helper)
	sqlite
		.prepare('UPDATE entity_sources SET user_id = ? WHERE id = ?')
		.run(dst, 'src-helper')
	const original = {
		'package.json': JSON.stringify({
			name: '@bradhave/alpha',
			version: '1.0.0',
			exports: { '.': './index.ts' },
			kody: {
				description: 'Fixture consumer',
				dependencies: { [rewrite.from]: '*' },
			},
		}),
		'index.ts': `import run from 'kody:${rewrite.from}/run'\nexport default run\n`,
	}
	await writePublishedSourceSnapshot({
		env,
		source: (await getEntitySourceById(env.APP_DB, 'src-alpha'))!,
		files: original,
	})
	sqlite
		.prepare(`INSERT INTO published_bundle_artifacts (
			id, user_id, source_id, published_commit, artifact_kind, entry_point,
			kv_key, dependencies_json, created_at, updated_at
		) VALUES ('alpha-module', ?, 'src-alpha', 'commit-1', 'module',
		          'index.ts', 'alpha-module', ?, ?, ?)`)
		.run(
			src,
			JSON.stringify([{ sourceId: 'src-beta', packageName: rewrite.from }]),
			now,
			now,
		)

	const without = await restage([pkgA])
	expect(without.refusals).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ code: 'pinned_dependency_stays_in_source' }),
		]),
	)
	buildCheck.mockImplementationOnce(async ({ userId, targets }) => {
		expect(userId).toBe(dst)
		return {
			ok: true,
			message: 'Built',
			results: targets.map((target) => ({
				ok: true,
				message: 'Built',
				target,
			})),
		}
	})
	const reviewed = await restage([pkgA, unrelated], [rewrite])
	expect(reviewed.refusals).toEqual([])
	expect(reviewed.summary.package_releases).toContainEqual(
		expect.objectContaining({
			id: unrelated,
			staging: { failure: 'no_published_source' },
		}),
	)
	const mapping = {
		...rewrite,
		package_id: helper,
		source_id: 'src-helper',
		serving_commit: 'commit-1',
	}
	expect(reviewed.summary.scope).toMatchObject({
		dependency_rewrites: [mapping],
	})
	const files = git.stage.mock.lastCall![0].files
	expect(JSON.parse(files['package.json']!).kody.dependencies).toEqual({
		[rewrite.to]: '*',
	})
	expect(files['index.ts']).toContain(`kody:${rewrite.to}/run`)
	expect(
		(
			await readPublishedSourceSnapshot({
				env,
				sourceId: 'src-alpha',
				publishedCommit: 'commit-1',
			})
		)?.files,
	).toEqual(original)

	const foreign = await restage(
		[pkgA],
		[{ ...rewrite, to: '@elsewhere/helper' }],
	)
	expect(foreign.refusals).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ code: 'dependency_rewrite_invalid' }),
		]),
	)

	sqlite
		.prepare(
			"UPDATE entity_sources SET serving_commit = 'commit-2' WHERE id = 'src-helper'",
		)
		.run()
	const changed = await restage(
		[pkgA, unrelated],
		[rewrite],
		reviewed.fingerprint,
	)
	expect(changed.refusals).toEqual(
		expect.arrayContaining([expect.objectContaining({ code: 'plan_drifted' })]),
	)
	await expect(
		guardDependencyRewrite(env.APP_DB, dst, mapping).first(),
	).rejects.toThrow()
	sqlite
		.prepare(
			"UPDATE entity_sources SET published_commit = '', serving_commit = NULL WHERE id = 'src-helper'",
		)
		.run()
	const unpublished = await restage([pkgA], [rewrite], reviewed.fingerprint)
	expect(unpublished.refusals).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				code: 'dependency_rewrite_target_unavailable',
			}),
		]),
	)
	sqlite.prepare('DELETE FROM saved_packages WHERE id = ?').run(helper)
	const missing = await restage([pkgA], [rewrite], reviewed.fingerprint)
	expect(missing.refusals).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				code: 'dependency_rewrite_target_unavailable',
			}),
		]),
	)
})

test.each(['fast_forwarded', 'main_moved'] as const)(
	'commits D1 cutover before reconciliation: %s',
	async (outcome) => {
		const { env, sqlite, dry, apply } = await fixture()
		expect(dry.summary.package_releases).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: pkgA,
					approvals: expect.arrayContaining([
						expect.objectContaining({ id: 'approval-a', action: 'carry' }),
					]),
				}),
				expect.objectContaining({
					id: pkgB,
					approvals: expect.arrayContaining([
						expect.objectContaining({
							id: 'approval-b',
							action: 'reset',
							staging_failure: 'no_published_source',
						}),
					]),
				}),
			]),
		)
		expect(dry.summary.orphans).toContainEqual({
			table: 'package_capability_approvals',
			key: 'approval-a',
			reason:
				'Source approval is replaced by a carried approval in the target organization.',
		})
		const assertCutover = () => {
			expect(
				sqlite
					.prepare(
						'SELECT user_id, published_commit, serving_commit FROM entity_sources WHERE id = ?',
					)
					.get(stage.sourceId),
			).toEqual({
				user_id: dst,
				published_commit: stage.commit,
				serving_commit: stage.commit,
			})
			expect(
				sqlite
					.prepare(
						'SELECT user_id, is_internet_visible FROM saved_packages WHERE id = ?',
					)
					.get(pkgA),
			).toEqual({ user_id: dst, is_internet_visible: 1 })
		}
		expect(await apply()).toMatchObject({
			outcome: 'applied',
			refusals: [],
			failure: null,
		})
		assertCutover()
		await expect(
			loadPublishedCredentialNeeds({
				env,
				userId: dst,
				sourceId: stage.sourceId,
				supplierSemanticsEnabled: false,
			}),
		).resolves.toEqual([expect.objectContaining({ key: 'fixture' })])
		expect(
			sqlite
				.prepare(
					'SELECT user_id, is_internet_visible FROM saved_packages WHERE id = ?',
				)
				.get(pkgB),
		).toEqual({ user_id: dst, is_internet_visible: 0 })
		expect(
			sqlite
				.prepare(
					'SELECT id, approved_by_user_id, published_commit, capability_set_json FROM package_capability_approvals',
				)
				.all(),
		).toEqual([
			{
				id: 'approval-a',
				approved_by_user_id: 'person-brad',
				published_commit: stage.commit,
				capability_set_json: JSON.stringify(approvedCapabilities),
			},
		])
		expect(
			sqlite
				.prepare(
					"SELECT payload_json FROM org_audit_outbox WHERE payload_json LIKE '%carried_by_transfer%'",
				)
				.get()?.['payload_json'],
		).toEqual(expect.stringContaining('original_approved_at'))
		git.reconcile.mockImplementationOnce(async () => {
			assertCutover()
			return outcome
		})
		const parked = await reconcileTransferReleases(env, 'transfer')
		expect(parked).toEqual(
			outcome === 'main_moved'
				? [
						{
							source_id: stage.sourceId,
							reason: expect.stringContaining('compare-and-swap'),
						},
					]
				: [],
		)
		assertCutover()
	},
)

test.each(['missing', 'unreadable'] as const)(
	'refuses a %s staged closure without advancing pointers or recomputing',
	async (failure) => {
		const { sqlite, apply, closureWrites } = await fixture(async (kv, key) => {
			if (failure === 'missing') await kv.delete(key)
			else await kv.put(key, '{')
		})
		const before = dumpOwnedRows(sqlite)
		const writes = closureWrites()
		expect(await apply()).toMatchObject({
			outcome: 'refused',
			refusals: expect.arrayContaining([
				expect.objectContaining({
					message:
						'closure for src-alpha@renamed-commit not stored yet; restage or retry',
				}),
			]),
		})
		expect(dumpOwnedRows(sqlite)).toEqual(before)
		expect(closureWrites()).toBe(writes + (failure === 'unreadable' ? 1 : 0))
	},
)

test('restaging the same commit reuses its stored closure', async () => {
	const { env, restage, closureKey, closureWrites } = await fixture()
	const initial = await env.BUNDLE_ARTIFACTS_KV.get(closureKey)
	expect(initial).toContain('"key":"fixture"')
	expect(closureWrites()).toBe(1)
	const second = await restage()
	expect(second.refusals).toEqual([])
	expect(await env.BUNDLE_ARTIFACTS_KV.get(closureKey)).toBe(initial)
	expect(closureWrites()).toBe(1)
})

test('consecutive dry runs share a fingerprint and apply verifies the staged commit', async () => {
	const { dry, restage, apply, sqlite } = await fixture()
	const firstStage = dry.summary.package_releases!.find(
		({ id }) => id === pkgA,
	)!
	const second = await restage()
	const secondStage = second.summary.package_releases!.find(
		({ id }) => id === pkgA,
	)!
	expect(firstStage.staging).toMatchObject({ commit: stage.commit })
	expect(secondStage.staging).toMatchObject({
		commit: stage.commit,
		ref: stage.ref,
	})
	expect(secondStage.staging).not.toEqual(firstStage.staging)
	expect(second.fingerprint).toBe(dry.fingerprint)

	const before = dumpOwnedRows(sqlite)
	git.verify.mockRejectedValueOnce(new Error('Staged ref no longer matches.'))
	expect(await apply()).toMatchObject({ outcome: 'refused' })
	expect(git.verify).toHaveBeenLastCalledWith(
		expect.objectContaining({ ref: stage.ref, commit: stage.commit }),
	)
	expect(dumpOwnedRows(sqlite)).toEqual(before)
})

test('dry runs report sanitized builder failures without hashing diagnostic text', async () => {
	const failBuild = (message: string) =>
		buildCheck.mockImplementationOnce(async ({ targets }) => ({
			ok: false,
			message,
			results: targets.map((target) => ({ target, ok: false, message })),
		}))
	failBuild(
		`${'Earlier build output. '.repeat(100)}Saved package "@source/helper" was not found in this org. Save it first.`,
	)
	const { dry, restage } = await fixture(undefined, true)
	expect(dry.summary.package_releases).toContainEqual(
		expect.objectContaining({
			id: pkgA,
			staging: {
				failure: 'renamed_build_failed',
				build_diagnostic: {
					code: 'target_dependency_unavailable',
					message: expect.stringContaining(
						'Dependency "@source/helper" could not be resolved in the target organization.',
					),
				},
			},
		}),
	)

	const sample = 'example-value-not-a-secret'
	failBuild(
		`Saved package "@source/helper" was not found in this org.; Saved package "@source/other" was not found in this org.; Invalid module syntax; api_key=${sample}`,
	)
	const mixed = await restage()
	expect(mixed.summary.package_releases).toContainEqual(
		expect.objectContaining({
			id: pkgA,
			staging: {
				failure: 'renamed_build_failed',
				build_diagnostic: {
					code: 'target_dependency_unavailable',
					message: expect.stringMatching(
						/"@source\/helper", "@source\/other".*Invalid module syntax; api_key=\[redacted\]/,
					),
				},
			},
		}),
	)

	failBuild(`Invalid module syntax; api_key=${sample} ${'x'.repeat(1_100)}`)
	const second = await restage()
	const staging = second.summary.package_releases!.find(
		({ id }) => id === pkgA,
	)!.staging
	expect(staging).toMatchObject({
		failure: 'renamed_build_failed',
		build_diagnostic: {
			code: 'artifact_build_error',
			message: expect.stringContaining(
				'Invalid module syntax; api_key=[redacted]',
			),
		},
	})
	if (!('build_diagnostic' in staging) || !staging.build_diagnostic)
		throw new Error('Missing build diagnostic')
	expect(staging.build_diagnostic.message).not.toContain(sample)
	expect(staging.build_diagnostic.message.length).toBeLessThanOrEqual(1_000)
	expect(second.fingerprint).toBe(dry.fingerprint)
})

test('a thrown builder error is sanitized before logging', async () => {
	const sample = 'example-value-not-a-secret'
	const log = vi.spyOn(console, 'info')
	try {
		buildCheck.mockRejectedValueOnce(
			new Error(`Invalid syntax; api_key=${sample}`),
		)
		await fixture(undefined, true)
		const logged = log.mock.calls
			.flat()
			.filter(
				(message) =>
					typeof message === 'string' &&
					message.includes('stage-renamed-transfer-build'),
			)
		expect(logged).toEqual([
			expect.stringContaining('Invalid syntax; api_key=[redacted]'),
		])
		expect(JSON.stringify(logged)).not.toContain(sample)
	} finally {
		log.mockRestore()
	}
})

test('staging refuses to repoint a subscriber from a held release with a different handler', async () => {
	const { sqlite, db } = await seed()
	const { kv } = createMemoryKvNamespace()
	const env = { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as Env
	const sourceId = 'src-alpha'
	const fromTopic = '@outside/demo.updated'
	for (const [commit, handler] of [
		['commit-1', './receive.ts'],
		['held', './other.ts'],
	] as const) {
		sqlite
			.prepare(`UPDATE entity_sources SET manifest_path = 'package.json',
				published_commit = ?, serving_commit = 'commit-1', held_commit = ? WHERE id = ?`)
			.run(commit, commit === 'held' ? commit : null, sourceId)
		await writePublishedSourceSnapshot({
			env,
			source: (await getEntitySourceById(db, sourceId))!,
			files: {
				'package.json': JSON.stringify({
					name: '@bradhave/alpha',
					version: '1.0.0',
					kody: {
						id: 'alpha',
						description: 'Fixture package',
						subscriptions: { [fromTopic]: { handler } },
					},
				}),
				[handler.slice(2)]: 'export default function receive() {}',
			},
		})
	}
	await expect(
		stageRenamedTransferRelease({
			env,
			baseUrl: 'https://example.test',
			packageId: pkgA,
			sourceId,
			from: { id: src, slug: 'bradhave' },
			to: { id: dst, slug: 'haveman' },
			targetName: '@haveman/alpha',
			renames: new Map(),
			subscriptions: new Map([[fromTopic, '@haveman/demo.updated']]),
			subscriberCommit: 'commit-1',
		}),
	).resolves.toEqual({
		failure: 'renamed_source_invalid',
		message:
			'The published revision for @haveman/alpha does not match the reviewed serving revision. Resolve any pending publish, then run a fresh dry run.',
	})
	expect(git.stage).not.toHaveBeenCalled()
})

test('staging refuses a co-transfer import in a file with no bundle target', async () => {
	const { sqlite, db } = await seed()
	const { kv } = createMemoryKvNamespace()
	const env = { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as Env
	const sourceId = 'src-alpha'
	const commit = 'renamed-commit'
	sqlite
		.prepare(
			"UPDATE entity_sources SET manifest_path = 'package.json' WHERE id = ?",
		)
		.run(sourceId)
	sqlite
		.prepare("UPDATE saved_packages SET name = '@before/beta' WHERE id = ?")
		.run(pkgB)
	await writePublishedSourceSnapshot({
		env,
		source: (await getEntitySourceById(db, sourceId))!,
		files: {
			'package.json': JSON.stringify({
				name: '@before/alpha',
				version: '1.0.0',
				kody: { id: 'alpha', description: 'Fixture package' },
			}),
			'unbundled.ts':
				"import beta from 'kody:@before/beta'; export default beta",
		},
	})
	git.stage.mockImplementationOnce(async ({ beforePush }) => {
		const identity = { ref: 'refs/kody/staged/test', commit, branch: 'main' }
		await beforePush?.(identity)
		return identity
	})
	const before = dumpOwnedRows(sqlite)
	await expect(
		stageRenamedTransferRelease({
			env,
			baseUrl: 'https://example.test',
			packageId: pkgA,
			sourceId,
			from: { id: src, slug: 'before' },
			to: { id: dst, slug: 'target' },
			targetName: '@target/alpha',
			renames: new Map([['@before/beta', '@target/beta']]),
		}),
	).resolves.toEqual({
		failure: 'staged_credential_needs_unavailable',
		message:
			'Dependency "@target/beta" is unavailable in the target organization. Make it available there before restaging the transfer.',
	})
	await expect(
		stageRenamedTransferRelease({
			env,
			baseUrl: 'https://example.test',
			packageId: pkgA,
			sourceId,
			from: { id: src, slug: 'before' },
			to: { id: dst, slug: 'target' },
			targetName: '@target/alpha',
			renames: new Map([['@before/beta', '@target/beta']]),
			checkpoint: async (_name, work) => await work(),
		}),
	).rejects.toThrow(
		'Dependency "@target/beta" is unavailable in the target organization. Make it available there before restaging the transfer. No fingerprint was issued.',
	)
	await expect(
		kv.get(
			buildPublishedCredentialNeedsKvKey({
				sourceId,
				publishedCommit: commit,
			}),
		),
	).resolves.toBeNull()
	expect(dumpOwnedRows(sqlite)).toEqual(before)
	expect(
		sqlite
			.prepare('SELECT COUNT(*) AS count FROM package_transfer_staged_releases')
			.get(),
	).toEqual({ count: 0 })
})

test('staging refuses source-only current pins but allows moving or target-resolvable pins', async () => {
	const { env, sqlite } = await fixture()
	const insert = sqlite.prepare(`INSERT INTO published_bundle_artifacts (
		id, user_id, source_id, published_commit, artifact_kind, entry_point,
		kv_key, dependencies_json, created_at, updated_at
	) VALUES (?, ?, 'src-alpha', ?, 'module', ?, ?, ?, ?, ?)`)
	for (const [commit, sourceId] of [
		['commit-1', 'src-beta'],
		['historical-commit', 'src-gamma'],
	] as const) {
		insert.run(
			commit,
			src,
			commit,
			`${commit}.ts`,
			commit,
			JSON.stringify([{ sourceId, publishedCommit: 'commit-1' }]),
			now,
			now,
		)
	}
	const attempt = (renames: ReadonlyMap<string, string>) =>
		stageRenamedTransferRelease({
			env,
			baseUrl: 'https://example.test',
			packageId: pkgA,
			sourceId: 'src-alpha',
			from: { id: src, slug: 'bradhave' },
			to: { id: dst, slug: 'haveman' },
			targetName: '@haveman/alpha',
			renames,
		})
	const attempts = git.stage.mock.calls.length
	await expect(attempt(new Map())).resolves.toEqual({
		failure: 'pinned_dependency_stays_in_source',
		message:
			'@haveman/alpha has pinned dependencies unavailable in the target organization: @bradhave/beta. Fork them into the target organization and repoint the imports, or include the dependencies in the transfer batch.',
	})
	expect(git.stage).toHaveBeenCalledTimes(attempts)
	await expect(
		attempt(new Map([['@bradhave/beta', '@haveman/beta']])),
	).resolves.toHaveProperty('stage')
	sqlite
		.prepare(
			"UPDATE saved_packages SET user_id = ?, name = '@bradhave/beta' WHERE source_id = 'src-gamma'",
		)
		.run(dst)
	await expect(attempt(new Map())).resolves.toHaveProperty('stage')
})

test('staging uses the current target build for transitive pins and ignores invalidated same-commit artifacts', async () => {
	const { env, sqlite, restage } = await fixture(undefined, true)
	const sourceId = 'src-alpha'
	const publishedCommit = 'commit-1'
	const snapshot = (await readPublishedSourceSnapshot({
		env,
		sourceId,
		publishedCommit,
	}))!
	await writePublishedSourceSnapshot({
		env,
		source: (await getEntitySourceById(env.APP_DB, sourceId))!,
		files: snapshot.files,
		invalidateExistingArtifacts: true,
	})
	const cutoff = (await readPublishedSourceSnapshot({
		env,
		sourceId,
		publishedCommit,
	}))!.invalidateArtifactsBefore!
	const insert = sqlite.prepare(`INSERT INTO published_bundle_artifacts (
		id, user_id, source_id, published_commit, artifact_kind, entry_point,
		kv_key, dependencies_json, created_at, updated_at
	) VALUES (?, ?, 'src-alpha', 'commit-1', 'module', ?, ?, ?, ?, ?)`)
	for (const [id, createdAt, transitive] of [
		['obsolete', new Date(Date.parse(cutoff) - 1).toISOString(), false],
		['current', cutoff, true],
	] as const) {
		insert.run(
			id,
			src,
			`${id}.ts`,
			id,
			JSON.stringify([{ sourceId: 'src-beta', transitive }]),
			createdAt,
			createdAt,
		)
	}
	const attempt = () =>
		stageRenamedTransferRelease({
			env,
			baseUrl: 'https://example.test',
			packageId: pkgA,
			sourceId,
			from: { id: src, slug: 'bradhave' },
			to: { id: dst, slug: 'haveman' },
			targetName: '@haveman/alpha',
			renames: new Map(),
		})
	const builds = buildCheck.mock.calls.length
	buildCheck.mockImplementationOnce(async ({ targets }) => ({
		ok: true,
		message: 'Built target graph',
		results: targets.map((target) => ({ target, ok: true, message: 'Built' })),
	}))
	await expect(attempt()).resolves.toHaveProperty('stage')
	expect(buildCheck.mock.calls.slice(builds)).toContainEqual([
		expect.objectContaining({ userId: dst }),
	])

	const message = 'Saved package "@bradhave/beta" was not found in this org.'
	buildCheck.mockImplementationOnce(async ({ targets }) => ({
		ok: false,
		message,
		results: targets.map((target) => ({ target, ok: false, message })),
	}))
	await expect(attempt()).resolves.toMatchObject({
		failure: 'renamed_build_failed',
		build_diagnostic: {
			code: 'target_dependency_unavailable',
			message: expect.stringContaining('@bradhave/beta'),
		},
	})

	buildCheck.mockRejectedValueOnce(new Error('Target build unavailable'))
	const fallback = await restage([pkgA])
	expect(fallback.refusals).toContainEqual({
		code: 'pinned_dependency_stays_in_source',
		message: expect.stringContaining('@bradhave/beta'),
	})
	expect(fallback.summary.package_releases).toContainEqual(
		expect.objectContaining({
			id: pkgA,
			staging: expect.objectContaining({
				failure: 'pinned_dependency_stays_in_source',
				build_diagnostic: expect.objectContaining({
					code: 'artifact_build_error',
					message: 'Target build unavailable',
				}),
			}),
		}),
	)

	const rewrite = { from: '@bradhave/beta', to: '@haveman/helper' }
	const helper = addPackage(sqlite, 'helper', 'export default 42')
	sqlite
		.prepare('UPDATE saved_packages SET user_id = ?, name = ? WHERE id = ?')
		.run(dst, rewrite.to, helper)
	sqlite
		.prepare('UPDATE entity_sources SET user_id = ? WHERE id = ?')
		.run(dst, 'src-helper')
	buildCheck.mockRejectedValueOnce(new Error('Target build unavailable'))
	const mappedFallback = await restage([pkgA], [rewrite])
	expect(mappedFallback.refusals).toEqual([
		{
			code: 'pinned_dependency_stays_in_source',
			message: expect.stringContaining(rewrite.from),
		},
	])

	sqlite
		.prepare(
			`UPDATE published_bundle_artifacts
		SET updated_at = ? WHERE id = 'obsolete'`,
		)
		.run(cutoff)
	const callsBeforeRebuiltPin = buildCheck.mock.calls.length
	await expect(attempt()).resolves.toMatchObject({
		failure: 'pinned_dependency_stays_in_source',
		message: expect.stringContaining('@bradhave/beta'),
	})
	expect(buildCheck.mock.calls).toHaveLength(callsBeforeRebuiltPin)
})

test('an unreadable published snapshot refuses the package without aborting the dry run', async () => {
	const { env, restage } = await fixture(undefined, true)
	const key = buildPublishedSourceSnapshotKvKey({
		sourceId: 'src-alpha',
		publishedCommit: 'commit-1',
	})
	await env.BUNDLE_ARTIFACTS_KV.put(
		key,
		JSON.stringify({
			publishedPayloadChunks: 1,
			hash: 'a'.repeat(64),
			byteLength: kvValueMaxBytes + 1,
		}),
	)
	const dry = await restage()
	expect(dry.refusals).toContainEqual({
		code: 'plan_drifted',
		message: expect.stringContaining(
			'Could not verify retained bundle dependencies',
		),
	})
	expect(dry.summary.package_releases).toContainEqual(
		expect.objectContaining({
			id: pkgA,
			staging: expect.objectContaining({
				failure: 'published_source_read_failed',
			}),
		}),
	)
})

test('an unstaged release checks the serving payload after a partial publish supersedes its row', async () => {
	const { env, sqlite, restage } = await fixture(undefined, true)
	const sourceId = 'src-alpha'
	const source = (await getEntitySourceById(env.APP_DB, sourceId))!
	const snapshot = (await readPublishedSourceSnapshot({
		env,
		sourceId,
		publishedCommit: source.published_commit,
	}))!
	await writePublishedSourceSnapshot({
		env,
		source: { ...source, published_commit: 'previous-commit' },
		files: snapshot.files,
	})
	sqlite
		.prepare(
			"UPDATE entity_sources SET serving_commit = 'previous-commit' WHERE id = ?",
		)
		.run(sourceId)
	await writePublishedBundleArtifact({
		env,
		artifact: {
			version: bundleArtifactVersion,
			kind: 'module',
			artifactName: null,
			sourceId,
			publishedCommit: 'previous-commit',
			entryPoint: 'index.ts',
			mainModule: 'index.js',
			modules: { 'index.js': 'export default 1' },
			dependencies: [
				{
					sourceId: 'src-beta',
					publishedCommit: 'commit-1',
					kodyId: src,
					transitive: true,
				},
			],
			packageContext: null,
			createdAt: now,
		},
	})
	sqlite
		.prepare(
			`INSERT INTO published_bundle_artifacts (
		id, user_id, source_id, published_commit, artifact_kind, entry_point,
		kv_key, dependencies_json, created_at, updated_at
	) VALUES ('newer', ?, ?, 'commit-1', 'module', 'index.ts', 'newer', '[]', ?, ?)`,
		)
		.run(src, sourceId, now, now)
	buildCheck.mockRejectedValueOnce(new Error('Target build unavailable'))
	const dry = await restage([pkgA])
	expect(dry.refusals).toContainEqual({
		code: 'pinned_dependency_stays_in_source',
		message: expect.stringContaining('@bradhave/beta'),
	})
})

test.each(['hash mismatch', 'expiry'])(
	'refuses %s without touching source rows or Git',
	async (failure) => {
		const { env, sqlite, apply } = await fixture()
		if (failure === 'expiry') {
			vi.spyOn(Date, 'now').mockReturnValue(stage.expiresAt + 1)
		} else {
			await putStagedJson({
				kv: env.BUNDLE_ARTIFACTS_KV,
				key: stage.filesKey,
				value: { 'kody.json': '{}' },
				expirationTtl: 60,
			})
		}
		const before = dumpOwnedRows(sqlite)
		git.reconcile.mockClear()
		try {
			expect(await apply()).toMatchObject({
				outcome: 'refused',
				refusals: expect.arrayContaining([
					expect.objectContaining({
						message: expect.stringContaining('Run a fresh dry run'),
					}),
				]),
			})
			expect(dumpOwnedRows(sqlite)).toEqual(before)
			expect(git.reconcile).not.toHaveBeenCalled()
		} finally {
			vi.restoreAllMocks()
		}
	},
)
