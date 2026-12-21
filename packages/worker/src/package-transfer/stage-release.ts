import type { PackageTransferTimings } from './timings.ts'
import { PublishedPayloadLimitError } from '#worker/package-runtime/published-payload-kv.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { z } from 'zod'
import {
	isDeadlineExceededError,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { runWithoutRequestPermissions } from '#worker/authorization/authorize.ts'
import {
	packageSourceFiles,
	preparePinnedStagedCredentialNeeds,
	PublishedCredentialNeedsMissingError,
	StagedCredentialVerificationError,
	storePublishedCredentialNeeds,
	UnresolvedStagedCredentialDependencyError,
} from '#worker/credentials/credential-needs-closure.ts'
import { storePublishedCredentialStamp } from '#worker/credentials/credential-stamp-store.ts'
import type { StagedCredentialImport } from '#worker/package-runtime/module-graph-workspace.ts'
import {
	loadStagedTransferPackages,
	StagedTransferPackageUnavailable,
	type StagedTransferPackageRef,
} from '#worker/package-runtime/staged-transfer-packages.ts'
import {
	runWithStagedTransferPackages,
	type StagedTransferPackage,
} from '#worker/package-runtime/staged-transfer-overlay.ts'
import { PublishedSourceUnavailableError } from '#worker/repo/published-source.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import { summarizeInvocationError } from '#worker/package-invocations/invocation-error-summary.ts'
import { getSavedPackageBySourceId } from '#worker/package-registry/repo.ts'
import { resolveSavedPackageImport } from '#worker/package-runtime/package-import-resolution.ts'
import {
	collectPublishedPackageArtifactTargets,
	loadPublishedBundleArtifactByIdentity,
	type PublishedPackageArtifactBuildTarget,
} from '#worker/package-runtime/published-bundle-artifacts.ts'
import {
	readPublishedSourceSnapshot,
	type BundleArtifactKind,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	getEntitySourceById,
	readEntitySourceById,
} from '#worker/repo/entity-sources.ts'
import { putStagedJson } from '#worker/repo/chunked-kv-staging.ts'
import {
	chunkArtifactTargetsPerIsolate,
	createIsolatedArtifactRebuildRunner,
	createStagingRefresher,
	isolatedArtifactRebuildStagingTtlSeconds,
} from '#worker/repo/isolated-artifact-rebuild.ts'
import { runPackageCheckArtifactBuild } from '#worker/repo/package-check-artifact-build.ts'
import { normalizeRepoWorkspacePath } from '#worker/repo/manifest.ts'
import { listPublishedBundleArtifactsBySourceId } from '#worker/repo/published-bundle-artifacts-repo.ts'
import {
	PackageTransferGitPreconditionError,
	PackageTransferSourceBranchMismatchError,
	stagePackageTransferCommit,
} from '#worker/repo/published-source-sync.ts'
import type { VerifiedDependencyRewrite } from './dependency-rewrites.ts'
import type { TransferStagingFailure } from './approval-disposition.ts'
import {
	rewriteTransferRelease,
	usesTransferDependencyRewrite,
} from './renamed-release.ts'
import { UnverifiedTransferEventDispatch } from './rewrite-event-dispatch.ts'
import { StagedTransferCredentialNeedsUnavailable } from './staged-credential-needs.ts'

const transferSnapshotMaxMiB = 16
const transferSnapshotMaxBytes = transferSnapshotMaxMiB * 1024 * 1024
const transferMaxArtifactTargets = 128
const backgroundTransferMaxArtifactTargets = 512
const backgroundTransferWaveBuilds = 8
const backgroundTransferWaveConcurrency = 3

export type TransferStageCheckpoint = <T>(
	name: string,
	work: () => Promise<T>,
) => Promise<T>

export class TransferCheckpointRefused extends McpCallerError {}

export type TransferStage = {
	packageId: string
	sourceId: string
	repoId: string
	expectedHead: string
	requireServingHead?: boolean
	commit: string
	ref: string
	branch: string
	contentHash: string
	refHash: string
	filesKey: string
	expiresAt: number
	bundles: Array<{
		target: PublishedPackageArtifactBuildTarget
		key: string
		sha256: string
	}>
}

export type TransferStageFailure = {
	failure: TransferStagingFailure
	message?: string
	stagingMessage?: string
	build_diagnostic?: {
		code: 'target_dependency_unavailable' | 'artifact_build_error'
		message: string
	}
}

export function subscriberRevisionRefusal(
	targetName: string,
): TransferStageFailure {
	return {
		failure: 'renamed_source_invalid',
		message: `The published revision for ${targetName} does not match the reviewed serving revision. Resolve any pending publish, then run a fresh dry run.`,
	}
}

function renamedBuildFailure(error: unknown): TransferStageFailure {
	const report = getErrorMessage(error)
	const missingDependencies = [
		...new Set(
			Array.from(
				report.matchAll(
					/Saved package "(@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*)" was not found in this org\./giu,
				),
				(match) => match[1]!,
			),
		),
	].toSorted()
	const missingSummary =
		missingDependencies.length === 1
			? `Dependency "${missingDependencies[0]}" could not be resolved in the target organization.`
			: `Dependencies ${missingDependencies.map((name) => `"${name}"`).join(', ')} could not be resolved in the target organization.`
	return {
		failure: 'renamed_build_failed',
		build_diagnostic:
			missingDependencies.length > 0
				? {
						code: 'target_dependency_unavailable',
						message:
							summarizeInvocationError(`${missingSummary} ${report}`) ??
							missingSummary,
					}
				: {
						code: 'artifact_build_error',
						message:
							summarizeInvocationError(error) ??
							'The renamed package artifacts could not be built.',
					},
	}
}

const pinnedDependencies = z.array(
	z.object({
		sourceId: z.string().min(1),
		packageName: z.string().min(1).optional(),
		transitive: z.boolean().optional(),
	}),
)

async function pinnedDependenciesStayingInSource(input: {
	db: D1Database
	sourceId: string
	publishedCommit: string
	invalidateArtifactsBefore?: string
	includeTransitive?: boolean
	servingEnv?: Env
	fromId: OwnerId
	toId: OwnerId
	renames: ReadonlyMap<string, string>
	requiredRewriteSources?: ReadonlySet<string>
}) {
	const names = new Set<string>()
	const artifacts = await listPublishedBundleArtifactsBySourceId(
		input.db,
		input.fromId,
		input.sourceId,
	)
	const pins = new Map<string, Set<string>>()
	for (const artifact of artifacts) {
		try {
			let dependencies: unknown
			if (artifact.publishedCommit === input.publishedCommit) {
				if (
					input.invalidateArtifactsBefore &&
					artifact.updatedAt < input.invalidateArtifactsBefore
				)
					continue
				dependencies = JSON.parse(artifact.dependenciesJson)
			} else {
				if (!input.servingEnv) continue
				const loaded = await loadPublishedBundleArtifactByIdentity({
					env: input.servingEnv,
					userId: input.fromId,
					sourceId: input.sourceId,
					kind: artifact.artifactKind as BundleArtifactKind,
					artifactName: artifact.artifactName,
					entryPoint: artifact.entryPoint,
					commit: input.publishedCommit,
				})
				const payload = loaded?.artifact
				if (
					!payload ||
					(input.invalidateArtifactsBefore &&
						payload.createdAt < input.invalidateArtifactsBefore)
				)
					continue
				dependencies = payload.dependencies
			}
			for (const pin of pinnedDependencies.parse(dependencies)) {
				if (
					pin.sourceId === input.sourceId ||
					(pin.transitive && !input.includeTransitive)
				)
					continue
				const pinnedNames = pins.get(pin.sourceId) ?? new Set<string>()
				if (pin.packageName) pinnedNames.add(pin.packageName)
				pins.set(pin.sourceId, pinnedNames)
			}
		} catch (error) {
			if (input.includeTransitive) throw error
			reportHandledError('read-renamed-transfer-dependency-pins', error)
		}
	}
	for (const [sourceId, pinnedNames] of pins) {
		const ownerPackage = await getSavedPackageBySourceId(input.db, {
			userId: input.fromId,
			sourceId,
		})
		if (ownerPackage && input.requiredRewriteSources?.has(ownerPackage.name))
			names.add(ownerPackage.name)
		for (const name of pinnedNames) {
			if (input.requiredRewriteSources?.has(name)) names.add(name)
		}
		if (!ownerPackage || input.renames.has(ownerPackage.name)) continue
		if (pinnedNames.size === 0) pinnedNames.add(ownerPackage.name)
		for (const packageName of pinnedNames) {
			const resolved = await runWithoutRequestPermissions(() =>
				resolveSavedPackageImport({
					db: input.db,
					userId: input.toId,
					specifier: { packageName, exportName: '.' },
				}),
			)
			if (!resolved) names.add(packageName)
		}
	}
	return [...names].sort()
}

function pinnedDependencyRefusal(
	names: ReadonlyArray<string>,
	targetName: string,
) {
	return {
		failure: 'pinned_dependency_stays_in_source',
		message: `${targetName} has pinned dependencies unavailable in the target organization: ${names.join(', ')}. Fork them into the target organization and repoint the imports, or include the dependencies in the transfer batch.`,
	} satisfies TransferStageFailure
}

export async function checkUnstagedTransferDependencies(input: {
	env: Env
	sourceId: string
	from: { id: OwnerId }
	to: { id: OwnerId }
	targetName: string
	renames: ReadonlyMap<string, string>
	rewriteSources?: ReadonlySet<string>
}) {
	const { env, sourceId } = input
	const source = await getEntitySourceById(env.APP_DB, sourceId)
	if (!source || source.user_id !== input.from.id) return null
	const names = new Set<string>()
	for (const publishedCommit of new Set([
		source.published_commit,
		source.serving_commit,
	])) {
		if (!publishedCommit) continue
		const snapshot = await readPublishedSourceSnapshot({
			env,
			sourceId,
			publishedCommit,
			maxBytes: transferSnapshotMaxBytes,
		})
		if (
			input.rewriteSources?.size &&
			snapshot &&
			(await usesTransferDependencyRewrite(
				transferSnapshotRepoFiles(source, snapshot.files),
				source.manifest_path,
				input.rewriteSources,
			))
		) {
			return {
				failure: 'renamed_build_failed',
				message: `A staged release for ${input.targetName} is required to rewrite dependencies. Fix the release failure and run a fresh dry run.`,
			} satisfies TransferStageFailure
		}
		const stays = await pinnedDependenciesStayingInSource({
			db: env.APP_DB,
			sourceId,
			publishedCommit,
			invalidateArtifactsBefore: snapshot?.invalidateArtifactsBefore,
			includeTransitive: true,
			servingEnv:
				publishedCommit === (source.serving_commit ?? source.published_commit)
					? env
					: undefined,
			fromId: input.from.id,
			toId: input.to.id,
			renames: input.renames,
			requiredRewriteSources: input.rewriteSources,
		})
		for (const name of stays) names.add(name)
	}
	return names.size
		? pinnedDependencyRefusal([...names].sort(), input.targetName)
		: null
}

type StageRenamedTransferReleaseInput = {
	env: Env
	baseUrl: string
	packageId: string
	sourceId: string
	from: { id: OwnerId; slug: string }
	to: { id: OwnerId; slug: string }
	targetName: string
	renames: ReadonlyMap<string, string>
	rewriteTargets?: ReadonlyMap<string, VerifiedDependencyRewrite>
	subscriptions?: ReadonlyMap<string, string>
	subscriberCommit?: string
	requiredEmittedTopics?: ReadonlyArray<string>
	signal?: AbortSignal
	timings?: PackageTransferTimings
	serialBuildChunks?: boolean
	checkpoint?: TransferStageCheckpoint
	dryRunJobId?: string
	stagingTtlSeconds?: number
	/** Staged releases of co-moving packages this one imports. */
	stagedDependencies?: ReadonlyArray<StagedTransferPackageRef>
}

/**
 * Stages `input.packageId` renamed for the target org. Imports of co-moving
 * packages in `stagedDependencies` build against their staged releases, which
 * apply saves in the target in the same batch. An unavailable staged
 * dependency returns `renamed_build_failed` before building the importer.
 */
export async function stageRenamedTransferRelease(
	input: StageRenamedTransferReleaseInput,
): Promise<{ stage: TransferStage } | TransferStageFailure> {
	const refs = input.stagedDependencies ?? []
	if (refs.length === 0) return await stageRelease(input)
	let staged: Array<StagedTransferPackage>
	try {
		staged = await loadStagedTransferPackages({
			env: input.env,
			toOwnerId: input.to.id,
			refs,
		})
	} catch (error) {
		input.signal?.throwIfAborted()
		if (!(error instanceof StagedTransferPackageUnavailable))
			reportHandledError('load-staged-transfer-dependencies', error)
		return {
			failure: 'renamed_build_failed',
			message:
				error instanceof StagedTransferPackageUnavailable
					? error.message
					: `Could not load the staged releases of the co-moving packages ${input.targetName} imports. Run a fresh dry run.`,
		}
	}
	return await runWithStagedTransferPackages(input.to.id, staged, () =>
		stageRelease(input),
	)
}

async function stageRelease(
	input: StageRenamedTransferReleaseInput,
): Promise<{ stage: TransferStage } | TransferStageFailure> {
	const { env } = input
	const stagingTtlSeconds =
		input.stagingTtlSeconds ?? isolatedArtifactRebuildStagingTtlSeconds
	let failure: TransferStagingFailure = 'published_source_read_failed'
	try {
		const readSource =
			input.subscriberCommit === undefined
				? getEntitySourceById
				: readEntitySourceById
		const source = await readSource(env.APP_DB, input.sourceId)
		if (
			!source ||
			source.user_id !== input.from.id ||
			!source.published_commit
		) {
			return { failure: 'no_published_source' }
		}
		const publishedCommit = source.published_commit
		if (
			input.subscriberCommit !== undefined &&
			(source.published_commit !== input.subscriberCommit ||
				(source.serving_commit ?? source.published_commit) !==
					input.subscriberCommit)
		)
			return subscriberRevisionRefusal(input.targetName)
		const snapshot = await readPublishedSourceSnapshot({
			env,
			sourceId: source.id,
			publishedCommit: source.published_commit,
			maxBytes: transferSnapshotMaxBytes,
		})
		if (!snapshot) return { failure: 'no_published_source' }
		input.signal?.throwIfAborted()
		const stays = await pinnedDependenciesStayingInSource({
			db: env.APP_DB,
			sourceId: source.id,
			publishedCommit: source.published_commit,
			invalidateArtifactsBefore: snapshot.invalidateArtifactsBefore,
			fromId: input.from.id,
			toId: input.to.id,
			renames: input.renames,
		})
		if (stays.length > 0) {
			return pinnedDependencyRefusal(stays, input.targetName)
		}
		failure = 'renamed_source_invalid'
		const rewritten = await rewriteTransferRelease({
			files: transferSnapshotRepoFiles(source, snapshot.files),
			manifestPath: source.manifest_path,
			sourceRoot: source.source_root,
			targetName: input.targetName,
			fromSlug: input.from.slug,
			toSlug: input.to.slug,
			renames: input.renames,
			subscriptions: input.subscriptions,
			requiredEmittedTopics: input.requiredEmittedTopics,
		})
		const targets = collectPublishedPackageArtifactTargets(rewritten.manifest)
		const targetCount = targets.length
		const targetBudget = input.checkpoint
			? backgroundTransferMaxArtifactTargets
			: transferMaxArtifactTargets
		if (targetCount > targetBudget)
			return {
				failure: 'renamed_build_failed',
				message: `The release for ${input.targetName} exceeds the transfer budget of ${targetBudget} build targets.`,
			}
		const { files, manifestContent } = packageSourceFiles({
			source,
			files: rewritten.files,
		})
		if (!manifestContent) return { failure }
		failure = 'renamed_build_failed'
		const runner = createIsolatedArtifactRebuildRunner(env)
		input.signal?.throwIfAborted()
		if (!runner)
			return renamedBuildFailure('The artifact build runner is unavailable.')
		const prefix = input.checkpoint
			? await sha256Hex(
					JSON.stringify([
						'credential-import-evidence-v8',
						input.packageId,
						await fingerprintTransferRelease(
							publishedCommit,
							rewritten.files,
							[],
						),
					]),
				)
			: input.packageId
		const checkpoint = async <T>(
			name: string,
			work: () => Promise<T>,
			onError?: (error: unknown) => void,
		) => {
			if (!input.checkpoint) return await work()
			try {
				return await input.checkpoint(name, work)
			} catch (error) {
				input.signal?.throwIfAborted()
				onError?.(error)
				if (error instanceof TransferCheckpointRefused) throw error
				throw new TransferCheckpointRefused(
					'Transfer refused: a staging checkpoint did not finish. No fingerprint was issued.',
				)
			}
		}
		const { stagingKey, expiresAt } = await checkpoint(
			`${prefix}-tree`,
			async () => ({
				expiresAt: Date.now() + stagingTtlSeconds * 1_000,
				stagingKey: await runner.stage({
					userId: input.to.id,
					sourceFiles: files,
					stagingTtlSeconds,
				}),
			}),
		)
		const bundles: TransferStage['bundles'] = []
		const credentialImportGraphs: Array<Array<StagedCredentialImport>> = []
		const stagedDependencyPins = new Map<
			string,
			{ sourceId: string; publishedCommit: string; transitive?: true }
		>()
		const waves = input.checkpoint
			? chunkArtifactTargetsPerIsolate(targets, backgroundTransferWaveBuilds)
			: [targets]
		const build = input.checkpoint
			? input.timings?.startBuilds(input.packageId, waves.length)
			: undefined
		const finishBuild =
			build?.finish ?? input.timings?.start('builds', input.packageId)
		try {
			input.signal?.throwIfAborted()
			const refreshStaging = createStagingRefresher(
				runner,
				stagingKey,
				stagingTtlSeconds,
			)
			const buildWave = async (
				index: number,
				waveTargets: Array<PublishedPackageArtifactBuildTarget>,
			) => {
				input.signal?.throwIfAborted()
				const step = build?.startStep(index + 1)
				const wave = await checkpoint(
					`${prefix}-build-wave-${index}`,
					async () => {
						const completed: TransferStage['bundles'] = []
						const pins: Array<{
							sourceId: string
							publishedCommit: string
							packageName?: string
							transitive?: true
						}> = []
						const graphs: Array<Array<StagedCredentialImport>> = []
						const unverified = new Set<string>()
						const result = await runPackageCheckArtifactBuild({
							runner,
							stagingKey,
							manifestContent,
							userId: input.to.id,
							baseUrl: input.baseUrl,
							expectedPackageScope: input.to.slug,
							rootPackageId: input.packageId,
							saveStagedBundles: true,
							stagingTtlSeconds,
							refreshStaging,
							stagedPackages: input.stagedDependencies,
							signal: input.signal,
							serialChunks: input.serialBuildChunks,
							...(input.checkpoint
								? {
										targets: waveTargets,
										stagedBundleScope: `wave-${index}`,
										retryStagedWrites: true,
										verifyCredentialImports: true,
										onUnverifiedCredentialPackages: (names: Array<string>) => {
											for (const name of names) unverified.add(name)
										},
									}
								: {}),
							onStagedBundle: (
								target,
								{ key, sha256, dependencyPins, credentialImportGraphs },
							) => {
								completed.push({ target, key, sha256 })
								if (input.checkpoint || input.rewriteTargets?.size)
									pins.push(...dependencyPins)
								if (!input.checkpoint) return
								graphs.push(...(credentialImportGraphs ?? []))
							},
						}).catch((error: unknown) => {
							step?.recordError(error)
							throw error
						})
						if (!result.ok) step?.recordError(result.message)
						if (!result.ok && unverified.size > 0) {
							const diagnostic = renamedBuildFailure(
								result.message,
							).build_diagnostic
							throw new TransferCheckpointRefused(
								`Transfer refused: the artifact build failed: ${diagnostic?.message ?? 'No build diagnostic was available.'} Staging attempted a credential source fallback for ${[...unverified].sort().join(', ')}. If their credential evidence is missing, republish those packages before running a fresh dry run. No fingerprint was issued.`,
							)
						}
						return { result, completed, pins, graphs }
					},
					(error) => {
						step?.recordError(error)
						step?.finish(false)
					},
				)
				if (!wave.result.ok) {
					step?.recordError(wave.result.message)
					step?.finish(false)
					return renamedBuildFailure(wave.result.message)
				}
				if (input.checkpoint && wave.completed.length !== waveTargets.length) {
					step?.recordError('The wave did not stage every artifact target.')
					step?.finish(false)
					return renamedBuildFailure(
						'The wave did not stage every artifact target.',
					)
				}
				step?.finish(true)
				return { wave }
			}
			let failed = false
			const builtWaves = await mapWithConcurrency(
				[...waves.entries()],
				backgroundTransferWaveConcurrency,
				async ([index, waveTargets]) => {
					if (failed) return null
					try {
						const outcome = await buildWave(index, waveTargets)
						if ('failure' in outcome) failed = true
						return outcome
					} catch (error) {
						failed = true
						return { error }
					}
				},
			)
			input.signal?.throwIfAborted()
			for (const built of builtWaves) {
				if (
					built &&
					'error' in built &&
					built.error instanceof TransferCheckpointRefused
				)
					throw built.error
			}
			const pinned = new Map<string, string>()
			for (const built of builtWaves) {
				if (!built) continue
				if ('error' in built) throw built.error
				if ('failure' in built) return built
				const { wave } = built
				for (const {
					sourceId,
					publishedCommit,
					packageName,
					transitive,
				} of wave.pins) {
					const target = packageName && input.rewriteTargets?.get(packageName)
					if (
						target &&
						(target.source_id !== sourceId ||
							target.serving_commit !== publishedCommit)
					) {
						return {
							failure: 'renamed_build_failed',
							message: `Dependency ${packageName} changed while staging ${input.targetName}. Run a fresh dry run.`,
						}
					}
					const previous = pinned.get(sourceId)
					const named = packageName && stagedDependencyPins.get(packageName)
					if (
						(previous !== undefined && previous !== publishedCommit) ||
						(named && named.sourceId !== sourceId)
					)
						throw new TransferCheckpointRefused(
							'Transfer refused: a staged dependency changed revision between builds. No fingerprint was issued.',
						)
					pinned.set(sourceId, publishedCommit)
					if (packageName && (!named || named.transitive))
						stagedDependencyPins.set(packageName, {
							sourceId,
							publishedCommit,
							transitive,
						})
				}
				bundles.push(...wave.completed)
				credentialImportGraphs.push(...(wave.graphs ?? []))
			}
		} catch (error) {
			input.signal?.throwIfAborted()
			if (error instanceof TransferCheckpointRefused) throw error
			reportHandledError(
				'stage-renamed-transfer-build',
				summarizeInvocationError(error) ?? 'The artifact builder failed.',
			)
			return renamedBuildFailure(error)
		} finally {
			finishBuild?.()
			if (!input.checkpoint) await runner.discard(stagingKey)
		}
		return await checkpoint(`${prefix}-release`, async () => {
			input.signal?.throwIfAborted()
			const verified = input.checkpoint
				? await preparePinnedStagedCredentialNeeds({
						env,
						source: { ...source, user_id: input.to.id },
						files: rewritten.files,
						stagedDependencyPins,
						credentialImportGraphs,
						signal: input.signal,
						async rebuildExport({ files, packageId, entryPoint, exportName }) {
							const label = 'package_transfer.credential_export_build'
							try {
								return await withDeadline(
									{ label, timeoutMs: 60_000 },
									async (buildSignal) => {
										const signal = input.signal
											? AbortSignal.any([input.signal, buildSignal])
											: buildSignal
										signal.throwIfAborted()
										const evidenceKey = await runner.stage({
											userId: input.to.id,
											sourceFiles: files,
											stagingTtlSeconds,
										})
										try {
											signal.throwIfAborted()
											const result = await runner.buildCheck({
												stagingKey: evidenceKey,
												userId: input.to.id,
												baseUrl: input.baseUrl,
												rootPackageId: packageId,
												verifyCredentialImports: true,
												...(input.stagedDependencies?.length
													? { stagedPackages: [...input.stagedDependencies] }
													: {}),
												targets: [
													{
														kind: 'importable-module',
														bundleKind: 'importable-module',
														artifactName: exportName,
														entryPoint,
													},
												],
											})
											signal.throwIfAborted()
											const graphs = result.results[0]?.credentialImportGraphs
											return result.ok &&
												result.results[0]?.ok &&
												graphs?.length === 1
												? graphs[0]!
												: null
										} finally {
											await runner.discard(evidenceKey)
										}
									},
								)
							} catch (error) {
								if (isDeadlineExceededError(error) && error.label === label)
									return null
								throw error
							}
						},
					}).catch((error: unknown) => {
						if (
							!(
								error instanceof StagedCredentialVerificationError ||
								error instanceof PublishedCredentialNeedsMissingError ||
								error instanceof PublishedSourceUnavailableError ||
								error instanceof SyntaxError
							)
						)
							throw error
						throw new TransferCheckpointRefused(
							`Transfer refused: ${getErrorMessage(error)} No fingerprint was issued.`,
						)
					})
				: undefined
			const contentHash = await fingerprintTransferRelease(
				publishedCommit,
				rewritten.files,
				bundles,
			)
			const stageId = await sha256Hex(
				JSON.stringify([
					contentHash,
					input.packageId,
					input.dryRunJobId ?? crypto.randomUUID(),
					...(verified ? [verified.digest] : []),
				]),
			)
			const filesKey = `package-transfer:files:${stageId}`
			input.signal?.throwIfAborted()
			await putStagedJson({
				kv: env.BUNDLE_ARTIFACTS_KV,
				key: filesKey,
				value: rewritten.files,
				expirationTtl: stagingTtlSeconds,
			})
			input.signal?.throwIfAborted()
			failure = 'staged_git_ref_unavailable'
			const git = await stagePackageTransferCommit({
				env,
				repoId: source.repo_id,
				publishedCommit,
				contentHash: stageId,
				...(verified ? { credentialNeedsDigest: verified.digest } : {}),
				files: rewritten.files,
				editPaths: rewritten.edits,
				signal: input.signal,
				async beforePush(git) {
					input.signal?.throwIfAborted()
					try {
						await storePublishedCredentialNeeds({
							env,
							source: { ...source, user_id: input.to.id },
							publishedCommit: git.commit,
							files: rewritten.files,
							stagedTransfer: true,
							...(verified ? { verifiedStagedNeeds: verified.needs } : {}),
						})
						await storePublishedCredentialStamp({
							env,
							source: { ...source, user_id: input.to.id },
							publishedCommit: git.commit,
							files: rewritten.files,
						})
					} catch (error) {
						if (error instanceof UnresolvedStagedCredentialDependencyError)
							throw error
						throw new StagedTransferCredentialNeedsUnavailable(
							source.id,
							git.commit,
							error,
						)
					}
					input.signal?.throwIfAborted()
					await env.APP_DB.prepare(
						`INSERT OR IGNORE INTO package_transfer_staged_releases
					(repo_id, ref, source_id, branch, old_commit, staged_commit, expires_at)
					VALUES (?, ?, ?, ?, ?, ?, ?)`,
					)
						.bind(
							source.repo_id,
							git.ref,
							source.id,
							git.branch,
							publishedCommit,
							git.commit,
							expiresAt,
						)
						.run()
				},
			}).catch((error: unknown): TransferStageFailure => {
				if (error instanceof PackageTransferSourceBranchMismatchError)
					return {
						failure: 'staged_git_ref_unavailable',
						stagingMessage:
							'The source default branch does not match the published commit. Publish or reconcile the source branch, then run a fresh dry run.',
					}
				if (error instanceof PackageTransferGitPreconditionError)
					return { failure: 'staged_git_ref_unavailable' }
				if (error instanceof UnresolvedStagedCredentialDependencyError)
					return {
						failure: 'staged_credential_needs_unavailable',
						message: error.message,
					}
				throw error
			})
			if ('failure' in git) return git
			return {
				stage: {
					packageId: input.packageId,
					sourceId: source.id,
					repoId: source.repo_id,
					expectedHead: publishedCommit,
					...(input.subscriberCommit !== undefined && {
						requireServingHead: true,
					}),
					...git,
					contentHash,
					refHash: stageId,
					filesKey,
					expiresAt,
					bundles,
				},
			}
		})
	} catch (error) {
		input.signal?.throwIfAborted()
		if (error instanceof TransferCheckpointRefused) throw error
		if (error instanceof UnverifiedTransferEventDispatch)
			return { failure: 'renamed_source_invalid', message: error.message }
		if (error instanceof PublishedPayloadLimitError)
			return {
				failure: 'published_source_read_failed',
				message: `Could not verify retained bundle dependencies for ${input.targetName}: the published release exceeds the ${transferSnapshotMaxMiB} MiB transfer staging budget.`,
			}
		reportHandledError(
			'stage-renamed-transfer-release',
			failure === 'renamed_build_failed'
				? (summarizeInvocationError(error) ?? 'The artifact builder failed.')
				: error,
		)
		if (error instanceof StagedTransferCredentialNeedsUnavailable)
			return {
				failure: 'staged_credential_needs_unavailable',
				message: error.message,
			}
		return failure === 'renamed_build_failed'
			? renamedBuildFailure(
					'Could not stage the package source for the artifact build.',
				)
			: { failure }
	}
}

export function transferSnapshotRepoFiles(
	source: Parameters<typeof packageSourceFiles>[0]['source'],
	files: Record<string, string>,
) {
	const root = normalizeRepoWorkspacePath(source.source_root).replace(
		/\/+$/,
		'',
	)
	if (!root || typeof files[source.manifest_path] === 'string') return files
	const local = packageSourceFiles({ source, files })
	if (!local.manifestContent) return files
	return Object.fromEntries(
		Object.entries(local.files).map(([path, content]) => [
			`${root}/${normalizeRepoWorkspacePath(path)}`,
			content,
		]),
	)
}

export async function fingerprintTransferRelease(
	parent: string,
	files: Record<string, string>,
	bundles: TransferStage['bundles'],
) {
	return await sha256Hex(
		JSON.stringify([
			parent,
			Object.entries(files).toSorted(([a], [b]) => a.localeCompare(b)),
			bundles
				.map(({ target, sha256 }) => JSON.stringify([target, sha256]))
				.toSorted(),
		]),
	)
}
