import { buildTargetKey as uploadedBuildTargetKey } from '@kody-internal/shared/build-contract.ts'
import {
	type RoutedBuild,
	requiresUpload,
	verifyBatch,
	verifyBuildTargets,
} from '#worker/publish-offload/build-contract.ts'
import { chunkArray } from '@kody-internal/shared/chunk.ts'
import type { ModuleImportNodesCache } from '#worker/package-runtime/import-specifiers.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	formatErrorCauseChain,
	getErrorMessage,
} from '@kody-internal/shared/error-message.ts'
import {
	isRetryableD1LockError,
	isRetryableD1StorageUnavailabilityError,
} from '#worker/d1-retry.ts'
import {
	isPublishedPackageArtifactBuiltForCommit,
	loadPublishedBundleArtifactsForPackageTargets,
	publishedBundleArtifactForPackageTarget,
	reusePublishedPackageArtifactIfUnchanged,
	type PublishedPackageArtifactReuseSnapshotCache,
} from '#worker/package-runtime/published-bundle-artifacts.ts'
import {
	hasPublishedRuntimeArtifacts,
	readPublishedSourceSnapshot,
	type PublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	publishedArtifactPreloadChunkSize,
	type PublishedPackageArtifactBuildTarget,
} from '#worker/package-runtime/package-artifact-targets.ts'
import {
	type ArtifactChunkObserver,
	batchUploadedBuildTargets,
	chunkArtifactTargetsPerIsolate,
	createIsolatedArtifactRebuildRunner,
	createStagingRefresher,
	groupArtifactTargetsByBuild,
	groupTargetFailuresByMessage,
	isolatedArtifactRebuildChunkConcurrency,
	runChunkSplittingOnIsolateLimit,
	runIsolatedArtifactRebuildWaves,
} from '#worker/repo/isolated-artifact-rebuild.ts'
import { advanceServingCommit } from '#worker/package-capabilities/serving-commit-advance.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import { finishPublishBuild } from '#worker/publish-offload/store.ts'
import {
	hasPublishOutsideCloudAdvice,
	isPublishComputeLimitMessage,
	publishComputeLimitMessage,
	uploadedBuildPersistLimitMessage,
} from '#worker/repo/isolated-runner-limit-message.ts'
import {
	isDurableObjectIsolateResourceLimitResetError,
	isTransientDurableObjectResetError,
} from '#worker/durable-object-reset-retry.ts'
import { isUserCodeError, UserCodeError } from '#worker/user-code-error.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

/**
 * Same-session rebuild RPCs hit one Durable Object, which serializes
 * execution. Depth 2 pipelines the next RPC while the DO finishes the current
 * one (cuts inter-call worker round-trip idle time) without flooding the DO
 * input gate the way unbounded Promise.all would. Isolated throwaway-DO
 * rebuilds use the same concurrency cap across target chunks.
 */
const publishedPackageArtifactRebuildConcurrency =
	isolatedArtifactRebuildChunkConcurrency

/**
 * Deploy-time DO code resets and other genuinely transient platform isolate
 * resets during staging or target rebuilds. Rebuilds are idempotent
 * (already-built targets are skipped), so a short bounded retry recovers
 * without re-running publish. Memory/CPU / SQLITE_NOMEM resource limits are
 * excluded — they repeat for the same targets. Matches
 * packagePublishExternalPush delays.
 */
const publishedPackageArtifactRebuildRetryDelaysMs = [100, 500] as const

/**
 * D1 lock / long-running export blips need a longer bounded budget than DO
 * code resets. Nightly DR export (02:15 UTC) holds APP_DB far longer than the
 * DO-reset window; waiting tens of seconds gives publish a real chance near
 * export end without holding the MCP request for the full export. Exhausted
 * attempts still surface as retryable 503 via toApiError
 * (`isRetryableD1LockError`).
 */
export const publishedPackageArtifactRebuildD1LockRetryDelaysMs = [
	500, 2_000, 5_000, 10_000,
] as const

function isTransientArtifactRebuildError(error: unknown) {
	// `isRetryableD1LockError` still matches isolate memory/CPU / SQLITE_NOMEM
	// (D1 is DO-backed). Those limits are deterministic for the same targets —
	// do not burn the rebuild retry budget on them.
	if (isDurableObjectIsolateResourceLimitResetError(error)) {
		return false
	}
	return (
		isTransientDurableObjectResetError(error) || isRetryableD1LockError(error)
	)
}

function artifactRebuildRetryDelaysMsFor(
	error: unknown,
): ReadonlyArray<number> {
	// Nightly export / SQLITE_BUSY / overload / opaque D1 internal blips get
	// the longer window. DO isolate resets (including D1_ERROR:-prefixed
	// code-updated) share the broader D1 retry matcher because D1 is
	// DO-backed — keep their short budget.
	return isRetryableD1StorageUnavailabilityError(error)
		? publishedPackageArtifactRebuildD1LockRetryDelaysMs
		: publishedPackageArtifactRebuildRetryDelaysMs
}

function logArtifactRebuildRetry(input: {
	sourceId: string
	publishedCommit: string
	attempt: number
	nextDelayMs: number
	error: unknown
}) {
	console.warn(
		JSON.stringify({
			message:
				'rebuildPublishedPackageArtifactsViaRepoSession transient platform error',
			sourceId: input.sourceId,
			publishedCommit: input.publishedCommit,
			attempt: input.attempt,
			nextDelayMs: input.nextDelayMs,
			errorMessage: getErrorMessage(input.error),
		}),
	)
}

async function delay(ms: number) {
	await new Promise((resolve) => setTimeout(resolve, ms))
}

function describePackageArtifactTarget(
	target: PublishedPackageArtifactBuildTarget,
) {
	return [
		`kind "${target.kind}"`,
		`artifact "${target.artifactName ?? '<default>'}"`,
		`entry "${target.entryPoint}"`,
		`bundle "${target.bundleKind}"`,
	].join(', ')
}

function buildRebuildFailureMessage(input: {
	sourceId: string
	publishedCommit: string
	succeeded: ReadonlyArray<PublishedPackageArtifactBuildTarget>
	failed: ReadonlyArray<{
		target: PublishedPackageArtifactBuildTarget
		error: unknown
	}>
	error?: unknown
}) {
	const succeededSummary =
		input.succeeded.length === 0
			? 'none'
			: input.succeeded
					.map((target) => `{ ${describePackageArtifactTarget(target)} }`)
					.join(', ')
	const causes = input.failed.length
		? groupTargetFailuresByMessage(
				input.failed.map(({ target, error }) => ({
					target,
					message: formatErrorCauseChain(error),
				})),
			)
		: [
				{
					message: input.error ? formatErrorCauseChain(input.error) : 'unknown',
					targets: [],
				},
			]
	const failedSummary = causes
		.map(({ message, targets }) =>
			targets.length
				? `${targets.map((target) => `{ ${describePackageArtifactTarget(target)} }`).join(', ')}: ${message}`
				: message,
		)
		.join('; ')
	// A package over the build limits gets the same limit on a re-run; its
	// cause already says how to build it instead.
	const nextStep = causes.every(
		({ message }) =>
			hasPublishOutsideCloudAdvice(message) ||
			isPublishComputeLimitMessage(message),
	)
		? ''
		: ' Re-run the publish capability to repair artifacts.'
	// Failures and next steps lead: callers cap the message, and a large package
	// can list many succeeded targets.
	// Partial artifact writes were already possible with sequential rebuilds
	// (earlier targets stay written when a later one fails). Bounded concurrency
	// only widens that to the in-flight peer in the current chunk; later chunks
	// are not scheduled after a failure.
	return `Package source publish succeeded, but bundle artifact rebuild failed for source "${input.sourceId}" at commit "${input.publishedCommit}". Failed: ${failedSummary}.${nextStep} Succeeded: ${succeededSummary}.`
}

/**
 * Rebuild wrap that keeps undeclared-bare-import (and other UserCodeError)
 * failures as caller errors for Sentry, while leaving platform rebuild
 * failures as plain Errors.
 */
function throwRebuildFailure(input: {
	sourceId: string
	publishedCommit: string
	succeeded: ReadonlyArray<PublishedPackageArtifactBuildTarget>
	failed: ReadonlyArray<{
		target: PublishedPackageArtifactBuildTarget
		error: unknown
	}>
	error?: unknown
}): never {
	const message = buildRebuildFailureMessage(input)
	const causes = [
		...input.failed.map((entry) => entry.error),
		...(input.error !== undefined ? [input.error] : []),
	]
	const callerOnly =
		causes.length > 0 && causes.every((cause) => isUserCodeError(cause))
	if (callerOnly) {
		throw new UserCodeError(message, { cause: causes[0] })
	}
	// Prefer a platform cause so a mixed wave (caller + platform) still
	// reaches Sentry via isUserCodeError / beforeSend. Attaching a
	// UserCodeError cause would drop the whole rebuild failure.
	const platformCause = causes.find((cause) => !isUserCodeError(cause))
	throw new Error(message, { cause: platformCause ?? causes[0] })
}

export class UploadedBuildRejection extends UserCodeError {
	readonly reason: string

	constructor(message: string, reason: string) {
		super(message)
		this.reason = reason
	}
}

/**
 * A build over the documented package build limits is the caller's to fix
 * (its message says how), like a user-code failure, so it stays off Sentry.
 */
function rebuildFailureFromTargetResult(input: {
	target: PublishedPackageArtifactBuildTarget
	message: string
	callerFailure?: boolean
	uploadRejection?: string
}) {
	return {
		target: input.target,
		error:
			input.uploadRejection !== undefined
				? new UploadedBuildRejection(input.message, input.uploadRejection)
				: input.callerFailure || hasPublishOutsideCloudAdvice(input.message)
					? new UserCodeError(input.message)
					: new Error(input.message),
	}
}

async function filterTargetsNeedingRebuild(input: {
	cloudOnly?: boolean
	env: Env
	userId: string
	sourceId: string
	publishedCommit: string
	targets: ReadonlyArray<PublishedPackageArtifactBuildTarget>
	force?: boolean
	signal?: AbortSignal
}) {
	input.signal?.throwIfAborted()
	if (input.force) {
		return {
			remaining: [...input.targets],
			alreadyBuilt: [] as Array<PublishedPackageArtifactBuildTarget>,
			reused: [] as Array<PublishedPackageArtifactBuildTarget>,
		}
	}
	const remaining: Array<PublishedPackageArtifactBuildTarget> = []
	const alreadyBuilt: Array<PublishedPackageArtifactBuildTarget> = []
	const reused: Array<PublishedPackageArtifactBuildTarget> = []
	if (input.targets.length === 0) {
		return { remaining, alreadyBuilt, reused }
	}
	// Load this rebuild's published snapshot once and pass that value to every
	// target. A later rebuild loads again. Prior-commit snapshots are shared
	// for this call. Dependency source rows are not: a dependency can publish
	// between sequential targets, and a shared row would let later targets
	// copy a bundle that still embeds the older dependency commit.
	const publishedSnapshot: PublishedSourceSnapshot | null | undefined =
		hasPublishedRuntimeArtifacts(input.env)
			? await readPublishedSourceSnapshot({
					env: input.env,
					sourceId: input.sourceId,
					publishedCommit: input.publishedCommit,
				})
			: undefined
	const sharedSnapshot =
		publishedSnapshot !== undefined ? { publishedSnapshot } : {}
	const snapshotCache: PublishedPackageArtifactReuseSnapshotCache = new Map()
	const importNodesCache: ModuleImportNodesCache = new Map()
	for (const chunk of chunkArray(
		input.targets,
		publishedArtifactPreloadChunkSize,
	)) {
		input.signal?.throwIfAborted()
		const loadedByIdentity = hasPublishedRuntimeArtifacts(input.env)
			? await loadPublishedBundleArtifactsForPackageTargets({
					env: input.env,
					userId: input.userId,
					sourceId: input.sourceId,
					targets: chunk,
				})
			: null
		for (const target of chunk) {
			input.signal?.throwIfAborted()
			const preloaded = loadedByIdentity
				? publishedBundleArtifactForPackageTarget({
						sourceId: input.sourceId,
						target,
						loadedByIdentity,
					})
				: undefined
			// A cloud retry must not inherit bytes from a partial upload.
			if (input.cloudOnly && preloaded?.row.builtIn !== 'cloud') {
				remaining.push(target)
				continue
			}
			const built = await isPublishedPackageArtifactBuiltForCommit({
				env: input.env,
				userId: input.userId,
				sourceId: input.sourceId,
				publishedCommit: input.publishedCommit,
				target,
				...sharedSnapshot,
				...(preloaded !== undefined ? { preloaded } : {}),
			})
			if (built) {
				alreadyBuilt.push(target)
				continue
			}
			input.signal?.throwIfAborted()
			const didReuse = await reusePublishedPackageArtifactIfUnchanged({
				env: input.env,
				userId: input.userId,
				sourceId: input.sourceId,
				publishedCommit: input.publishedCommit,
				target,
				signal: input.signal,
				snapshotCache,
				importNodesCache,
				...sharedSnapshot,
				...(preloaded !== undefined ? { preloaded } : {}),
			})
			if (didReuse) {
				// Reuse copies prior-commit bytes under this tip — that is artifact
				// work for artifacts_rebuilt, not a no-op skip.
				reused.push(target)
				continue
			}
			remaining.push(target)
		}
	}
	input.signal?.throwIfAborted()
	return { remaining, alreadyBuilt, reused }
}

async function listTargetsOrThrow(input: {
	session: ReturnType<typeof repoSessionRpc>
	repoSessionId?: string
	sourceId: string
	userId: string
	publishedCommit: string
}) {
	try {
		return await input.session.listPublishedPackageArtifactTargets({
			sessionId: input.repoSessionId,
			sourceId: input.sourceId,
			userId: input.userId,
		})
	} catch (error) {
		throwRebuildFailure({
			sourceId: input.sourceId,
			publishedCommit: input.publishedCommit,
			succeeded: [],
			failed: [],
			error,
		})
	}
}

/**
 * Read-only: how many of the package's artifact targets are not built for
 * `publishedCommit`. Unlike the rebuild filter it never reuses or writes.
 */
export async function countUnbuiltPublishedPackageArtifactTargets(input: {
	env: Env
	rpcSessionId: string
	sourceId: string
	userId: OwnerId
	publishedCommit: string
}) {
	const targets = await withDeadline(
		{
			label: 'repo_session.list_published_package_artifact_targets',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			repoSessionRpc(
				input.env,
				input.rpcSessionId,
			).listPublishedPackageArtifactTargets({
				sourceId: input.sourceId,
				userId: input.userId,
			}),
	)
	let unbuilt = 0
	for (const chunk of chunkArray(targets, publishedArtifactPreloadChunkSize)) {
		const loadedByIdentity =
			await loadPublishedBundleArtifactsForPackageTargets({
				env: input.env,
				userId: input.userId,
				sourceId: input.sourceId,
				targets: chunk,
			})
		for (const target of chunk) {
			const built = await isPublishedPackageArtifactBuiltForCommit({
				env: input.env,
				userId: input.userId,
				sourceId: input.sourceId,
				publishedCommit: input.publishedCommit,
				target,
				preloaded: publishedBundleArtifactForPackageTarget({
					sourceId: input.sourceId,
					target,
					loadedByIdentity,
				}),
			})
			if (!built) unbuilt += 1
		}
	}
	return { targetCount: targets.length, unbuiltCount: unbuilt }
}

export type RebuildPublishedPackageArtifactsResult = {
	/**
	 * Targets that were not already built for this commit and therefore ran
	 * rebuild or reuse work. Zero means every target was already current.
	 */
	rebuiltTargetCount: number
	/**
	 * Targets still unbuilt because `maxTargets` capped this call. Call again
	 * (it skips built targets) until this is zero.
	 */
	remainingTargetCount?: number
}

function capRebuildTargets<T>(remaining: Array<T>, maxTargets?: number) {
	if (maxTargets === undefined || remaining.length <= maxTargets) {
		return { batch: remaining, remainingTargetCount: 0 }
	}
	return {
		batch: remaining.slice(0, Math.max(1, maxTargets)),
		remainingTargetCount: remaining.length - Math.max(1, maxTargets),
	}
}

async function reportReusedTargets(
	observer: ArtifactChunkObserver | undefined,
	alreadyBuilt: ReadonlyArray<PublishedPackageArtifactBuildTarget>,
	reused: ReadonlyArray<PublishedPackageArtifactBuildTarget>,
) {
	if (!observer) return
	if (alreadyBuilt.length)
		await observer(alreadyBuilt, {
			ok: true,
			message: 'Already built for this commit.',
			results: [],
		})
	if (reused.length)
		await observer(reused, {
			ok: true,
			message: 'Reused the published artifact.',
			results: [],
		})
}

type ArtifactProgress = (ready: number, total: number) => Promise<void>

async function rebuildPublishedPackageArtifactsOnSession(input: {
	onProgress?: ArtifactProgress
	onTargets?: ArtifactChunkObserver
	build?: RoutedBuild
	env: Env
	rpcSessionId: string
	repoSessionId?: string
	sourceId: string
	userId: string
	publishedCommit: string
	baseUrl: string
	targets: ReadonlyArray<PublishedPackageArtifactBuildTarget>
	force?: boolean
	maxTargets?: number
	signal?: AbortSignal
}): Promise<RebuildPublishedPackageArtifactsResult> {
	const session = repoSessionRpc(input.env, input.rpcSessionId)
	const succeeded: Array<PublishedPackageArtifactBuildTarget> = []
	const filtered = await filterTargetsNeedingRebuild({
		cloudOnly: input.build?.builder === 'cloud',
		env: input.env,
		userId: input.userId,
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
		targets: input.targets,
		force: input.force,
		signal: input.signal,
	})
	const { alreadyBuilt, reused } = filtered
	const { batch: remaining, remainingTargetCount } = capRebuildTargets(
		filtered.remaining,
		input.maxTargets,
	)
	succeeded.push(...alreadyBuilt, ...reused)
	await input.onProgress?.(succeeded.length, input.targets.length)
	await reportReusedTargets(input.onTargets, alreadyBuilt, reused)

	const failed: Array<{
		target: PublishedPackageArtifactBuildTarget
		error: unknown
	}> = []

	for (const targetChunk of chunkArray(
		remaining,
		publishedPackageArtifactRebuildConcurrency,
	)) {
		input.signal?.throwIfAborted()
		if (failed.length > 0) break

		const settled = await Promise.allSettled(
			targetChunk.map(async (target) => {
				const result = await withDeadline(
					{
						label: 'session.rebuild_published_package_artifact',
						timeoutMs: outboundTimeoutMs.durableObjectLongWork,
					},
					() =>
						session.rebuildPublishedPackageArtifact({
							sessionId: input.repoSessionId,
							sourceId: input.sourceId,
							userId: input.userId,
							publishedCommit: input.publishedCommit,
							target,
							baseUrl: input.baseUrl,
						}),
				)
				if (input.build) verifyBatch([target], [result], input.build)
				await input.onTargets?.([target], {
					ok: true,
					results: [],
					message: 'Published package artifact rebuilt.',
				})
				return target
			}),
		)

		for (const [index, result] of settled.entries()) {
			const target = targetChunk[index]
			if (!target) continue
			if (result.status === 'fulfilled') {
				succeeded.push(target)
				continue
			}
			failed.push({ target, error: result.reason })
		}
		await input.onProgress?.(succeeded.length, input.targets.length)
	}

	if (failed.length === 0) {
		return {
			rebuiltTargetCount: remaining.length + reused.length,
			remainingTargetCount,
		}
	}

	throwRebuildFailure({
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
		succeeded,
		failed,
	})
}

async function resolveRebuildTargets(input: {
	session: ReturnType<typeof repoSessionRpc>
	repoSessionId?: string
	sourceId: string
	userId: OwnerId
	publishedCommit: string
	targets?: ReadonlyArray<PublishedPackageArtifactBuildTarget>
}): Promise<ReadonlyArray<PublishedPackageArtifactBuildTarget>> {
	if (input.targets) return input.targets
	return await listTargetsOrThrow({
		session: input.session,
		repoSessionId: input.repoSessionId,
		sourceId: input.sourceId,
		userId: input.userId,
		publishedCommit: input.publishedCommit,
	})
}

async function stageRebuildWithCleanIsolateRetry(input: {
	env: Env
	rpcSessionId: string
	repoSessionId?: string
	sourceId: string
	userId: OwnerId
	publishedCommit: string
	signal?: AbortSignal
}) {
	const callStage = () =>
		withDeadline(
			{
				label: 'session.stage_published_package_artifact_rebuild',
				timeoutMs: outboundTimeoutMs.durableObjectLongWork,
			},
			() =>
				repoSessionRpc(
					input.env,
					input.rpcSessionId,
				).stagePublishedPackageArtifactRebuild({
					sessionId: input.repoSessionId,
					sourceId: input.sourceId,
					userId: input.userId,
					publishedCommit: input.publishedCommit,
				}),
		)
	try {
		return await callStage()
	} catch (error) {
		if (!isDurableObjectIsolateResourceLimitResetError(error)) {
			throw error
		}
		// Residual heap from the immediately preceding publish RPC on the same
		// session DO can push staging over the isolate limit. A fresh stub
		// reaches the clean post-reset isolate; retry once before classifying
		// as a user-package staging limit.
		input.signal?.throwIfAborted()
		try {
			return await callStage()
		} catch (retryError) {
			if (isDurableObjectIsolateResourceLimitResetError(retryError)) {
				throw new UserCodeError(publishComputeLimitMessage('staging'), {
					cause: retryError,
				})
			}
			throw retryError
		}
	}
}

async function rebuildPublishedPackageArtifactsViaRepoSessionOnce(input: {
	onProgress?: ArtifactProgress
	onTargets?: ArtifactChunkObserver
	build?: RoutedBuild
	env: Env
	rpcSessionId: string
	repoSessionId?: string
	sourceId: string
	userId: OwnerId
	publishedCommit: string
	baseUrl: string
	targets?: ReadonlyArray<PublishedPackageArtifactBuildTarget>
	force?: boolean
	maxTargets?: number
	signal?: AbortSignal
}): Promise<RebuildPublishedPackageArtifactsResult> {
	const session = repoSessionRpc(input.env, input.rpcSessionId)
	const isolatedRunner = createIsolatedArtifactRebuildRunner(input.env)
	const targets = await resolveRebuildTargets({ ...input, session })
	if (input.build) await verifyBuildTargets(input.build, targets)
	if (!isolatedRunner) {
		return await rebuildPublishedPackageArtifactsOnSession({
			...input,
			targets,
		})
	}

	const filtered = await filterTargetsNeedingRebuild({
		cloudOnly: input.build?.builder === 'cloud',
		env: input.env,
		userId: input.userId,
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
		targets,
		force: input.force,
		signal: input.signal,
	})
	const { alreadyBuilt, reused } = filtered
	const { batch: remaining, remainingTargetCount } = capRebuildTargets(
		filtered.remaining,
		input.maxTargets,
	)
	const succeeded: Array<PublishedPackageArtifactBuildTarget> = [
		...alreadyBuilt,
		...reused,
	]
	await input.onProgress?.(succeeded.length, targets.length)
	await reportReusedTargets(input.onTargets, alreadyBuilt, reused)
	if (remaining.length === 0) {
		return { rebuiltTargetCount: reused.length }
	}

	input.signal?.throwIfAborted()
	let stagingKey: string
	try {
		;({ stagingKey } = await stageRebuildWithCleanIsolateRetry({
			env: input.env,
			rpcSessionId: input.rpcSessionId,
			repoSessionId: input.repoSessionId,
			sourceId: input.sourceId,
			userId: input.userId,
			publishedCommit: input.publishedCommit,
			signal: input.signal,
		}))
	} catch (error) {
		throwRebuildFailure({
			sourceId: input.sourceId,
			publishedCommit: input.publishedCommit,
			succeeded,
			failed: [],
			error,
		})
	}

	const failed: Array<{
		target: PublishedPackageArtifactBuildTarget
		error: unknown
	}> = []

	const refreshStaging = createStagingRefresher(isolatedRunner, stagingKey)
	try {
		await runIsolatedArtifactRebuildWaves({
			chunks: chunkArtifactTargetsPerIsolate(remaining),
			onChunkSettled: input.onTargets,
			runChunk: (chunk) =>
				runChunkSplittingOnIsolateLimit(
					chunk,
					(targets) => {
						input.signal?.throwIfAborted()
						return isolatedRunner.run({
							stagingKey,
							sourceId: input.sourceId,
							userId: input.userId,
							publishedCommit: input.publishedCommit,
							targets,
							baseUrl: input.baseUrl,
							// The coordinator already checked the origin of every reusable target.
							force: input.build ? true : input.force,
						})
					},
					refreshStaging,
				),
			beforeNextWave: async () => {
				await Promise.all([
					refreshStaging(),
					input.onProgress?.(succeeded.length, targets.length),
				])
			},
			recordChunk: (targets, result) => {
				const failedBefore = failed.length
				if (result.status === 'rejected') {
					for (const target of targets) {
						failed.push({ target, error: result.reason })
					}
					return true
				}
				const outcome = result.value
				const targetResults = outcome.results ?? []
				if (input.build && outcome.ok)
					verifyBatch(targets, targetResults, input.build)
				if (!outcome.ok && !targetResults.some((result) => !result.ok)) {
					for (const target of targets)
						failed.push({ target, error: new Error(outcome.message) })
					return true
				}
				if (targetResults.length > 0) {
					for (const targetResult of targetResults) {
						if (targetResult.ok) {
							succeeded.push(targetResult.target)
							continue
						}
						failed.push(
							rebuildFailureFromTargetResult({
								target: targetResult.target,
								message: targetResult.message,
								callerFailure: targetResult.callerFailure,
							}),
						)
					}
					return failed.length > failedBefore
				}
				if (outcome.ok) {
					succeeded.push(...targets)
					return false
				}
				for (const target of targets) {
					failed.push({ target, error: new Error(outcome.message) })
				}
				return true
			},
		})
	} finally {
		await isolatedRunner.discard(stagingKey)
	}

	await input.onProgress?.(succeeded.length, targets.length)
	if (failed.length === 0) {
		return {
			rebuiltTargetCount: remaining.length + reused.length,
			remainingTargetCount,
		}
	}

	throwRebuildFailure({
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
		succeeded,
		failed,
	})
}

/**
 * Publish offload commit: verify the sealed upload once on the publish
 * session, store its targets in bounded batches, each in its own throwaway
 * isolate, then mark the build committed and advance `serving_commit`.
 * A commit alone says nothing about the builder or uploaded executable
 * bytes. Every verified target must reach persistence, even on retries.
 */
async function persistUploadedBuildInBatches(input: {
	onProgress?: ArtifactProgress
	onTargets?: ArtifactChunkObserver
	build?: RoutedBuild
	env: Env
	rpcSessionId: string
	repoSessionId?: string
	sourceId: string
	userId: OwnerId
	publishedCommit: string
	baseUrl: string
	buildId: string
	signal?: AbortSignal
}): Promise<RebuildPublishedPackageArtifactsResult> {
	const runner = createIsolatedArtifactRebuildRunner(input.env)
	if (!runner) {
		throw new Error(
			'Storing an uploaded build needs the REPO_SESSION and BUNDLE_ARTIFACTS_KV bindings.',
		)
	}
	const staged = await withDeadline(
		{
			label: 'repo_session.stage_uploaded_publish_build',
			timeoutMs: outboundTimeoutMs.durableObjectLongWork,
		},
		() =>
			repoSessionRpc(input.env, input.rpcSessionId).stageUploadedPublishBuild({
				...(input.repoSessionId ? { sessionId: input.repoSessionId } : {}),
				sourceId: input.sourceId,
				userId: input.userId,
				publishedCommit: input.publishedCommit,
				buildId: input.buildId,
			}),
	)
	if (!staged.ok) throw new UserCodeError(staged.message)
	const refreshStaging = createStagingRefresher(runner, staged.stagingKey)
	const uploadedBytes = new Map(
		staged.targets.map(({ target, uploadedBytes }) => [
			uploadedBuildTargetKey(target),
			uploadedBytes,
		]),
	)
	const failed: Array<{
		target: PublishedPackageArtifactBuildTarget
		error: unknown
	}> = []
	const persistBatch = (batch: Array<PublishedPackageArtifactBuildTarget>) =>
		runChunkSplittingOnIsolateLimit(
			batch,
			(targets) =>
				runner.persistUploaded(
					{
						stagingKey: staged.stagingKey,
						buildId: input.buildId,
						sourceId: input.sourceId,
						userId: input.userId,
						publishedCommit: input.publishedCommit,
						baseUrl: input.baseUrl,
						targets,
					},
					(kind) =>
						uploadedBuildPersistLimitMessage({
							kind,
							distinctBuilds: groupArtifactTargetsByBuild(targets).size,
							batch: targets.map((target) => ({
								path: `${target.entryPoint} (${target.bundleKind})`,
								bytes: uploadedBytes.get(uploadedBuildTargetKey(target)) ?? 0,
							})),
						}),
				),
			refreshStaging,
		)
	const targetsToPersist = staged.targets
	let persisted = 0
	try {
		if (input.build)
			await verifyBuildTargets(
				input.build,
				targetsToPersist.map((entry) => entry.target),
			)
		input.signal?.throwIfAborted()
		await input.onProgress?.(0, targetsToPersist.length)
		if (targetsToPersist.length > 0) {
			await runIsolatedArtifactRebuildWaves({
				chunks: batchUploadedBuildTargets(targetsToPersist),
				onChunkSettled: input.onTargets,
				runChunk: persistBatch,
				beforeNextWave: async () => {
					await Promise.all([
						refreshStaging(),
						input.onProgress?.(persisted, targetsToPersist.length),
					])
				},
				recordChunk: (targets, result) => {
					if (result.status === 'rejected') {
						for (const target of targets) {
							failed.push({ target, error: result.reason })
						}
						return true
					}
					if (input.build && result.value.ok)
						verifyBatch(targets, result.value.results, input.build)
					const before = failed.length
					for (const targetResult of result.value.results) {
						if (targetResult.ok) {
							persisted++
							continue
						}
						failed.push(rebuildFailureFromTargetResult(targetResult))
					}
					if (!result.value.ok && failed.length === before) {
						for (const target of targets) {
							failed.push({ target, error: new Error(result.value.message) })
						}
					}
					return failed.length > before
				},
			})
		}
	} finally {
		await runner.discard(staged.stagingKey)
	}
	if (targetsToPersist.length)
		await input.onProgress?.(persisted, targetsToPersist.length)
	const firstFailure =
		failed.find(({ error }) => !isUserCodeError(error)) ??
		failed.find(({ error }) => error instanceof UploadedBuildRejection) ??
		failed[0]
	if (firstFailure) {
		// Let the publisher settle the failed revision before rejecting its upload.
		throw firstFailure.error instanceof Error
			? firstFailure.error
			: new Error(getErrorMessage(firstFailure.error))
	}
	return { rebuiltTargetCount: targetsToPersist.length }
}

export async function rebuildPublishedPackageArtifactsViaRepoSession(input: {
	buildWorkflowId?: string
	build?: RoutedBuild
	env: Env
	rpcSessionId: string
	repoSessionId?: string
	sourceId: string
	userId: OwnerId
	publishedCommit: string
	baseUrl: string
	/** When set, rebuild only these targets instead of every package target. */
	targets?: ReadonlyArray<PublishedPackageArtifactBuildTarget>
	force?: boolean
	/** Rebuild at most this many unbuilt targets per call (resumable). */
	maxTargets?: number
	deferServingAdvance?: boolean
	signal?: AbortSignal
	/**
	 * Publish offload: persist this verified upload (every target, checked
	 * against the tree) instead of building. Nothing is rebuilt on Kody.
	 */
	uploadedBuild?: {
		buildId: string
	}
}): Promise<RebuildPublishedPackageArtifactsResult> {
	if (
		input.build &&
		(input.build.commit !== input.publishedCommit ||
			requiresUpload(input.build) !== Boolean(input.uploadedBuild) ||
			(input.uploadedBuild &&
				input.build.buildId !== input.uploadedBuild.buildId))
	)
		throw new Error('Build identity changed before artifact storage.')
	const reporter = input.buildWorkflowId
		? (
				await import('#worker/run-records/build-progress.ts')
			).buildCheckReporter(input.env, input.userId, {
				id: input.buildWorkflowId,
			})
		: undefined
	let lastTransientError: unknown = null
	let attempt = 0
	for (;;) {
		input.signal?.throwIfAborted()
		attempt += 1
		try {
			const result = input.uploadedBuild
				? await persistUploadedBuildInBatches({
						...input,
						buildId: input.uploadedBuild.buildId,
						onProgress: reporter?.artifacts,
						onTargets: reporter?.targets,
					})
				: await rebuildPublishedPackageArtifactsViaRepoSessionOnce({
						...input,
						onProgress: reporter?.artifacts,
						onTargets: reporter?.targets,
					})
			input.signal?.throwIfAborted()
			// Only a full pass (every package target, none left for a later
			// batch) proves the commit is complete enough to serve.
			if (
				!input.deferServingAdvance &&
				input.targets == null &&
				(result.remainingTargetCount ?? 0) === 0
			) {
				if (input.uploadedBuild)
					await finishPublishBuild({
						db: input.env.APP_DB,
						buildId: input.uploadedBuild.buildId,
						status: 'committed',
					})
				await advanceServingCommit({
					env: input.env,
					sourceId: input.sourceId,
					userId: input.userId,
					commit: input.publishedCommit,
				})
			}
			return result
		} catch (error) {
			input.signal?.throwIfAborted()
			if (input.uploadedBuild || !isTransientArtifactRebuildError(error)) {
				throw error
			}
			lastTransientError = error
			const delays = artifactRebuildRetryDelaysMsFor(error)
			const delayIndex = attempt - 1
			const willRetry = delayIndex < delays.length
			const nextDelayMs = willRetry ? (delays[delayIndex] ?? 0) : 0
			logArtifactRebuildRetry({
				sourceId: input.sourceId,
				publishedCommit: input.publishedCommit,
				attempt,
				nextDelayMs,
				error,
			})
			if (!willRetry) {
				break
			}
			await delay(nextDelayMs)
		}
	}
	// Preserve the last transient as `cause` so toApiError / Sentry remap can
	// walk exact D1 platform sentences (export, overload, internal error with
	// reference) that are only embedded — not bare — in the outer message.
	throw new Error(
		`rebuildPublishedPackageArtifactsViaRepoSession could not recover after ${attempt} transient platform error attempts: ${getErrorMessage(
			lastTransientError,
		)}`,
		lastTransientError === null ? undefined : { cause: lastTransientError },
	)
}
