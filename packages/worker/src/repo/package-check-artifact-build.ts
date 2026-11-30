// effect-edge: detached best-effort progress in the synchronous wave callback
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import * as Effect from 'effect/Effect'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	collectPublishedPackageArtifactTargets,
	type PublishedPackageArtifactBuildTarget,
} from '#worker/package-runtime/published-bundle-artifacts.ts'
import type { RepoCheckRunResult } from './checks.ts'
import type { EntitySourceRow } from './types.ts'
import {
	chunkArtifactTargetsPerIsolate,
	isolatedArtifactRebuildChunkSize,
	runIsolatedArtifactRebuildWaves,
	type IsolatedArtifactRebuildRunner,
} from './isolated-artifact-rebuild.ts'

type RepoCheckResult = RepoCheckRunResult['results'][number]

const notifyProgress = (operation: string, notify: () => Promise<void>) =>
	outbound(operation, notify, { timeout: Number.POSITIVE_INFINITY }).pipe(
		Effect.mapError(outboundCause),
	)

function describeFailedTarget(
	target: PublishedPackageArtifactBuildTarget,
	message: string,
) {
	return `${target.entryPoint} (${target.bundleKind}): ${message}`
}

/**
 * The bundle half of a git-push publish for `packageCheck`: after the checks
 * ran with `deferBundleCheckToRebuild`, build every published artifact target
 * the way the publish rebuild does (same targets, same builders, same
 * per-isolate chunks and waves), keeping nothing. Returns the bundle check
 * result that replaces the deferred one.
 */
export const runPackageCheckArtifactBuild = Effect.fn(
	'package-check-artifact-build.runPackageCheckArtifactBuild',
)(function* (input: {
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
	/**
	 * Targets the publish rebuild would copy from the current artifact instead
	 * of building (unchanged inputs); publish never builds them, so neither
	 * does the check.
	 */
	reuseSource?: Pick<EntitySourceRow, 'id' | 'manifest_path' | 'source_root'>
	/** Called once the reuse scan settles, before any build starts. */
	onReuseScanDone?: () => Promise<void>
	/** Called as build chunks (one throwaway isolate each) settle. */
	onChunkDone?: (progress: { done: number; total: number }) => Promise<void>
}): Effect.fn.Return<RepoCheckResult, unknown> {
	const manifest = yield* Effect.try({
		try: () =>
			parseAuthoredPackageJson({
				content: input.manifestContent,
				manifestPath: 'package.json',
				...(input.expectedPackageScope !== undefined
					? { expectedPackageScope: input.expectedPackageScope }
					: {}),
			}),
		catch: toEffectError,
	})
	const allTargets = collectPublishedPackageArtifactTargets(manifest)
	if (allTargets.length === 0) {
		return {
			kind: 'bundle',
			ok: true,
			message:
				'No runtime artifacts to build: the package has no entry points.',
		}
	}
	return yield* buildStagedTargets({ ...input, allTargets })
})

const buildStagedTargets = Effect.fn(
	'package-check-artifact-build.buildStagedTargets',
)(function* (input: {
	runner: IsolatedArtifactRebuildRunner
	userId: OwnerId
	baseUrl: string
	rootPackageId?: string
	reuseSource?: Pick<EntitySourceRow, 'id' | 'manifest_path' | 'source_root'>
	onReuseScanDone?: () => Promise<void>
	onChunkDone?: (progress: { done: number; total: number }) => Promise<void>
	allTargets: Array<PublishedPackageArtifactBuildTarget>
	stagingKey: string
}): Effect.fn.Return<RepoCheckResult, unknown> {
	const { allTargets, stagingKey } = input
	const reusable = new Set<PublishedPackageArtifactBuildTarget>()
	const { reuseSource, onReuseScanDone, onChunkDone } = input
	if (reuseSource) {
		const scan = yield* input.runner.reuseScan({
			stagingKey,
			userId: input.userId,
			source: {
				id: reuseSource.id,
				manifest_path: reuseSource.manifest_path,
				source_root: reuseSource.source_root,
			},
			targets: allTargets,
		})
		if (!scan.ok) return { kind: 'bundle', ok: false, message: scan.message }
		for (const index of scan.reusableIndexes) {
			const target = allTargets[index]
			if (target) reusable.add(target)
		}
		if (onReuseScanDone)
			yield* notifyProgress('onReuseScanDone', onReuseScanDone)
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
	const failures: Array<string> = []
	let platformError: unknown = null
	let built = 0
	const totalChunks = chunkArtifactTargetsPerIsolate(targets).length
	let doneChunks = 0
	if (onChunkDone) {
		yield* notifyProgress('onChunkDone', () =>
			onChunkDone({ done: 0, total: totalChunks }),
		)
	}
	yield* runIsolatedArtifactRebuildWaves({
		targets,
		runChunk: (chunk) =>
			input.runner.buildCheck({
				stagingKey,
				userId: input.userId,
				baseUrl: input.baseUrl,
				...(input.rootPackageId ? { rootPackageId: input.rootPackageId } : {}),
				targets: chunk,
			}),
		beforeNextWave: () => input.runner.touch(stagingKey),
		recordChunk: (chunk, result) => {
			doneChunks += 1
			// Progress is best effort and must not hold up or fail the build.
			if (onChunkDone) {
				const progress = { done: doneChunks, total: totalChunks }
				// effect-migration: needs packages/worker/src/repo/isolated-artifact-rebuild.ts:runIsolatedArtifactRebuildWaves Effectful recordChunk for best-effort progress.
				void runEdge(
					notifyProgress('onChunkDone', () => onChunkDone(progress)).pipe(
						Effect.ignore,
					),
				)
			}
			if (result.status === 'rejected') {
				platformError ??= result.reason
				return true
			}
			const before = failures.length
			for (const targetResult of result.value.results) {
				if (targetResult.ok) built += 1
				else {
					failures.push(
						describeFailedTarget(targetResult.target, targetResult.message),
					)
				}
			}
			if (result.value.results.length === 0 && !result.value.ok) {
				for (const target of chunk) {
					failures.push(describeFailedTarget(target, result.value.message))
				}
			}
			return failures.length > before
		},
	})
	if (platformError !== null) return yield* Effect.fail(platformError)
	if (failures.length > 0) {
		return {
			kind: 'bundle',
			ok: false,
			message: `The published artifact rebuild would fail, so the publish would too. ${failures.join('; ')}`,
		}
	}
	const isolates = totalChunks
	return {
		kind: 'bundle',
		ok: true,
		message: `Built all ${built} runtime artifact(s) the way the publish rebuild does (${isolates} isolate(s), up to ${isolatedArtifactRebuildChunkSize} distinct builds per isolate); nothing was saved.${reusedNote}`,
	}
})
