import type { StagedCredentialImport } from '#worker/package-runtime/module-graph-workspace.ts'
import type { StagedTransferPackageRef } from '#worker/package-runtime/staged-transfer-packages.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { chunkArray } from '@kody-internal/shared/chunk.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { publishedPackageArtifactBuildKey } from '#worker/package-runtime/package-artifact-targets.ts'
import type { PublishedPackageArtifactBuildTarget } from '#worker/package-runtime/published-bundle-artifacts.ts'
import { uploadedBuildPersistBatchBytes } from '#worker/publish-offload/policy.ts'
import type { UploadedPublishBuildTarget } from '#worker/publish-offload/types.ts'
import { throwawayIsolateResourceLimitKind } from '#worker/sentry-options.ts'
import {
	deleteStagedValue,
	putStagedJson,
	touchStagedValue,
} from './chunked-kv-staging.ts'
import type { EntitySourceRow } from './types.ts'
import {
	isolatedRebuildRunnerLimitMessage,
	isolatedReuseScanLimitMessage,
	isolatedRunnerResourceLimitAdvice,
	publishOutsideCloudAdvice,
	type IsolateResourceLimitKind,
} from './isolated-runner-limit-message.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

/**
 * Run cloud artifact rebuilds and uploaded-build persistence in fresh
 * `REPO_SESSION` isolates so the publish session does not hold their peak
 * memory. Rebuild batches bundle targets; upload batches verify and link
 * already-built modules.
 *
 * The session stages workspace files in KV and passes the key to each batch.
 * The orchestrator can refresh the staging TTL between waves.
 */

export const isolatedArtifactRebuildStagingKeyPrefix =
	'repo-artifact-rebuild-staging:v1:'
const stagingTtlSeconds = 15 * 60
/**
 * Artifact targets rebuilt per throwaway isolate. Matches check-phase bundle
 * chunking: small enough to stay far from the isolate memory limit, large
 * enough to keep cold-boot fan-out modest for typical packages.
 */
export const isolatedArtifactRebuildChunkSize = 4
/**
 * Max throwaway isolates running rebuild chunks at once. Chunk size bounds
 * work *inside* one isolate; this bounds how many of those isolates a single
 * publish may start together.
 */
export const isolatedArtifactRebuildChunkConcurrency = 2

/**
 * Limit per-build I/O fan-out even when every upload in a batch is small.
 */
export const uploadedBuildPersistMaxBuildsPerBatch = 8

/**
 * Targets one throwaway isolate compares with the published commit. Each one
 * loads its whole current artifact, which is megabytes for an app bundle.
 */
export const isolatedArtifactReuseScanChunkSize = 16

export type IsolatedArtifactRebuildRequest = {
	stagingKey: string
	sourceId: string
	userId: OwnerId
	publishedCommit: string
	targets: Array<PublishedPackageArtifactBuildTarget>
	baseUrl?: string
	/**
	 * Rebuild even when a same-commit artifact already exists. Used when
	 * already_published rewrote a mismatched snapshot. Missing-snapshot
	 * finalize races do not force: live artifacts stay and skip if they
	 * already match this commit.
	 */
	force?: boolean
}

/**
 * One `packageCheck` chunk: build `targets` from staged files the way the
 * rebuild does, without a published commit and without saving anything.
 */
export type IsolatedArtifactBuildCheckRequest = {
	stagingKey: string
	userId: OwnerId
	baseUrl: string
	/** The saved package's id, when the checked package was published before. */
	rootPackageId?: string
	saveStagedBundles?: true
	stagingTtlSeconds?: number
	stagedBundleScope?: string
	verifyCredentialImports?: true
	/** Co-moving transfer packages to resolve from their staged releases. */
	stagedPackages?: Array<StagedTransferPackageRef>
	targets: Array<PublishedPackageArtifactBuildTarget>
}

/**
 * `packageCheck`'s unchanged-artifact scan: which of `targets` the publish
 * rebuild would copy from the current artifact instead of building. It loads
 * every current artifact, the published snapshot, and parses both trees, so
 * it runs in a throwaway isolate, never in the shared request isolate.
 */
export type IsolatedArtifactReuseScanRequest = {
	stagingKey: string
	userId: OwnerId
	source: Pick<EntitySourceRow, 'id' | 'manifest_path' | 'source_root'>
	targets: Array<PublishedPackageArtifactBuildTarget>
}

/** One batch of an uploaded build's commit step; see persist-uploaded.ts. */
export type IsolatedUploadedBuildPersistRequest = {
	stagingKey: string
	buildId: string
	sourceId: string
	userId: OwnerId
	publishedCommit: string
	baseUrl: string
	targets: Array<PublishedPackageArtifactBuildTarget>
}

export type IsolatedArtifactReuseScanOutcome =
	| { ok: true; reusableIndexes: Array<number> }
	| { ok: false; message: string }

/**
 * Staged snapshots are user-owned content, so the staging key is namespaced
 * by `userId` and the consuming Durable Object verifies the key belongs to
 * the requesting user before reading it.
 */
export function isolatedArtifactRebuildStagingKeyForUser(userId: string) {
	return `${isolatedArtifactRebuildStagingKeyPrefix}${userId}:${crypto.randomUUID()}`
}

export function isolatedArtifactRebuildStagingKeyBelongsToUser(input: {
	stagingKey: string
	userId: string
}) {
	return input.stagingKey.startsWith(
		`${isolatedArtifactRebuildStagingKeyPrefix}${input.userId}:`,
	)
}

export type IsolatedArtifactRebuildTargetResult = {
	ok: boolean
	message: string
	/**
	 * True when the failure is a caller-fixable package mistake (for example
	 * undeclared bare imports). Orchestrators rehydrate as UserCodeError so
	 * Sentry drops the event after the DO serializes the error to a string.
	 */
	callerFailure?: boolean
	uploadRejection?: string
	retryableStagedWrite?: true
	unverifiedCredentialPackages?: Array<string>
	skipped?: boolean
	kvKey?: string | null
	/** Evidence-only checks return their observed graphs without saving bundles. */
	credentialImportGraphs?: Array<Array<StagedCredentialImport>>
	stagedBundle?: {
		key: string
		sha256: string
		/** Live resolutions only; composed artifacts retain their own snapshots. */
		dependencyPins: Array<{
			sourceId: string
			publishedCommit: string
			packageName?: string
			transitive?: true
		}>
		credentialImportGraphs?: Array<Array<StagedCredentialImport>>
	}
	target: PublishedPackageArtifactBuildTarget
}

export type IsolatedArtifactRebuildOutcome = {
	ok: boolean
	message: string
	results: Array<IsolatedArtifactRebuildTargetResult>
	retrySmallerBatch?: true
}

export type ArtifactChunkObserver = (
	targets: ReadonlyArray<PublishedPackageArtifactBuildTarget>,
	outcome: IsolatedArtifactRebuildOutcome | null,
) => Promise<void>

type IsolatedArtifactRebuildStub = {
	runIsolatedArtifactRebuild(
		input: IsolatedArtifactRebuildRequest,
	): Promise<IsolatedArtifactRebuildOutcome>
	runIsolatedArtifactBuildCheck(
		input: IsolatedArtifactBuildCheckRequest,
	): Promise<IsolatedArtifactRebuildOutcome>
	runIsolatedArtifactReuseScan(
		input: IsolatedArtifactReuseScanRequest,
	): Promise<IsolatedArtifactReuseScanOutcome>
	runIsolatedUploadedBuildPersist(
		input: IsolatedUploadedBuildPersistRequest,
	): Promise<IsolatedArtifactRebuildOutcome>
}

export type IsolatedArtifactRebuildRunner = {
	/**
	 * Re-put the existing staging payload so its TTL resets. Call between
	 * rebuild chunks so multi-target publishes do not expire mid-fan-out.
	 */
	touch(stagingKey: string, stagingTtlSeconds?: number): Promise<void>
	run(
		request: IsolatedArtifactRebuildRequest,
	): Promise<IsolatedArtifactRebuildOutcome>
	/**
	 * Store one batch of an uploaded build. `limitMessage` is the result
	 * message when the batch still hits the isolate limits on its own.
	 */
	persistUploaded(
		request: IsolatedUploadedBuildPersistRequest,
		limitMessage: string | ((kind: IsolateResourceLimitKind) => string),
	): Promise<IsolatedArtifactRebuildOutcome>
	/** Stage `sourceFiles` for {@link buildCheck}; returns the staging key. */
	stage(input: {
		userId: OwnerId
		sourceFiles: Record<string, string>
		stagingTtlSeconds?: number
	}): Promise<string>
	buildCheck(
		request: IsolatedArtifactBuildCheckRequest,
	): Promise<IsolatedArtifactRebuildOutcome>
	/** The staged targets publish would copy instead of building. */
	reuseScan(
		request: IsolatedArtifactReuseScanRequest,
		refreshStaging: () => Promise<void>,
	): Promise<IsolatedArtifactReuseScanOutcome>
	discard(stagingKey: string): Promise<void>
}

/**
 * Returns a runner when the env carries the bindings the offload needs;
 * callers fall back to per-target session rebuild otherwise (unit tests and
 * minimal envs).
 */
export function createIsolatedArtifactRebuildRunner(
	env: Env | undefined,
): IsolatedArtifactRebuildRunner | null {
	const namespace = (
		env as (Env & { REPO_SESSION?: DurableObjectNamespace }) | undefined
	)?.REPO_SESSION
	const stagingKv = (
		env as (Env & { BUNDLE_ARTIFACTS_KV?: KVNamespace }) | undefined
	)?.BUNDLE_ARTIFACTS_KV
	if (!namespace || !stagingKv) return null
	function throwawayStub(userId: OwnerId) {
		// A fresh, user-namespaced id per call puts every heavy step in its own
		// isolate. The instance never touches its Durable Object storage, so
		// nothing persists for the random name.
		return namespace!.get(
			namespace!.idFromName(
				`isolated-artifact-rebuild-${userId}-${crypto.randomUUID()}`,
			),
		) as unknown as IsolatedArtifactRebuildStub
	}
	async function runInThrowawayIsolate(
		request: {
			userId: OwnerId
			targets: Array<PublishedPackageArtifactBuildTarget>
		},
		call: (
			stub: IsolatedArtifactRebuildStub,
		) => Promise<IsolatedArtifactRebuildOutcome>,
		limitMessage?: string | ((kind: IsolateResourceLimitKind) => string),
	): Promise<IsolatedArtifactRebuildOutcome> {
		const stub = throwawayStub(request.userId)
		try {
			return await call(stub)
		} catch (error) {
			const limitKind = throwawayIsolateResourceLimitKind(error)
			if (limitKind !== null) {
				// Several builds shared the isolate: the caller retries them in
				// smaller batches, so only a lone build reports the limit.
				const resolvedLimitMessage =
					typeof limitMessage === 'function'
						? limitMessage(limitKind)
						: limitMessage
				const message =
					resolvedLimitMessage ??
					`${isolatedRebuildRunnerLimitMessage(limitKind)} ${isolatedRunnerResourceLimitAdvice()} ${publishOutsideCloudAdvice()}`
				return {
					ok: false,
					message,
					...(groupArtifactTargetsByBuild(request.targets).size > 1
						? { retrySmallerBatch: true as const }
						: {}),
					results: request.targets.map((target) => ({
						ok: false,
						message,
						target,
					})),
				}
			}
			throw error
		}
	}
	return {
		async touch(stagingKey, ttlSeconds = stagingTtlSeconds) {
			await touchStagedValue({
				kv: stagingKv,
				key: stagingKey,
				expirationTtl: ttlSeconds,
			})
		},
		async run(request) {
			return await runInThrowawayIsolate(request, (stub) =>
				withDeadline(
					{
						label: 'stub.run_isolated_artifact_rebuild',
						timeoutMs: outboundTimeoutMs.durableObjectLongWork,
					},
					() => stub.runIsolatedArtifactRebuild(request),
				),
			)
		},
		async persistUploaded(request, limitMessage) {
			return await runInThrowawayIsolate(
				request,
				(stub) =>
					withDeadline(
						{
							label: 'stub.run_isolated_uploaded_build_persist',
							timeoutMs: outboundTimeoutMs.durableObjectLongWork,
						},
						() => stub.runIsolatedUploadedBuildPersist(request),
					),
				limitMessage,
			)
		},
		async stage(input) {
			const stagingKey = isolatedArtifactRebuildStagingKeyForUser(input.userId)
			await putStagedJson({
				kv: stagingKv,
				key: stagingKey,
				value: { sourceFiles: input.sourceFiles },
				expirationTtl: input.stagingTtlSeconds ?? stagingTtlSeconds,
			})
			return stagingKey
		},
		async buildCheck(request) {
			return await runInThrowawayIsolate(request, (stub) =>
				withDeadline(
					{
						label: 'stub.run_isolated_artifact_build_check',
						timeoutMs: outboundTimeoutMs.durableObjectLongWork,
					},
					() => stub.runIsolatedArtifactBuildCheck(request),
				),
			)
		},
		async reuseScan(request, refreshStaging) {
			// Compare individual artifacts, including aliases of the same build.
			// Serial halves keep each wave slot at one RPC and cost at most
			// 2n - 1 calls per n-target chunk. Carry original indexes through splits.
			let split = false
			const indexed = request.targets.map((target, index) => ({
				target,
				index,
			}))
			async function scan(
				chunk: typeof indexed,
			): Promise<IsolatedArtifactReuseScanOutcome> {
				let outcome: IsolatedArtifactReuseScanOutcome
				try {
					outcome = await withDeadline(
						{
							label: 'throwaway.run_isolated_artifact_reuse_scan',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() =>
							throwawayStub(request.userId).runIsolatedArtifactReuseScan({
								...request,
								targets: chunk.map((entry) => entry.target),
							}),
					)
				} catch (error) {
					const limitKind = throwawayIsolateResourceLimitKind(error)
					if (limitKind === null) throw error
					if (chunk.length === 1) {
						return {
							ok: false,
							message:
								`${isolatedReuseScanLimitMessage(chunk[0]!.target.entryPoint, limitKind)} ` +
								`${isolatedRunnerResourceLimitAdvice()} ${publishOutsideCloudAdvice()}`,
						}
					}
					const reusableIndexes: Array<number> = []
					split = true
					for (const half of chunkArray(chunk, Math.ceil(chunk.length / 2))) {
						await refreshStaging()
						const result = await scan(half)
						if (!result.ok) return result
						reusableIndexes.push(...result.reusableIndexes)
					}
					return { ok: true, reusableIndexes }
				}
				if (!outcome.ok) return outcome
				return {
					ok: true,
					reusableIndexes: outcome.reusableIndexes.flatMap((i) =>
						chunk[i] ? [chunk[i].index] : [],
					),
				}
			}
			const reusableIndexes: Array<number> = []
			const chunks = chunkArray(indexed, isolatedArtifactReuseScanChunkSize)
			for (const wave of chunkArray(
				chunks,
				isolatedArtifactRebuildChunkConcurrency,
			)) {
				const outcomes = await Promise.allSettled(wave.map(scan))
				const error = outcomes.find((result) => result.status === 'rejected')
				if (error) throw error.reason
				for (const result of outcomes) {
					if (result.status !== 'fulfilled') continue
					if (!result.value.ok) return result.value
					reusableIndexes.push(...result.value.reusableIndexes)
				}
				// A slow retry must leave the staged files available for the next
				// wave or the first build. Healthy scans never touch staging.
				if (split) await refreshStaging()
			}
			return { ok: true, reusableIndexes }
		},
		async discard(stagingKey) {
			try {
				await deleteStagedValue({ kv: stagingKv, key: stagingKey })
			} catch (error) {
				// Best effort: the staging entry expires via its TTL anyway.
				reportHandledError('isolated-artifact-rebuild-discard-staging', error)
			}
		},
	}
}

/**
 * Per-isolate chunks of up to `isolatedArtifactRebuildChunkSize` distinct
 * builds. Targets that build the same bundle share a chunk, so the isolate's
 * memoized builders build that bundle once instead of once per target.
 */
export function chunkArtifactTargetsPerIsolate(
	targets: ReadonlyArray<PublishedPackageArtifactBuildTarget>,
	chunkSize = isolatedArtifactRebuildChunkSize,
) {
	return chunkArray(
		[...groupArtifactTargetsByBuild(targets).values()],
		chunkSize,
	).map((groups) => groups.flat())
}

export function groupArtifactTargetsByBuild<
	T extends PublishedPackageArtifactBuildTarget,
>(targets: ReadonlyArray<T>) {
	const sameBuild = new Map<string, Array<T>>()
	for (const target of targets) {
		const key = publishedPackageArtifactBuildKey(target)
		const group = sameBuild.get(key)
		if (group) group.push(target)
		else sameBuild.set(key, [target])
	}
	return sameBuild
}

/** Split uploaded targets by build, byte budget, and build-count limit. */
export function batchUploadedBuildTargets(
	targets: ReadonlyArray<UploadedPublishBuildTarget>,
) {
	const uploadedBytesByTarget = new Map(
		targets.map(({ target, uploadedBytes }) => [target, uploadedBytes]),
	)
	const groups = groupArtifactTargetsByBuild(
		targets.map(({ target }) => target),
	)
	const batches: Array<Array<PublishedPackageArtifactBuildTarget>> = []
	let batch: Array<PublishedPackageArtifactBuildTarget> = []
	let batchBytes = 0
	let builds = 0
	for (const targets of groups.values()) {
		const bytes = targets.reduce(
			(total, target) => total + uploadedBytesByTarget.get(target)!,
			0,
		)
		if (
			builds === uploadedBuildPersistMaxBuildsPerBatch ||
			(builds > 0 && batchBytes + bytes > uploadedBuildPersistBatchBytes)
		) {
			batches.push(batch)
			batch = []
			batchBytes = 0
			builds = 0
		}
		batch.push(...targets)
		batchBytes += bytes
		builds += 1
	}
	if (builds > 0) batches.push(batch)
	return batches
}

/**
 * The rebuild fan-out: `isolatedArtifactRebuildChunkSize` distinct builds per
 * throwaway isolate, `isolatedArtifactRebuildChunkConcurrency` isolates per
 * wave, staging TTL refreshed between waves, and no new wave after a failed
 * one. Publish rebuilds and `packageCheck` both go through here, so a dev
 * check meets the same per-isolate batching as the publish rebuild.
 */
export async function runIsolatedArtifactRebuildWaves(input: {
	chunks: ReadonlyArray<Array<PublishedPackageArtifactBuildTarget>>
	serial?: boolean
	runChunk(
		targets: Array<PublishedPackageArtifactBuildTarget>,
	): Promise<IsolatedArtifactRebuildOutcome>
	beforeNextWave(): Promise<void>
	/** Observers see each result immediately. The coordinator still records
	 * the wave in input order regardless of completion order. */
	onChunkSettled?: ArtifactChunkObserver
	/** Records one settled chunk; returns true when it failed. */
	recordChunk(
		targets: Array<PublishedPackageArtifactBuildTarget>,
		result: PromiseSettledResult<IsolatedArtifactRebuildOutcome>,
	): boolean
}) {
	const waves = chunkArray(
		input.chunks,
		input.serial ? 1 : isolatedArtifactRebuildChunkConcurrency,
	)
	let failed = false
	for (const [waveIndex, wave] of waves.entries()) {
		if (failed) break
		if (waveIndex > 0) await input.beforeNextWave()
		const settled = await Promise.allSettled(
			wave.map(async (targets) => {
				let outcome: IsolatedArtifactRebuildOutcome | null = null
				try {
					outcome = await input.runChunk(targets)
					return outcome
				} finally {
					if (input.onChunkSettled) {
						try {
							await input.onChunkSettled(targets, outcome)
						} catch (error) {
							reportHandledError('artifact-chunk-observer', error)
						}
					}
				}
			}),
		)
		for (const [index, result] of settled.entries()) {
			const targets = wave[index]
			if (!targets) continue
			if (input.recordChunk(targets, result)) failed = true
		}
	}
}

/**
 * Runs one chunk, and when its isolate hit the memory or CPU limit with
 * several builds in it, runs it again as two smaller chunks (recursively),
 * so only a build that is over the limits on its own is reported as one.
 */
export async function runChunkSplittingOnIsolateLimit(
	targets: Array<PublishedPackageArtifactBuildTarget>,
	run: (
		targets: Array<PublishedPackageArtifactBuildTarget>,
	) => Promise<IsolatedArtifactRebuildOutcome>,
	beforeRetry: () => Promise<void>,
): Promise<IsolatedArtifactRebuildOutcome> {
	const outcome = await run(targets)
	const distinctBuilds = groupArtifactTargetsByBuild(targets).size
	if (!outcome.retrySmallerBatch || distinctBuilds < 2) return outcome
	const results: IsolatedArtifactRebuildOutcome['results'] = []
	for (const smallerChunk of chunkArtifactTargetsPerIsolate(
		targets,
		Math.ceil(distinctBuilds / 2),
	)) {
		await beforeRetry()
		const result = await runChunkSplittingOnIsolateLimit(
			smallerChunk,
			run,
			beforeRetry,
		)
		results.push(...result.results)
		if (!result.ok) return { ok: false, message: result.message, results }
	}
	return { ok: true, message: 'Artifact targets built.', results }
}

/**
 * Refreshes the staging TTL at most once a second: split chunks and later
 * waves share one key, and KV allows one write per key per second.
 */
export function createStagingRefresher(
	runner: Pick<IsolatedArtifactRebuildRunner, 'touch'>,
	stagingKey: string,
	stagingTtlSeconds?: number,
) {
	let refreshedAt = Date.now()
	let refresh: Promise<void> | undefined
	return async () => {
		if (!refresh && Date.now() - refreshedAt >= 1_000) {
			refresh = (
				stagingTtlSeconds === undefined
					? runner.touch(stagingKey)
					: runner.touch(stagingKey, stagingTtlSeconds)
			)
				.then(() => {
					refreshedAt = Date.now()
				})
				.finally(() => {
					refresh = undefined
				})
		}
		await refresh
	}
}

/** Failed targets that share a cause, so the cause is stated once. */
export function groupTargetFailuresByMessage(
	failures: ReadonlyArray<{
		target: PublishedPackageArtifactBuildTarget
		message: string
	}>,
) {
	const groups = new Map<string, Array<PublishedPackageArtifactBuildTarget>>()
	for (const { target, message } of failures) {
		const group = groups.get(message)
		if (group) group.push(target)
		else groups.set(message, [target])
	}
	return [...groups].map(([message, targets]) => ({ message, targets }))
}

export { stagingTtlSeconds as isolatedArtifactRebuildStagingTtlSeconds }
