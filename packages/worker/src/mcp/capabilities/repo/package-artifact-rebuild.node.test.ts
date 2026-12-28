import type { RoutedBuild } from '#worker/publish-offload/build-contract.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import type * as EntitySourcesModule from '#worker/repo/entity-sources.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import type * as IsolatedArtifactRebuildModule from '#worker/repo/isolated-artifact-rebuild.ts'
import { uploadedBuildPersistBatchBytes } from '#worker/publish-offload/policy.ts'

import type { advanceServingCommit } from '#worker/package-capabilities/serving-commit-advance.ts'

vi.mock('#worker/package-capabilities/serving-commit-advance.ts', async () => {
	const { advanceEntitySourceServingCommit } =
		await import('#worker/repo/entity-sources.ts')
	return {
		advanceServingCommit: (input: Parameters<typeof advanceServingCommit>[0]) =>
			advanceEntitySourceServingCommit(input.env.APP_DB, {
				id: input.sourceId,
				userId: input.userId,
				commit: input.commit,
			}),
	}
})

const mockModule = vi.hoisted(() => ({
	listPublishedPackageArtifactTargets: vi.fn(),
	stagePublishedPackageArtifactRebuild: vi.fn(),
	rebuildPublishedPackageArtifact: vi.fn(),
	createIsolatedArtifactRebuildRunner: vi.fn(),
	isPublishedPackageArtifactBuiltForCommit: vi.fn(),
	reusePublishedPackageArtifactIfUnchanged: vi.fn(),
	stageUploadedPublishBuild: vi.fn(),
	finishPublishBuild: vi.fn(),
	loadPublishedBundleArtifactsForPackageTargets: vi.fn(),
	publishedBundleArtifactForPackageTarget: vi.fn(),
}))

const advanceEntitySourceServingCommit = vi.hoisted(() =>
	vi.fn(async () => true),
)

vi.mock('#worker/repo/entity-sources.ts', async (importOriginal) => ({
	...(await importOriginal<typeof EntitySourcesModule>()),
	advanceEntitySourceServingCommit,
}))

vi.mock('#worker/repo/repo-session-rpc.ts', () => ({
	repoSessionRpc: () => ({
		listPublishedPackageArtifactTargets: (...args: Array<unknown>) =>
			mockModule.listPublishedPackageArtifactTargets(...args),
		stagePublishedPackageArtifactRebuild: (...args: Array<unknown>) =>
			mockModule.stagePublishedPackageArtifactRebuild(...args),
		rebuildPublishedPackageArtifact: (...args: Array<unknown>) =>
			mockModule.rebuildPublishedPackageArtifact(...args),
		stageUploadedPublishBuild: (...args: Array<unknown>) =>
			mockModule.stageUploadedPublishBuild(...args),
	}),
}))

vi.mock('#worker/publish-offload/store.ts', () => ({
	finishPublishBuild: (...args: Array<unknown>) =>
		mockModule.finishPublishBuild(...args),
}))

vi.mock('#worker/repo/isolated-artifact-rebuild.ts', async () => {
	const actual = await vi.importActual<typeof IsolatedArtifactRebuildModule>(
		'#worker/repo/isolated-artifact-rebuild.ts',
	)
	return {
		...actual,
		createIsolatedArtifactRebuildRunner: (...args: Array<unknown>) =>
			mockModule.createIsolatedArtifactRebuildRunner(...args),
	}
})

vi.mock('#worker/package-runtime/published-bundle-artifacts.ts', () => ({
	isPublishedPackageArtifactBuiltForCommit: (...args: Array<unknown>) =>
		mockModule.isPublishedPackageArtifactBuiltForCommit(...args),
	reusePublishedPackageArtifactIfUnchanged: (...args: Array<unknown>) =>
		mockModule.reusePublishedPackageArtifactIfUnchanged(...args),
	loadPublishedBundleArtifactsForPackageTargets: (...args: Array<unknown>) =>
		mockModule.loadPublishedBundleArtifactsForPackageTargets(...args),
	publishedBundleArtifactForPackageTarget: (...args: Array<unknown>) =>
		mockModule.publishedBundleArtifactForPackageTarget(...args),
}))

const {
	publishedPackageArtifactRebuildD1LockRetryDelaysMs,
	rebuildPublishedPackageArtifactsViaRepoSession,
} = await import('./package-artifact-rebuild.ts')

const sampleTargets = [...'abcdefghi'].map((letter, index) => ({
	kind: 'module' as const,
	artifactName: index === 0 ? '.' : `./${letter}`,
	entryPoint: `src/${letter}.ts`,
	bundleKind: 'module' as const,
}))
type Target = (typeof sampleTargets)[number]
const stagingKey = 'repo-artifact-rebuild-staging:v1:user-1:stage-1'
const isolatedEnv = {
	REPO_SESSION: {},
	BUNDLE_ARTIFACTS_KV: {
		get: async () => null,
	},
} as unknown as Env

beforeEach(() => {
	mockModule.loadPublishedBundleArtifactsForPackageTargets.mockResolvedValue(
		new Map(),
	)
	mockModule.publishedBundleArtifactForPackageTarget.mockImplementation(
		(input: {
			loadedByIdentity: Map<string, null>
			sourceId: string
			target: {
				kind: string
				artifactName?: string | null
				entryPoint: string
			}
		}) =>
			input.loadedByIdentity.get(
				`${input.sourceId}:${input.target.kind}:${input.target.artifactName ?? ''}:${input.target.entryPoint}`,
			) ?? null,
	)
})

function setup({
	targets = sampleTargets,
	run = vi.fn(async () => ({ ok: true, message: 'rebuilt' })),
	persistUploaded = vi.fn(),
	isolated = true,
	stageKey = stagingKey,
}: {
	targets?: Array<Target>
	run?: ReturnType<typeof vi.fn>
	persistUploaded?: ReturnType<typeof vi.fn>
	isolated?: boolean
	stageKey?: string | null
} = {}) {
	for (const mock of Object.values(mockModule)) mock.mockReset()
	mockModule.isPublishedPackageArtifactBuiltForCommit.mockResolvedValue(false)
	mockModule.reusePublishedPackageArtifactIfUnchanged.mockResolvedValue(false)
	mockModule.loadPublishedBundleArtifactsForPackageTargets.mockResolvedValue(
		new Map(),
	)
	mockModule.publishedBundleArtifactForPackageTarget.mockImplementation(
		(input: {
			loadedByIdentity: Map<string, null>
			sourceId: string
			target: {
				kind: string
				artifactName?: string | null
				entryPoint: string
			}
		}) =>
			input.loadedByIdentity.get(
				`${input.sourceId}:${input.target.kind}:${input.target.artifactName ?? ''}:${input.target.entryPoint}`,
			) ?? null,
	)
	mockModule.listPublishedPackageArtifactTargets.mockResolvedValue(targets)
	if (stageKey) {
		mockModule.stagePublishedPackageArtifactRebuild.mockResolvedValue({
			stagingKey: stageKey,
		})
	}
	const runner = {
		touch: vi.fn(async () => undefined),
		run,
		persistUploaded,
		discard: vi.fn(async () => undefined),
	}
	mockModule.createIsolatedArtifactRebuildRunner.mockReturnValue(
		isolated ? runner : null,
	)
	return runner
}

function rebuild(
	overrides: {
		build?: RoutedBuild
		env?: Env
		uploadedBuild?: {
			buildId: string
			communityListed: boolean
		}
		publishedCommit?: string
		force?: boolean
		signal?: AbortSignal
		targets?: Array<Target>
	} = {},
) {
	return rebuildPublishedPackageArtifactsViaRepoSession({
		env: isolatedEnv,
		rpcSessionId: 'session-1',
		sourceId: 'source-1',
		userId: ownerIdFromStored('user-1'),
		publishedCommit: 'commit-1',
		baseUrl: 'https://kody.test',
		...overrides,
	})
}

function createGate<Input, Output>(finish: (input: Input) => Output) {
	const gate = {
		inFlight: 0,
		maxInFlight: 0,
		releases: [] as Array<() => void>,
	}
	return Object.assign(gate, {
		impl: async (input: Input) => {
			gate.inFlight += 1
			gate.maxInFlight = Math.max(gate.maxInFlight, gate.inFlight)
			await new Promise<void>((resolve) => {
				gate.releases.push(() => {
					gate.inFlight -= 1
					resolve()
				})
			})
			return finish(input)
		},
		releaseAll: () => gate.releases.splice(0).forEach((release) => release()),
	})
}

const runTargets = (run: ReturnType<typeof vi.fn>) =>
	run.mock.calls.map((call) => (call[0] as { targets: Array<Target> }).targets)

test('isolated rebuild lists then stages once, chunks targets per isolate with bounded concurrency, and discards staging', async () => {
	const gate = createGate((input: { targets: Array<Target> }) => ({
		ok: true,
		message: 'rebuilt',
		results: input.targets.map((target) => ({
			ok: true,
			message: 'rebuilt',
			target,
		})),
	}))
	const run = vi.fn(gate.impl)
	const { touch, discard } = setup({ run })

	const rebuildPromise = rebuild()

	await vi.waitFor(() => {
		expect(run).toHaveBeenCalledTimes(2)
	})
	expect(gate.maxInFlight).toBe(2)
	expect(mockModule.listPublishedPackageArtifactTargets).toHaveBeenCalledTimes(
		1,
	)
	expect(mockModule.stagePublishedPackageArtifactRebuild).toHaveBeenCalledTimes(
		1,
	)
	expect(mockModule.stagePublishedPackageArtifactRebuild).toHaveBeenCalledWith(
		expect.objectContaining({
			sourceId: 'source-1',
			userId: ownerIdFromStored('user-1'),
		}),
	)
	expect(mockModule.rebuildPublishedPackageArtifact).not.toHaveBeenCalled()
	expect(touch).not.toHaveBeenCalled()
	expect(runTargets(run)).toEqual([
		sampleTargets.slice(0, 4),
		sampleTargets.slice(4, 8),
	])

	// Staging refreshes are spaced at least a second apart (KV write limit).
	const dateNow = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1_000)
	gate.releaseAll()
	await vi.waitFor(() => {
		expect(run).toHaveBeenCalledTimes(3)
	})
	dateNow.mockRestore()
	expect(touch).toHaveBeenCalledWith(stagingKey)
	expect(runTargets(run)[2]).toEqual(sampleTargets.slice(8))
	gate.releaseAll()
	await rebuildPromise

	expect(gate.maxInFlight).toBe(2)
	expect(run).toHaveBeenCalledTimes(3)
	expect(discard).toHaveBeenCalledWith(stagingKey)
})

test('isolated rebuild skips already-built or unchanged targets and does not stage when all are built', async () => {
	const builtOrUnchanged = async (input: { target: Target }) =>
		input.target.artifactName === '.' || input.target.artifactName === './c'
	for (const [check, publishedCommit] of [
		[mockModule.isPublishedPackageArtifactBuiltForCommit, 'commit-1'],
		[mockModule.reusePublishedPackageArtifactIfUnchanged, 'commit-2'],
	] as const) {
		const { run, discard } = setup({ targets: sampleTargets.slice(0, 3) })
		check.mockImplementation(builtOrUnchanged)

		await rebuild({ publishedCommit })

		expect(runTargets(run)).toEqual([[sampleTargets[1]]])
		expect(
			mockModule.stagePublishedPackageArtifactRebuild,
		).toHaveBeenCalledTimes(1)
		expect(discard).toHaveBeenCalledTimes(1)
		expect(check).toHaveBeenCalledTimes(3)
		expect(
			mockModule.loadPublishedBundleArtifactsForPackageTargets,
		).toHaveBeenCalledTimes(1)
	}

	const { run, discard } = setup()
	mockModule.isPublishedPackageArtifactBuiltForCommit.mockResolvedValue(true)

	const alreadyCurrent = await rebuild()

	expect(mockModule.listPublishedPackageArtifactTargets).toHaveBeenCalledTimes(
		1,
	)
	expect(mockModule.stagePublishedPackageArtifactRebuild).not.toHaveBeenCalled()
	expect(run).not.toHaveBeenCalled()
	expect(discard).not.toHaveBeenCalled()
	expect(alreadyCurrent).toEqual({ rebuiltTargetCount: 0 })

	// Prior-commit reuse under this tip is artifact work — count it so
	// already_published.artifacts_rebuilt stays truthful.
	const reusedTargets = sampleTargets.slice(0, 3)
	setup({ targets: reusedTargets })
	mockModule.reusePublishedPackageArtifactIfUnchanged.mockResolvedValue(true)
	expect(await rebuild({ publishedCommit: 'commit-2' })).toEqual({
		rebuiltTargetCount: 3,
	})
	expect(mockModule.stagePublishedPackageArtifactRebuild).not.toHaveBeenCalled()
})

test.each([true, false])(
	'an aborted rebuild stops filtering and reusing targets (isolated: %s)',
	async (isolated) => {
		const { run } = setup({ targets: sampleTargets, isolated })
		const controller = new AbortController()
		const reason = new Error('wave cancelled')
		mockModule.reusePublishedPackageArtifactIfUnchanged.mockImplementationOnce(
			async ({ signal }) => {
				expect(signal).toBe(controller.signal)
				controller.abort(reason)
				return true
			},
		)
		await expect(rebuild({ signal: controller.signal })).rejects.toBe(reason)
		expect(
			mockModule.isPublishedPackageArtifactBuiltForCommit,
		).toHaveBeenCalledTimes(1)
		expect(
			mockModule.reusePublishedPackageArtifactIfUnchanged,
		).toHaveBeenCalledTimes(1)
		expect(
			mockModule.stagePublishedPackageArtifactRebuild,
		).not.toHaveBeenCalled()
		expect(mockModule.rebuildPublishedPackageArtifact).not.toHaveBeenCalled()
		expect(run).not.toHaveBeenCalled()
	},
)

test('a package with many exports loads current artifacts in bounded passes, not all at once', async () => {
	// A large package (kody-factory has 150 artifact targets) used to hydrate
	// every current bundle into one isolate before checking any of them.
	const manyTargets = Array.from({ length: 150 }, (_, index) => ({
		kind: 'module' as const,
		artifactName: `./export-${index}`,
		entryPoint: `src/export-${index}.ts`,
		bundleKind: 'module' as const,
	}))
	const { run } = setup({ targets: manyTargets })
	let inFlightTargets = 0
	let maxInFlightTargets = 0
	mockModule.loadPublishedBundleArtifactsForPackageTargets.mockImplementation(
		async (input: { targets: Array<Target> }) => {
			inFlightTargets = input.targets.length
			maxInFlightTargets = Math.max(maxInFlightTargets, inFlightTargets)
			return new Map()
		},
	)
	mockModule.isPublishedPackageArtifactBuiltForCommit.mockImplementation(
		async (input: { target: Target }) => {
			expect(inFlightTargets).toBeGreaterThan(0)
			return input.target.entryPoint.endsWith('-0.ts')
		},
	)

	expect(await rebuild()).toEqual({
		rebuiltTargetCount: 149,
		remainingTargetCount: 0,
	})

	const loadCalls =
		mockModule.loadPublishedBundleArtifactsForPackageTargets.mock.calls.map(
			(call) => (call[0] as { targets: Array<Target> }).targets,
		)
	expect(maxInFlightTargets).toBeLessThanOrEqual(16)
	expect(loadCalls.flat()).toEqual(manyTargets)
	expect(
		mockModule.isPublishedPackageArtifactBuiltForCommit,
	).toHaveBeenCalledTimes(150)
	expect(runTargets(run).flat()).toEqual(manyTargets.slice(1))
})

test('force rebuilds already-built targets so already_published can repair stale same-commit artifacts', async () => {
	const { run, discard } = setup()
	mockModule.isPublishedPackageArtifactBuiltForCommit.mockResolvedValue(true)

	await rebuild({ force: true })

	expect(
		mockModule.isPublishedPackageArtifactBuiltForCommit,
	).not.toHaveBeenCalled()
	expect(
		mockModule.reusePublishedPackageArtifactIfUnchanged,
	).not.toHaveBeenCalled()
	expect(mockModule.stagePublishedPackageArtifactRebuild).toHaveBeenCalledTimes(
		1,
	)
	expect(run).toHaveBeenCalledTimes(3)
	expect(run).toHaveBeenCalledWith(
		expect.objectContaining({
			force: true,
			targets: sampleTargets.slice(0, 4),
		}),
	)
	expect(discard).toHaveBeenCalledTimes(1)
})

test('rebuild failure stops later chunks and reports succeeded versus failed for isolated and fallback paths', async () => {
	const failurePattern =
		/Failed:.+bundle b failed.+Succeeded: \{ kind "module", artifact "\.", entry "src\/a\.ts", bundle "module" \}/
	const isB = (target: Target) => target.artifactName === './b'

	const run = vi.fn(async (input: { targets: Array<Target> }) => ({
		ok: !input.targets.some(isB),
		message: input.targets.some(isB) ? 'bundle b failed' : 'rebuilt',
		results: input.targets.map((target) =>
			isB(target)
				? { ok: false, message: 'bundle b failed', target }
				: { ok: true, message: 'rebuilt', target },
		),
	}))
	const { touch, discard } = setup({ run })

	await expect(rebuild()).rejects.toThrow(failurePattern)
	expect(touch).not.toHaveBeenCalled()
	expect(runTargets(run)).toEqual([
		sampleTargets.slice(0, 4),
		sampleTargets.slice(4, 8),
	])
	expect(discard).toHaveBeenCalledWith(stagingKey)

	setup({ targets: sampleTargets.slice(0, 4), isolated: false })
	mockModule.rebuildPublishedPackageArtifact.mockImplementation(
		async (input: { target: Target }) => {
			if (isB(input.target)) throw new Error('bundle b failed')
			return { ok: true, target: input.target, kvKey: 'bundle-key' }
		},
	)

	await expect(rebuild({ env: {} as Env })).rejects.toThrow(failurePattern)
	expect(
		mockModule.rebuildPublishedPackageArtifact.mock.calls.map(
			(call) => (call[0] as { target: Target }).target,
		),
	).toEqual(sampleTargets.slice(0, 2))
})

test('falls back to per-target session rebuild when isolated runner bindings are missing', async () => {
	setup({ targets: sampleTargets.slice(0, 3), isolated: false })
	const gate = createGate(() => ({ ok: true }))
	mockModule.rebuildPublishedPackageArtifact.mockImplementation(gate.impl)

	const rebuildPromise = rebuild({ env: {} as Env })

	await vi.waitFor(() => {
		expect(mockModule.rebuildPublishedPackageArtifact).toHaveBeenCalledTimes(2)
	})
	expect(gate.maxInFlight).toBe(2)
	expect(mockModule.stagePublishedPackageArtifactRebuild).not.toHaveBeenCalled()

	gate.releaseAll()
	await vi.waitFor(() => {
		expect(mockModule.rebuildPublishedPackageArtifact).toHaveBeenCalledTimes(3)
	})
	gate.releaseAll()
	await rebuildPromise

	expect(gate.maxInFlight).toBe(2)
	expect(mockModule.rebuildPublishedPackageArtifact).toHaveBeenCalledTimes(3)
})

async function settleRebuild<T>(pending: Promise<T>) {
	// Attach before advancing timers so exhaustion rejects are not unhandled
	// while `runAllTimersAsync` flushes nested retry delays.
	const settled = pending.then(
		(value) => ({ ok: true as const, value }),
		(error: unknown) => ({ ok: false as const, error }),
	)
	await vi.runAllTimersAsync()
	const result = await settled
	if (!result.ok) throw result.error
	return result.value
}

test('retries transient platform errors during staging and target rebuild, then exhausts', async () => {
	consoleWarn.mockImplementation(() => {})
	vi.useFakeTimers()
	const codeUpdatedReset = new Error(
		'Durable Object reset because its code was updated.',
	)
	const expectOneTransientWarn = () => {
		expect(consoleWarn).toHaveBeenCalledTimes(1)
		expect(String(consoleWarn.mock.calls[0]?.[0])).toContain(
			'rebuildPublishedPackageArtifactsViaRepoSession transient platform error',
		)
	}

	try {
		const staged = setup({ targets: [sampleTargets[0]!], stageKey: null })
		mockModule.stagePublishedPackageArtifactRebuild
			.mockRejectedValueOnce(codeUpdatedReset)
			.mockResolvedValueOnce({
				stagingKey: 'repo-artifact-rebuild-staging:v1:user-1:stage-retry',
			})

		await settleRebuild(rebuild())

		expect(
			mockModule.stagePublishedPackageArtifactRebuild,
		).toHaveBeenCalledTimes(2)
		expect(staged.run).toHaveBeenCalledTimes(1)
		expect(staged.discard).toHaveBeenCalledWith(
			'repo-artifact-rebuild-staging:v1:user-1:stage-retry',
		)
		expectOneTransientWarn()

		consoleWarn.mockClear()
		const d1Run = vi
			.fn()
			.mockResolvedValueOnce({
				ok: false,
				message: 'internal error; reference = s46pgsm6st3fg81p6qumom80',
			})
			.mockResolvedValueOnce({ ok: true, message: 'rebuilt' })
		const d1 = setup({ targets: [sampleTargets[0]!], run: d1Run })

		await settleRebuild(rebuild())

		expect(d1Run).toHaveBeenCalledTimes(2)
		expect(
			mockModule.stagePublishedPackageArtifactRebuild,
		).toHaveBeenCalledTimes(2)
		expect(d1.discard).toHaveBeenCalledTimes(2)
		expectOneTransientWarn()

		consoleWarn.mockClear()
		setup({ targets: [sampleTargets[0]!], stageKey: null })
		mockModule.stagePublishedPackageArtifactRebuild.mockRejectedValue(
			codeUpdatedReset,
		)

		await expect(settleRebuild(rebuild())).rejects.toThrow(
			/could not recover after 3 transient platform error attempts/,
		)
		expect(
			mockModule.stagePublishedPackageArtifactRebuild,
		).toHaveBeenCalledTimes(3)
		expect(consoleWarn).toHaveBeenCalledTimes(3)

		// D1 long-running export uses the longer bounded backoff (KODY-AP).
		consoleWarn.mockClear()
		const exportError = new Error(
			'D1_ERROR: Currently processing a long-running export.',
			{ cause: new Error('Currently processing a long-running export.') },
		)
		setup({ targets: [sampleTargets[0]!], stageKey: null })
		mockModule.stagePublishedPackageArtifactRebuild.mockRejectedValue(
			exportError,
		)
		await expect(settleRebuild(rebuild())).rejects.toSatisfy(
			(error: unknown) => {
				expect(error).toBeInstanceOf(Error)
				expect(String(error)).toMatch(
					new RegExp(
						`could not recover after ${publishedPackageArtifactRebuildD1LockRetryDelaysMs.length + 1} transient platform error attempts`,
					),
				)
				// Exhaustion preserves the rebuild-failure wrapper as cause so
				// exact D1 platform sentences remain walkable for toApiError.
				expect(error).toMatchObject({
					cause: expect.objectContaining({ cause: exportError }),
				})
				return true
			},
		)
		expect(
			mockModule.stagePublishedPackageArtifactRebuild,
		).toHaveBeenCalledTimes(
			publishedPackageArtifactRebuildD1LockRetryDelaysMs.length + 1,
		)
		expect(consoleWarn).toHaveBeenCalledTimes(
			publishedPackageArtifactRebuildD1LockRetryDelaysMs.length + 1,
		)
		const firstWarn = JSON.parse(String(consoleWarn.mock.calls[0]?.[0]))
		expect(firstWarn).toMatchObject({
			attempt: 1,
			nextDelayMs: publishedPackageArtifactRebuildD1LockRetryDelaysMs[0],
		})
	} finally {
		vi.useRealTimers()
	}
})

test('does not retry non-transient rebuild failures', async () => {
	setup({ targets: [sampleTargets[0]!], stageKey: null })
	mockModule.stagePublishedPackageArtifactRebuild.mockRejectedValue(
		new Error('staging kv unavailable'),
	)

	await expect(rebuild()).rejects.toThrow(/bundle artifact rebuild failed/i)
	expect(mockModule.stagePublishedPackageArtifactRebuild).toHaveBeenCalledTimes(
		1,
	)

	// Memory/CPU isolate resets during staging retry once on a fresh post-reset
	// DO stub (to clear residual heap pressure from publishFromExternalRef),
	// then fail closed as a UserCodeError without entering the transient
	// platform-error retry loop.
	const { UserCodeError, isUserCodeError } =
		await import('#worker/user-code-error.ts')
	const { filterUserCodeErrorSentryEvent } =
		await import('#worker/sentry-options.ts')
	const { publishComputeLimitMessage } =
		await import('#worker/repo/isolated-runner-limit-message.ts')
	const memoryReset = new Error(
		"Durable Object's isolate exceeded its memory limit and was reset.",
	)
	const recovered = setup({ targets: [sampleTargets[0]!], stageKey: null })
	mockModule.stagePublishedPackageArtifactRebuild
		.mockRejectedValueOnce(memoryReset)
		.mockResolvedValueOnce({
			stagingKey: 'repo-artifact-rebuild-staging:v1:user-1:clean-isolate',
		})
	await rebuild()
	expect(mockModule.stagePublishedPackageArtifactRebuild).toHaveBeenCalledTimes(
		2,
	)
	expect(recovered.run).toHaveBeenCalledTimes(1)
	expect(consoleWarn).not.toHaveBeenCalled()

	setup({ targets: [sampleTargets[0]!], stageKey: null })
	mockModule.stagePublishedPackageArtifactRebuild.mockRejectedValue(memoryReset)
	await expect(rebuild()).rejects.toSatisfy((error: unknown) => {
		expect(error).toBeInstanceOf(UserCodeError)
		expect(isUserCodeError(error)).toBe(true)
		expect(String(error)).toContain(publishComputeLimitMessage('staging'))
		expect(String(error)).not.toContain(
			'Re-run the publish capability to repair artifacts.',
		)
		expect(
			filterUserCodeErrorSentryEvent(
				{ type: undefined },
				{ originalException: error },
			),
		).toBeNull()
		return true
	})
	expect(mockModule.stagePublishedPackageArtifactRebuild).toHaveBeenCalledTimes(
		2,
	)
	expect(consoleWarn).not.toHaveBeenCalled()

	const run = vi.fn().mockResolvedValue({
		ok: false,
		message: 'No matching default export for import "default"',
	})
	setup({ targets: [sampleTargets[0]!], run })

	await expect(rebuild()).rejects.toThrow(/bundle artifact rebuild failed/i)
	expect(run).toHaveBeenCalledTimes(1)
	expect(mockModule.stagePublishedPackageArtifactRebuild).toHaveBeenCalledTimes(
		1,
	)
})

test('undeclared bare-import rebuild failures rehydrate as UserCodeError; declared stay platform Errors', async () => {
	const { isUserCodeError, UserCodeError } =
		await import('#worker/user-code-error.ts')
	const undeclaredMessage =
		'Saved package module "src/a.ts" bundle still contains unresolved bare package imports after bundling (bundle.js: "remix/data-schema"). Declare supported runtime dependencies in package.json and ensure checks/publish can resolve them before execution.'

	const callerRun = vi.fn(async (input: { targets: Array<Target> }) => ({
		ok: false,
		message: undeclaredMessage,
		results: input.targets.map((target) => ({
			ok: false,
			message: undeclaredMessage,
			callerFailure: true,
			target,
		})),
	}))
	setup({ targets: [sampleTargets[0]!], run: callerRun })
	await expect(rebuild()).rejects.toSatisfy((error: unknown) => {
		expect(error).toBeInstanceOf(UserCodeError)
		expect(isUserCodeError(error)).toBe(true)
		expect(String(error)).toMatch(/unresolved bare package imports/)
		return true
	})

	const platformRun = vi.fn(async (input: { targets: Array<Target> }) => ({
		ok: false,
		message: undeclaredMessage,
		results: input.targets.map((target) => ({
			ok: false,
			message: undeclaredMessage,
			target,
		})),
	}))
	setup({ targets: [sampleTargets[0]!], run: platformRun })
	await expect(rebuild()).rejects.toSatisfy((error: unknown) => {
		expect(error).toBeInstanceOf(Error)
		expect(error).not.toBeInstanceOf(UserCodeError)
		expect(isUserCodeError(error)).toBe(false)
		return true
	})
})

test('mixed caller and platform rebuild failures keep a platform cause for Sentry', async () => {
	const { isUserCodeError, UserCodeError } =
		await import('#worker/user-code-error.ts')
	const callerMessage =
		'Saved package module "src/a.ts" bundle still contains unresolved bare package imports after bundling (bundle.js: "remix/data-schema").'
	const platformMessage = 'KV PUT failed: 500 Internal Server Error'
	const run = vi.fn(async (input: { targets: Array<Target> }) => ({
		ok: false,
		message: 'mixed failures',
		results: input.targets.map((target, index) =>
			index === 0
				? {
						ok: false,
						message: callerMessage,
						callerFailure: true,
						target,
					}
				: {
						ok: false,
						message: platformMessage,
						target,
					},
		),
	}))
	setup({ targets: sampleTargets.slice(0, 2), run })
	await expect(rebuild()).rejects.toSatisfy((error: unknown) => {
		expect(error).toBeInstanceOf(Error)
		expect(error).not.toBeInstanceOf(UserCodeError)
		expect(isUserCodeError(error)).toBe(false)
		expect((error as Error).cause).toBeInstanceOf(Error)
		expect((error as Error).cause).not.toBeInstanceOf(UserCodeError)
		expect(String((error as Error).cause)).toContain(platformMessage)
		return true
	})
})

test('an isolate reset with several builds retries them in smaller chunks instead of failing them all', async () => {
	const run = vi.fn(async (input: { targets: Array<Target> }) =>
		input.targets.length > 1
			? {
					ok: false,
					message: 'isolate limit',
					retrySmallerBatch: true,
					results: input.targets.map((target) => ({
						ok: false,
						message: 'isolate limit',
						target,
					})),
				}
			: {
					ok: true,
					message: 'rebuilt',
					results: input.targets.map((target) => ({
						ok: true,
						message: 'rebuilt',
						target,
					})),
				},
	)
	setup({ targets: sampleTargets.slice(0, 4), run })

	await expect(rebuild()).resolves.toMatchObject({ rebuiltTargetCount: 4 })
	expect(runTargets(run)).toEqual([
		sampleTargets.slice(0, 4),
		sampleTargets.slice(0, 2),
		[sampleTargets[0]],
		[sampleTargets[1]],
		sampleTargets.slice(2, 4),
		[sampleTargets[2]],
		[sampleTargets[3]],
	])
})

test('a build over the limits on its own states the cause, the targets, and the guidance once, as a caller error', async () => {
	const { isUserCodeError } = await import('#worker/user-code-error.ts')
	const { isolatedRunnerResourceLimitAdvice, publishOutsideCloudAdvice } =
		await import('#worker/repo/isolated-runner-limit-message.ts')
	const limitMessage = `The build exceeded the isolated rebuild runner's memory or CPU limits even on its own. ${isolatedRunnerResourceLimitAdvice()} ${publishOutsideCloudAdvice()}`
	const sameBuild = [
		sampleTargets[0]!,
		{ ...sampleTargets[0]!, kind: 'job' as const, artifactName: 'daily' },
	] as Array<Target>
	const run = vi.fn(async (input: { targets: Array<Target> }) => ({
		ok: false,
		message: limitMessage,
		results: input.targets.map((target) => ({
			ok: false,
			message: limitMessage,
			target,
		})),
	}))
	setup({ targets: sameBuild, run })

	const error = await rebuild().catch((caught: unknown) => caught)
	expect(isUserCodeError(error)).toBe(true)
	const message = String((error as Error).message)
	const count = (text: string) => message.split(text).length - 1
	expect(
		count("This package is near Kody cloud's build CPU or memory limit."),
	).toBe(1)
	expect(count('guide:heavy_work_offload')).toBe(1)
	expect(count('entry "src/a.ts"')).toBe(2)
	expect(message).toContain(
		'Failed: { kind "module", artifact ".", entry "src/a.ts", bundle "module" }, { kind "job", artifact "daily", entry "src/a.ts", bundle "module" }: The build exceeded',
	)
	expect(message).not.toContain('Re-run the publish capability')
	// The cause leads, so a capped message keeps it ahead of succeeded targets.
	expect(message.indexOf('Failed:')).toBeLessThan(message.indexOf('Succeeded:'))
	expect(run).toHaveBeenCalledTimes(1)
})

test('optional targets skip listing and only rebuild the supplied set', async () => {
	const selected = sampleTargets.slice(0, 2)
	const run = vi.fn(async (input: { targets: Array<Target> }) => ({
		ok: true,
		message: 'rebuilt',
		results: input.targets.map((target) => ({
			ok: true,
			message: 'rebuilt',
			target,
		})),
	}))
	setup({ run })
	await rebuild({ targets: selected })
	expect(mockModule.listPublishedPackageArtifactTargets).not.toHaveBeenCalled()
	expect(runTargets(run).flat()).toEqual(selected)
})

const uploadedBuild = {
	buildId: 'pb_0123456789abcdef01234567',
	communityListed: false,
}

test('an uploaded build that fails verification throws and never advances serving_commit', async () => {
	const persistUploaded = vi.fn()
	setup({ persistUploaded })
	mockModule.stageUploadedPublishBuild.mockResolvedValueOnce({
		ok: false,
		message: 'The build manifest does not match the pushed commit.',
	})
	await expect(rebuild({ uploadedBuild })).rejects.toThrow(
		/does not match the pushed commit/,
	)
	expect(persistUploaded).not.toHaveBeenCalled()
	expect(mockModule.finishPublishBuild).not.toHaveBeenCalled()
	expect(advanceEntitySourceServingCommit).not.toHaveBeenCalled()
	expect(mockModule.listPublishedPackageArtifactTargets).not.toHaveBeenCalled()
})

/** Shaped like a large forked package: many exports, each a callable and an importable target. */
const manyExportTargets = Array.from({ length: 59 }, (_, index) =>
	(['module', 'importable-module'] as const).map((kind) => ({
		kind,
		bundleKind: kind,
		artifactName: `./export-${index}`,
		entryPoint: `src/exports/export-${index}.ts`,
	})),
).flat()
type ManyExportTarget = (typeof manyExportTargets)[number]

function stageManyExports() {
	mockModule.stageUploadedPublishBuild.mockResolvedValue({
		ok: true,
		stagingKey,
		targets: manyExportTargets.map((target) => ({
			target,
			uploadedBytes: 80_000,
		})),
	})
}

function storedResults(targets: Array<ManyExportTarget>) {
	return targets.map((target) => ({
		ok: true,
		message: 'stored',
		kvKey: `kv:${target.entryPoint}`,
		target,
	}))
}

test('an uploaded build does not hide a platform failure behind an earlier caller failure in the same wave', async () => {
	const targets = manyExportTargets.slice(0, 2)
	const platformError = new Error('KV unavailable')
	const message =
		'Publish build rejected: Package "library" does not define export "./missing".'
	const persistUploaded = vi
		.fn()
		.mockResolvedValueOnce({
			ok: false,
			message,
			results: [
				{
					ok: false,
					message,
					target: targets[0],
					callerFailure: true,
					uploadRejection: 'missing export',
				},
			],
		})
		.mockRejectedValueOnce(platformError)
	setup({ persistUploaded })
	mockModule.stageUploadedPublishBuild.mockResolvedValueOnce({
		ok: true,
		stagingKey,
		targets: targets.map((target) => ({
			target,
			uploadedBytes: uploadedBuildPersistBatchBytes,
		})),
	})
	await expect(rebuild({ uploadedBuild })).rejects.toBe(platformError)
	expect(persistUploaded).toHaveBeenCalledTimes(2)
	expect(mockModule.finishPublishBuild).not.toHaveBeenCalled()
	expect(advanceEntitySourceServingCommit).not.toHaveBeenCalled()
})

test('an uploaded build is stored in bounded batches and serves only after every batch', async () => {
	const { uploadedBuildPersistMaxBuildsPerBatch } =
		await import('#worker/repo/isolated-artifact-rebuild.ts')
	const persistUploaded = vi.fn(
		async (
			input: { targets: Array<ManyExportTarget> },
			_limitMessage: string | ((kind: 'memory' | 'cpu') => string),
		) => {
			// Nothing serves and the build stays sealed while batches run.
			expect(advanceEntitySourceServingCommit).not.toHaveBeenCalled()
			expect(mockModule.finishPublishBuild).not.toHaveBeenCalled()
			return {
				ok: true,
				message: 'stored',
				results: storedResults(input.targets),
			}
		},
	)
	const { discard } = setup({ persistUploaded })
	stageManyExports()

	await expect(rebuild({ uploadedBuild })).resolves.toEqual({
		rebuiltTargetCount: manyExportTargets.length,
	})

	const batches = persistUploaded.mock.calls.map((call) => call[0].targets)
	// Per-invocation work is bounded by the batch size, not by the package.
	for (const batch of batches) {
		expect(batch.length).toBeLessThanOrEqual(
			uploadedBuildPersistMaxBuildsPerBatch,
		)
	}
	expect(batches).toHaveLength(
		Math.ceil(manyExportTargets.length / uploadedBuildPersistMaxBuildsPerBatch),
	)
	expect(batches.flat()).toEqual(manyExportTargets)
	expect(persistUploaded.mock.calls[0]?.[0]).toMatchObject({
		stagingKey,
		buildId: uploadedBuild.buildId,
		publishedCommit: 'commit-1',
	})
	const limitMessage = persistUploaded.mock.calls[0]?.[1]
	expect(typeof limitMessage).toBe('function')
	if (typeof limitMessage === 'function') {
		expect(limitMessage('memory')).toContain(
			'Kody ran out of memory while storing this uploaded build',
		)
		expect(limitMessage('cpu')).toContain(
			'Kody ran out of CPU time while storing this uploaded build',
		)
	}
	expect(mockModule.finishPublishBuild).toHaveBeenCalledWith(
		expect.objectContaining({
			buildId: uploadedBuild.buildId,
			status: 'committed',
		}),
	)
	expect(advanceEntitySourceServingCommit).toHaveBeenCalledTimes(1)
	expect(discard).toHaveBeenCalledWith(stagingKey)
	expect(mockModule.rebuildPublishedPackageArtifact).not.toHaveBeenCalled()
})

test('large uploaded targets start in smaller batches and linked bytes can split them further', async () => {
	const targets = manyExportTargets.slice(0, 11)
	const uploadedBytes = Math.round(1.7 * 1024 * 1024)
	const linkedBytes = 512 * 1024
	const persisted: Array<ManyExportTarget> = []
	const persistUploaded = vi.fn(
		async ({ targets }: { targets: Array<ManyExportTarget> }) => {
			expect(targets.length * uploadedBytes).toBeLessThanOrEqual(
				uploadedBuildPersistBatchBytes,
			)
			if (
				targets.length * (uploadedBytes + linkedBytes) >
				uploadedBuildPersistBatchBytes
			) {
				return {
					ok: false,
					message: 'split',
					results: [],
					retrySmallerBatch: true,
				}
			}
			persisted.push(...targets)
			return { ok: true, message: 'stored', results: storedResults(targets) }
		},
	)
	setup({ persistUploaded })
	mockModule.stageUploadedPublishBuild.mockResolvedValueOnce({
		ok: true,
		stagingKey,
		targets: targets.map((target) => ({ target, uploadedBytes })),
	})

	await expect(rebuild({ uploadedBuild })).resolves.toEqual({
		rebuiltTargetCount: targets.length,
	})
	expect(
		persistUploaded.mock.calls.map(([input]) => input.targets.length),
	).toContain(3)
	expect(persisted).toHaveLength(targets.length)
	expect(persisted).toEqual(expect.arrayContaining(targets))
	expect(advanceEntitySourceServingCommit).toHaveBeenCalledTimes(1)
})

test('concurrent split batches share a staging refresh without hitting the KV write limit', async () => {
	const targets = manyExportTargets.slice(0, 7)
	let now = 0
	let lastWrite = 0
	const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
	const persisted: Array<ManyExportTarget> = []
	const persistUploaded = vi.fn(
		async ({ targets }: { targets: Array<ManyExportTarget> }) => {
			now = 1_000
			if (targets.length === 3) {
				return {
					ok: false,
					message: 'split',
					results: [],
					retrySmallerBatch: true,
				}
			}
			persisted.push(...targets)
			return { ok: true, message: 'stored', results: storedResults(targets) }
		},
	)
	const { touch } = setup({ persistUploaded })
	touch.mockImplementation(async () => {
		if (now - lastWrite < 1_000) throw new Error('KV PUT failed: 429')
		lastWrite = now
	})
	mockModule.stageUploadedPublishBuild.mockResolvedValueOnce({
		ok: true,
		stagingKey,
		targets: targets.map((target) => ({
			target,
			uploadedBytes: Math.round(1.7 * 1024 * 1024),
		})),
	})

	try {
		await expect(rebuild({ uploadedBuild })).resolves.toEqual({
			rebuiltTargetCount: targets.length,
		})
		expect(persisted).toHaveLength(targets.length)
		expect(persisted).toEqual(expect.arrayContaining(targets))
		expect(touch).toHaveBeenCalledExactlyOnceWith(stagingKey)
		expect(advanceEntitySourceServingCommit).toHaveBeenCalledTimes(1)
	} finally {
		clock.mockRestore()
	}
})

test('an upload above the batch byte budget is tried in its own isolate', async () => {
	const targets = manyExportTargets.slice(0, 3)
	const persistUploaded = vi.fn(
		async ({ targets }: { targets: Array<ManyExportTarget> }) => ({
			ok: true,
			message: 'stored',
			results: storedResults(targets),
		}),
	)
	setup({ persistUploaded })
	mockModule.stageUploadedPublishBuild.mockResolvedValueOnce({
		ok: true,
		stagingKey,
		targets: targets.map((target, index) => ({
			target,
			uploadedBytes: index === 1 ? uploadedBuildPersistBatchBytes + 1 : 80_000,
		})),
	})

	await expect(rebuild({ uploadedBuild })).resolves.toEqual({
		rebuiltTargetCount: targets.length,
	})
	expect(persistUploaded.mock.calls.map(([input]) => input.targets)).toEqual(
		targets.map((target) => [target]),
	)
})

test('a failed uploaded-build batch keeps the commit off serving, and a replacement upload rewrites all batches', async () => {
	const stored = new Map<string, string>()
	let failOnCall: number | null = 3
	const persistUploaded = vi.fn(
		async (input: { buildId: string; targets: Array<ManyExportTarget> }) => {
			if (persistUploaded.mock.calls.length === failOnCall) {
				const message = 'Writing uploaded artifacts failed: KV unavailable'
				return {
					ok: false,
					message,
					results: input.targets.map((target) => ({
						ok: false,
						message,
						target,
					})),
				}
			}
			for (const target of input.targets)
				stored.set(JSON.stringify(target), input.buildId)
			return {
				ok: true,
				message: 'stored',
				results: storedResults(input.targets),
			}
		},
	)
	setup({ persistUploaded })
	stageManyExports()

	await expect(rebuild({ uploadedBuild })).rejects.toThrow(
		'Writing uploaded artifacts failed: KV unavailable',
	)
	// The failed wave settles, and no later wave starts.
	expect(persistUploaded).toHaveBeenCalledTimes(4)
	expect(mockModule.finishPublishBuild).not.toHaveBeenCalled()
	expect(advanceEntitySourceServingCommit).not.toHaveBeenCalled()
	expect(stored.size).toBeGreaterThan(0)
	expect(stored.size).toBeLessThan(manyExportTargets.length)
	mockModule.isPublishedPackageArtifactBuiltForCommit.mockImplementation(
		async ({ target }: { target: ManyExportTarget }) =>
			stored.has(JSON.stringify(target)),
	)
	failOnCall = null
	await expect(
		rebuild({ uploadedBuild: { ...uploadedBuild, buildId: 'replacement' } }),
	).resolves.toEqual({
		rebuiltTargetCount: manyExportTargets.length,
	})
	expect(stored.size).toBe(manyExportTargets.length)
	expect(new Set(stored.values())).toEqual(new Set(['replacement']))
	expect(mockModule.finishPublishBuild).toHaveBeenCalledTimes(1)
	expect(advanceEntitySourceServingCommit).toHaveBeenCalledTimes(1)
})

test('uploaded builds never reuse executables by commit alone', async () => {
	const persistUploaded = vi.fn(
		async (input: { targets: Array<ManyExportTarget> }) => ({
			ok: true,
			message: 'stored',
			results: storedResults(input.targets),
		}),
	)
	const { discard } = setup({ persistUploaded })
	stageManyExports()
	mockModule.isPublishedPackageArtifactBuiltForCommit.mockResolvedValue(true)

	await expect(rebuild({ uploadedBuild })).resolves.toEqual({
		rebuiltTargetCount: manyExportTargets.length,
	})
	expect(
		persistUploaded.mock.calls.flatMap(([input]) => input.targets),
	).toEqual(manyExportTargets)
	expect(
		mockModule.isPublishedPackageArtifactBuiltForCommit,
	).not.toHaveBeenCalled()
	expect(discard).toHaveBeenCalledWith(stagingKey)
	expect(mockModule.finishPublishBuild).toHaveBeenCalledWith(
		expect.objectContaining({
			buildId: uploadedBuild.buildId,
			status: 'committed',
		}),
	)
	expect(advanceEntitySourceServingCommit).toHaveBeenCalledTimes(1)
})

for (const builder of ['cloud', 'context', 'provider'] as const) {
	test(
		builder +
			' verifies every planned artifact before advancing the serving version',
		async () => {
			const { targetDigest } =
				await import('#worker/publish-offload/build-contract.ts')
			const build = {
				builder,
				buildId: uploadedBuild.buildId,
				commit: 'commit-1',
				packageId: 'pkg',
				version: 1 as const,
				assetDirectory: null,
				targetsSha256: await targetDigest(sampleTargets),
			}
			const options = {
				build,
				...(builder === 'cloud' ? {} : { uploadedBuild }),
			}
			const execute = vi.fn(
				async ({ targets }: { targets: Array<Target> }) => ({
					ok: true,
					message: 'ok',
					results: targets.map((target) => ({
						target,
						ok: true,
						kvKey: 'artifact',
						message: 'ok',
					})),
				}),
			)
			const { discard } = setup({ run: execute, persistUploaded: execute })
			mockModule.stageUploadedPublishBuild.mockResolvedValue({
				ok: true,
				stagingKey,
				targets: sampleTargets.map((target) => ({ target, uploadedBytes: 10 })),
			})
			advanceEntitySourceServingCommit.mockClear()
			await expect(
				rebuild({
					...options,
					build: { ...build, targetsSha256: '0'.repeat(64) },
				}),
			).rejects.toThrow(/targets changed/)
			expect(execute).not.toHaveBeenCalled()
			execute.mockResolvedValueOnce({
				ok: true,
				message: 'incomplete',
				results: [],
			})
			await expect(rebuild(options)).rejects.toThrow(/every requested artifact/)
			expect(discard).toHaveBeenCalledWith(stagingKey)
			expect(advanceEntitySourceServingCommit).not.toHaveBeenCalled()
			expect(mockModule.finishPublishBuild).not.toHaveBeenCalled()
			await expect(rebuild(options)).resolves.toMatchObject({
				rebuiltTargetCount: sampleTargets.length,
			})
			expect(advanceEntitySourceServingCommit).toHaveBeenCalledTimes(1)
			expect(mockModule.finishPublishBuild).toHaveBeenCalledTimes(
				builder === 'cloud' ? 0 : 1,
			)
		},
	)
}

test('a cloud retry rebuilds previously uploaded code and reuses only verified cloud output', async () => {
	const { targetDigest } =
		await import('#worker/publish-offload/build-contract.ts')
	const targets = sampleTargets.slice(0, 2)
	const build = {
		builder: 'cloud' as const,
		buildId: 'cloud-attempt',
		commit: 'commit-1',
		packageId: 'pkg',
		version: 1 as const,
		assetDirectory: null,
		targetsSha256: await targetDigest(targets),
	}
	const run = vi.fn(async (input: { targets: Array<Target> }) => ({
		ok: true,
		message: 'stored',
		results: input.targets.map((target) => ({
			ok: true,
			kvKey: 'key',
			target,
			message: 'ok',
		})),
	}))
	setup({ run, targets })
	mockModule.publishedBundleArtifactForPackageTarget
		.mockReturnValueOnce({ row: { builtIn: 'provider' } })
		.mockReturnValueOnce({ row: { builtIn: 'cloud' } })
	mockModule.isPublishedPackageArtifactBuiltForCommit.mockResolvedValue(true)
	await expect(rebuild({ build, publishedCommit: 'other' })).rejects.toThrow(
		/identity changed/,
	)
	await expect(rebuild({ build })).resolves.toMatchObject({
		rebuiltTargetCount: 1,
	})
	expect(run).toHaveBeenCalledWith(
		expect.objectContaining({ targets: [targets[0]], force: true }),
	)
})
