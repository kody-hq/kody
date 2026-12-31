import { noRuntimeArtifactsMessage } from '#universal/package-check-coverage.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	collectPublishedPackageArtifactTargets,
	type PublishedPackageArtifactBuildTarget,
} from '#worker/package-runtime/published-bundle-artifacts.ts'
import type { StagedTransferPackageRef } from '#worker/package-runtime/staged-transfer-packages.ts'
import type { RepoCheckRunResult } from './checks.ts'
import type { EntitySourceRow } from './types.ts'
import {
	chunkArtifactTargetsPerIsolate,
	createStagingRefresher,
	groupTargetFailuresByMessage,
	isolatedArtifactRebuildChunkSize,
	runChunkSplittingOnIsolateLimit,
	runIsolatedArtifactRebuildWaves,
	type ArtifactChunkObserver,
	type IsolatedArtifactRebuildRunner,
	type IsolatedArtifactRebuildTargetResult,
} from './isolated-artifact-rebuild.ts'

type RepoCheckResult = RepoCheckRunResult['results'][number]

function describeFailedTargets(
	failures: ReadonlyArray<{
		target: PublishedPackageArtifactBuildTarget
		message: string
	}>,
) {
	return groupTargetFailuresByMessage(failures)
		.map(
			({ message, targets }) =>
				`${targets.map((target) => `${target.entryPoint} (${target.bundleKind})`).join(', ')}: ${message}`,
		)
		.join('; ')
}

/**
 * The bundle half of a git-push publish for `packageCheck`: after the checks
 * ran with `deferBundleCheckToRebuild`, build every published artifact target
 * the way the publish rebuild does (same targets, same builders, same
 * per-isolate chunks and waves), keeping nothing. Returns the bundle check
 * result that replaces the deferred one.
 */
export async function runPackageCheckArtifactBuild(input: {
	runner: IsolatedArtifactRebuildRunner
	/** Key the tree was staged under with `runner.stage`; the caller discards it. */
	stagingKey: string
	/** The tree's `package.json`. */
	manifestContent: string
	userId: OwnerId
	baseUrl: string
	expectedPackageScope?: string
	/** The saved package's id, when the checked package was published before. */
	rootPackageId?: string
	saveStagedBundles?: true
	stagingTtlSeconds?: number
	stagedBundleScope?: string
	refreshStaging?: () => Promise<void>
	signal?: AbortSignal
	serialChunks?: boolean
	targets?: Array<PublishedPackageArtifactBuildTarget>
	retryStagedWrites?: true
	verifyCredentialImports?: true
	/** Co-moving transfer packages to resolve from their staged releases. */
	stagedPackages?: ReadonlyArray<StagedTransferPackageRef>
	onUnverifiedCredentialPackages?: (packages: Array<string>) => void
	onStagedBundle?: (
		target: PublishedPackageArtifactBuildTarget,
		bundle: NonNullable<IsolatedArtifactRebuildTargetResult['stagedBundle']>,
	) => void
	/**
	 * Targets the publish rebuild would copy from the current artifact instead
	 * of building (unchanged inputs); publish never builds them, so neither
	 * does the check.
	 */
	reuseSource?: Pick<EntitySourceRow, 'id' | 'manifest_path' | 'source_root'>
	/** Called once the reuse scan settles, before any build starts. */
	onReuseScanDone?: () => Promise<void>
	/** Called as build chunks (one throwaway isolate each) settle. */
	onChunkDone?: (progress: { done: number; total: number }) => void
	onTargets?: ArtifactChunkObserver
}): Promise<RepoCheckResult> {
	const manifest = parseAuthoredPackageJson({
		content: input.manifestContent,
		manifestPath: 'package.json',
		...(input.expectedPackageScope !== undefined
			? { expectedPackageScope: input.expectedPackageScope }
			: {}),
	})
	const targets = collectPublishedPackageArtifactTargets(manifest)
	const allTargets = input.targets ?? targets
	if (allTargets.length === 0) {
		return {
			kind: 'bundle',
			ok: true,
			message: noRuntimeArtifactsMessage,
		}
	}
	return await buildStagedTargets({ ...input, allTargets })
}

async function buildStagedTargets(input: {
	runner: IsolatedArtifactRebuildRunner
	userId: OwnerId
	baseUrl: string
	rootPackageId?: string
	saveStagedBundles?: true
	stagingTtlSeconds?: number
	stagedBundleScope?: string
	refreshStaging?: () => Promise<void>
	signal?: AbortSignal
	serialChunks?: boolean
	retryStagedWrites?: true
	verifyCredentialImports?: true
	/** Co-moving transfer packages to resolve from their staged releases. */
	stagedPackages?: ReadonlyArray<StagedTransferPackageRef>
	onUnverifiedCredentialPackages?: (packages: Array<string>) => void
	onStagedBundle?: (
		target: PublishedPackageArtifactBuildTarget,
		bundle: NonNullable<IsolatedArtifactRebuildTargetResult['stagedBundle']>,
	) => void
	reuseSource?: Pick<EntitySourceRow, 'id' | 'manifest_path' | 'source_root'>
	onReuseScanDone?: () => Promise<void>
	onChunkDone?: (progress: { done: number; total: number }) => void
	onTargets?: ArtifactChunkObserver
	allTargets: Array<PublishedPackageArtifactBuildTarget>
	stagingKey: string
}): Promise<RepoCheckResult> {
	const { allTargets, stagingKey } = input
	const reusable = new Set<PublishedPackageArtifactBuildTarget>()
	const refreshStaging =
		input.refreshStaging ??
		createStagingRefresher(input.runner, stagingKey, input.stagingTtlSeconds)
	if (input.reuseSource) {
		const scan = await input.runner.reuseScan(
			{
				stagingKey,
				userId: input.userId,
				source: {
					id: input.reuseSource.id,
					manifest_path: input.reuseSource.manifest_path,
					source_root: input.reuseSource.source_root,
				},
				targets: allTargets,
			},
			refreshStaging,
		)
		if (!scan.ok) return { kind: 'bundle', ok: false, message: scan.message }
		for (const index of scan.reusableIndexes) {
			const target = allTargets[index]
			if (target) reusable.add(target)
		}
		if (reusable.size)
			await input.onTargets?.([...reusable], {
				ok: true,
				message: 'Unchanged since the published commit.',
				results: [],
			})
		await input.onReuseScanDone?.()
	}
	const targets = allTargets.filter((target) => !reusable.has(target))
	const reusedNote =
		reusable.size > 0
			? ` ${reusable.size} more are unchanged since the published commit, so publish copies them instead of building them.`
			: ''
	if (targets.length === 0) {
		return {
			kind: 'bundle',
			ok: true,
			message: `All ${reusable.size} runtime artifact(s) are unchanged since the published commit, so publish copies them instead of building them; nothing was built or saved.`,
		}
	}
	const failures: Array<{
		target: PublishedPackageArtifactBuildTarget
		message: string
	}> = []
	let platformError: unknown = null
	let built = 0
	const chunks = chunkArtifactTargetsPerIsolate(targets)
	const totalChunks = chunks.length
	let doneChunks = 0
	// Start the next wave even if the progress store is slow or unavailable.
	input.onChunkDone?.({ done: 0, total: totalChunks })
	await runIsolatedArtifactRebuildWaves({
		chunks,
		serial: input.serialChunks,
		runChunk: (chunk) =>
			runChunkSplittingOnIsolateLimit(
				chunk,
				(targets) => {
					input.signal?.throwIfAborted()
					return input.runner.buildCheck({
						stagingKey,
						userId: input.userId,
						baseUrl: input.baseUrl,
						...(input.saveStagedBundles && {
							saveStagedBundles: true,
							stagingTtlSeconds: input.stagingTtlSeconds,
							stagedBundleScope: input.stagedBundleScope,
						}),
						...(input.verifyCredentialImports
							? { verifyCredentialImports: true }
							: {}),
						...(input.rootPackageId
							? { rootPackageId: input.rootPackageId }
							: {}),
						...(input.stagedPackages?.length
							? { stagedPackages: [...input.stagedPackages] }
							: {}),
						targets,
					})
				},
				refreshStaging,
			),
		beforeNextWave: () => {
			input.signal?.throwIfAborted()
			return refreshStaging()
		},
		onChunkSettled: async (chunk, outcome) => {
			doneChunks += 1
			input.onChunkDone?.({ done: doneChunks, total: totalChunks })
			await input.onTargets?.(chunk, outcome)
		},
		recordChunk: (chunk, result) => {
			if (result.status === 'rejected') {
				platformError ??= result.reason
				return true
			}
			const before = failures.length
			for (const targetResult of result.value.results) {
				if (input.retryStagedWrites && targetResult.retryableStagedWrite) {
					platformError ??= new Error('A staged bundle write did not finish.')
					return true
				}
				if (targetResult.ok) {
					built += 1
					if (targetResult.stagedBundle) {
						input.onStagedBundle?.(
							targetResult.target,
							targetResult.stagedBundle,
						)
					}
				} else {
					if (targetResult.unverifiedCredentialPackages)
						input.onUnverifiedCredentialPackages?.(
							targetResult.unverifiedCredentialPackages,
						)
					failures.push({
						target: targetResult.target,
						message: targetResult.message,
					})
				}
			}
			if (result.value.results.length === 0 && !result.value.ok) {
				for (const target of chunk) {
					failures.push({ target, message: result.value.message })
				}
			}
			return failures.length > before
		},
	})
	if (platformError !== null) throw platformError
	if (failures.length > 0) {
		return {
			kind: 'bundle',
			ok: false,
			message: `The published artifact rebuild would fail, so the publish would too. ${describeFailedTargets(failures)}`,
		}
	}
	const isolates = totalChunks
	return {
		kind: 'bundle',
		ok: true,
		message: `Built all ${built} runtime artifact(s) the way the publish rebuild does (${isolates} isolate(s), up to ${isolatedArtifactRebuildChunkSize} distinct builds per isolate); nothing was saved.${reusedNote}`,
	}
}
