// effect-edge: snapshot workspace and external publish callbacks require Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { errorCauseChainIncludes } from '@kody-internal/shared/error-message.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { shouldStoreArtifactBlobAsLatin1 } from '#universal/package-file-media.ts'
import { isDurableObjectIsolateResourceLimitResetMessage } from '#worker/sentry-options.ts'
import { optionalOrgAuditWriter } from '#worker/orgs/org-audit.ts'
import {
	requireCredentialNeedsApproval,
	type CredentialNeedsApprovalRequired,
	type PausedExternalPublish,
	type PausedSessionPublish,
} from '#worker/credentials/credential-needs-approval.ts'
import { storePublishedCredentialNeeds } from '#worker/credentials/credential-needs-closure.ts'
import { storePublishedCredentialStamp } from '#worker/credentials/credential-stamp-store.ts'
import { loadCredentialAllowedPackagesPublishWarningNotice } from '#worker/credentials/credential-allowed-packages-publish-warning.ts'
import { loadSecretMountCompatNotice } from '#worker/package-runtime/secret-mount-compat.ts'
import {
	hasPublishedRuntimeArtifacts,
	loadPublishedSourceSnapshot,
	publishedSourceSnapshotFilesMatch,
	writePublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { refreshSavedPackageProjection } from '#worker/package-registry/service.ts'
import type {
	AuthoredPackageJson,
	PackageCredentialSlot,
} from '#worker/package-registry/types.ts'
import { runAuthoringPublishChecks } from './authoring-publish-checks.ts'
import {
	runRepoChecks,
	type RepoCheckKind,
	type RepoCheckResult,
} from './checks.ts'
import { credentialPatternNoticeForFiles } from './credential-pattern-check.ts'
import {
	authoringChecksResourceLimitMessage,
	isolatedCheckStagingKeyBelongsToUser,
	isolatedCheckStagingKeyForUser,
	readLastCheckStep,
} from './isolated-check-phases.ts'
import {
	publishComputeLimitMessage,
	type RepoCheckStep,
} from './isolated-runner-limit-message.ts'
import { normalizeRepoWorkspacePath } from './manifest.ts'
import { isTypeDeclarationFilePath } from '#worker/package-runtime/static-kody-imports.ts'
import { partitionKodyIgnoredFiles } from './kodyignore.ts'
import {
	publishSizeHints,
	type PublishSizeHints,
} from './publish-size-hints.ts'
import type { PublishPhaseTimings } from './publish-phase-timing.ts'
import type { EntitySourceRow } from './types.ts'
import type { PackageAppProfileReconcileResult } from '#worker/package-runtime/package-app-profile-publish.ts'

/**
 * Heavy publish work (checks, credential scans and stamps, credential-needs
 * closures, the published snapshot write, and the saved-package projection)
 * runs in fresh, throwaway `REPO_SESSION` isolates instead of the session /
 * external-publish Durable Object (kody-hq/kody#4078). The coordinating
 * Durable Object keeps only locking, session state, and git refs.
 *
 * Each step gets its own isolate, so each step gets its own CPU and memory
 * budget: a large package can no longer stack every scan into one isolate
 * and trip the Durable Object CPU limit on every retry. The file tree is
 * staged once in KV (chunked, short TTL) and each step reads it by key, so
 * RPC payloads stay small.
 */

const stagingTtlSeconds = 15 * 60
/** Below the 25 MiB KV value limit, with headroom. */
const stagingChunkMaxBytes = 20 * 1024 * 1024

type StagedPublishWorkManifest = {
	version: 1
	chunkCount: number
	byteLength: number
	kodyIgnoredDeclarationFiles?: Array<string>
}

/**
 * The tree every publish work step reads: `.kodyignore` already applied, so
 * ignored files are never staged, loaded, or counted by a step isolate.
 */
export type PublishWorkTree = {
	/** Repo-relative snapshot files `.kodyignore` keeps. */
	files: Record<string, string>
	/**
	 * Source-root-relative `.d.ts` paths `.kodyignore` dropped, so checks can
	 * still warn that the typecheck runs without them.
	 */
	kodyIgnoredDeclarationFiles: Array<string>
}

/** Ignored declaration files from a list of `.kodyignore`d paths. */
export function publishWorkIgnoredDeclarationFiles(
	ignoredPaths: Iterable<string>,
) {
	return [...ignoredPaths].filter((path) => isTypeDeclarationFilePath(path))
}

/** Applies the package's `.kodyignore` before a tree is staged. */
export function createPublishWorkTree(input: {
	files: Record<string, string>
	sourceRoot: string
}): PublishWorkTree {
	const { kept, ignoredPaths } = partitionKodyIgnoredFiles(
		input.files,
		input.sourceRoot,
	)
	return {
		files: kept,
		kodyIgnoredDeclarationFiles:
			publishWorkIgnoredDeclarationFiles(ignoredPaths),
	}
}

function stagingChunkKey(stagingKey: string, index: number) {
	return `${stagingKey}:chunk:${index}`
}

/**
 * Stage a file tree in KV for publish work isolates. Publish snapshots can be
 * up to the Artifacts pack ceiling, past one KV value, so the encoded JSON is
 * split into byte chunks under a small manifest entry.
 */
const publishIo = <A>(operation: string, work: () => PromiseLike<A>) =>
	outbound(operation, work, { timeout: Number.POSITIVE_INFINITY }).pipe(
		Effect.mapError(outboundCause),
	)

export const stagePublishWorkFiles = Effect.fn(
	'publish-work.stagePublishWorkFiles',
)(function* (input: {
	kv: KVNamespace
	userId: string
	tree: PublishWorkTree
}) {
	const stagingKey = isolatedCheckStagingKeyForUser(input.userId)
	const bytes = new TextEncoder().encode(JSON.stringify(input.tree.files))
	const chunkCount = Math.max(
		1,
		Math.ceil(bytes.byteLength / stagingChunkMaxBytes),
	)
	for (let index = 0; index < chunkCount; index += 1) {
		const chunk = bytes.slice(
			index * stagingChunkMaxBytes,
			(index + 1) * stagingChunkMaxBytes,
		)
		yield* publishIo('KV.put.publishWorkChunk', () =>
			input.kv.put(stagingChunkKey(stagingKey, index), chunk.buffer, {
				expirationTtl: stagingTtlSeconds,
			}),
		)
	}
	const manifest: StagedPublishWorkManifest = {
		version: 1,
		chunkCount,
		byteLength: bytes.byteLength,
		...(input.tree.kodyIgnoredDeclarationFiles.length > 0
			? { kodyIgnoredDeclarationFiles: input.tree.kodyIgnoredDeclarationFiles }
			: {}),
	}
	yield* publishIo('KV.put.publishWorkManifest', () =>
		input.kv.put(stagingKey, JSON.stringify(manifest), {
			expirationTtl: stagingTtlSeconds,
		}),
	)
	return stagingKey
})

export const loadStagedPublishWorkFiles = Effect.fn(
	'publish-work.loadStagedPublishWorkFiles',
)(function* (input: {
	kv: KVNamespace
	stagingKey: string
}): Effect.fn.Return<PublishWorkTree | null, unknown> {
	const manifest = yield* publishIo('KV.get.publishWorkManifest', () =>
		input.kv.get<StagedPublishWorkManifest>(input.stagingKey, 'json'),
	)
	if (!manifest || manifest.version !== 1) return null
	const bytes = new Uint8Array(manifest.byteLength)
	let offset = 0
	for (let index = 0; index < manifest.chunkCount; index += 1) {
		const chunk = yield* publishIo('KV.get.publishWorkChunk', () =>
			input.kv.get(stagingChunkKey(input.stagingKey, index), 'arrayBuffer'),
		)
		if (!chunk) return null
		bytes.set(new Uint8Array(chunk), offset)
		offset += chunk.byteLength
	}
	if (offset !== manifest.byteLength) return null
	return {
		files: (yield* Effect.try({
			try: () => JSON.parse(new TextDecoder().decode(bytes)),
			catch: (error) => error,
		})) as Record<string, string>,
		kodyIgnoredDeclarationFiles: manifest.kodyIgnoredDeclarationFiles ?? [],
	}
})

const discardStagedPublishWorkFiles = Effect.fn(
	'publish-work.discardStagedPublishWorkFiles',
)(function* (input: { kv: KVNamespace; stagingKey: string }) {
	yield* Effect.gen(function* () {
		const manifest = yield* publishIo('KV.get.publishWorkManifest', () =>
			input.kv.get<StagedPublishWorkManifest>(input.stagingKey, 'json'),
		)
		yield* publishIo('KV.delete.publishWorkManifest', () =>
			input.kv.delete(input.stagingKey),
		)
		for (let index = 0; index < (manifest?.chunkCount ?? 0); index += 1) {
			yield* publishIo('KV.delete.publishWorkChunk', () =>
				input.kv.delete(stagingChunkKey(input.stagingKey, index)),
			)
		}
	}).pipe(Effect.ignore)
})

function isSnapshotBinaryFile(path: string, content: string) {
	return content.includes('\0') || shouldStoreArtifactBlobAsLatin1(path)
}

/**
 * Check workspace over a snapshot file map (`bytesToSnapshotString`
 * encoding), read in place rather than copied. Binary blobs read as empty
 * and stat by size, the same shape `packageCheck` (`kody dev check`)
 * checks, so publish and dev check agree.
 */
export function createPublishSnapshotCheckWorkspace(
	files: Record<string, string>,
) {
	const snapshotFile = (path: string) => {
		const normalized = normalizeRepoWorkspacePath(path)
		return Object.hasOwn(files, normalized)
			? { path: normalized, content: files[normalized] ?? '' }
			: null
	}
	return {
		readFile: (path: string) =>
			runEdge(
				Effect.sync(() => {
					const file = snapshotFile(path)
					if (!file) return null
					return isSnapshotBinaryFile(file.path, file.content)
						? ''
						: file.content
				}),
			),
		stat: (path: string) =>
			runEdge(
				Effect.sync(() => {
					const file = snapshotFile(path)
					if (!file || !isSnapshotBinaryFile(file.path, file.content))
						return null
					return { size: file.content.length }
				}),
			),
		glob: () =>
			runEdge(
				Effect.sync(() =>
					Object.keys(files).map((path) => ({
						path,
						type: 'file' as const,
					})),
				),
			),
	}
}

export type PublishWorkChecksInput = {
	/** Paths relative to the staged tree root (repo-relative). */
	manifestPath: string
	sourceRoot: string
	baseUrl: string
	sourceId?: string
	expectedPackageScope?: string
	/**
	 * `authoring`: the authoring publish checks (`runAuthoringPublishChecks`).
	 * `session`: `runRepoChecks` with the session lane's options.
	 */
	mode: 'authoring' | 'session'
	deferBundleCheckToRebuild?: boolean
	typecheckRanOffWorker?: boolean
	requirePackageDocs?: boolean
	enforceCredentialStamp?: boolean
}

export type PublishWorkChecksResult = {
	ok: boolean
	results: Array<RepoCheckResult>
	manifest: AuthoredPackageJson | null
	phaseTimings?: PublishPhaseTimings
}

export type PublishWorkNoticesInput = {
	source: EntitySourceRow
	nextCommit: string
	baseUrl: string
	includePatternNotice?: boolean
	slots?: Record<string, PackageCredentialSlot>
}

export type PublishWorkNotices = {
	patternNotice: string | null
	secretMountCompat: string | null
	allowedPackagesPublishNotice: string | null
}

export type PublishWorkApprovalInput = {
	source: EntitySourceRow
	pendingCommit: string
	requestedByUserId?: string | null
	pausedSession?: PausedSessionPublish
	pausedExternalPublish?: PausedExternalPublish
}

export type PublishWorkProjectionInput = {
	source: EntitySourceRow
	baseUrl: string
	rebuildArtifacts: boolean
	firstPublish: boolean
	creatorUserId: string | null
	creatorProfileId?: string | null
	/** False for a same-commit finalize, which is not a new publish. */
	writeAudit: boolean
	auditUserId: string | null
}

type PublishWorkOps = {
	checks: { input: PublishWorkChecksInput; result: PublishWorkChecksResult }
	notices: { input: PublishWorkNoticesInput; result: PublishWorkNotices }
	approval: {
		input: PublishWorkApprovalInput
		result: CredentialNeedsApprovalRequired | null
	}
	'write-snapshot': {
		input: { source: EntitySourceRow; publishedCommit: string }
		result: { written: boolean }
	}
	'store-credential-needs': {
		input: { source: EntitySourceRow; publishedCommit: string }
		result: null
	}
	'store-credential-stamp': {
		input: { source: EntitySourceRow; publishedCommit: string }
		result: { stamped: boolean }
	}
	'refresh-projection': { input: PublishWorkProjectionInput; result: null }
	'refresh-already-published-snapshot': {
		input: { source: EntitySourceRow; publishedCommit: string }
		result: { forceArtifactRebuild: boolean }
	}
	'package-app-profile': {
		input: PublishWorkPackageAppProfileInput
		result: PackageAppProfileReconcileResult
	}
}

export type PublishWorkPackageAppProfileInput = {
	source: EntitySourceRow
	publishedCommit: string
	publisherId: string
	baseUrl: string
}

export type PublishWorkOp = keyof PublishWorkOps

export type PublishWorkRequest = {
	[Op in PublishWorkOp]: {
		op: Op
		stagingKey: string
		userId: OwnerId
		input: PublishWorkOps[Op]['input']
	}
}[PublishWorkOp]

type PublishWorkRequestFor<Op extends PublishWorkOp> = Extract<
	PublishWorkRequest,
	{ op: Op }
>

export type PublishWorkResult<Op extends PublishWorkOp> =
	PublishWorkOps[Op]['result']

export type ExternalRefCloneRequest = {
	userId: OwnerId
	source: EntitySourceRow
	commit: string
	/** Branch to clone instead of the default branch; `expectedHead` is its tip. */
	branch?: string
	expectedHead?: string | null
	/** Published commit to test ancestry against before the clone is dropped. */
	previousCommit: string | null
}

export type ExternalRefCloneResult = {
	stagingKey: string
	headCommit: string | null
	/** Null when `previousCommit` was null or equal to `commit`. */
	isFastForward: boolean | null
	phaseTimings: PublishPhaseTimings
}

/** Clone + collect (`.kodyignore` applied), run wherever the runner runs it. */
export type ExternalRefCloneFiles = (
	request: ExternalRefCloneRequest,
) => Effect.Effect<
	{
		tree: PublishWorkTree
		headCommit: string | null
		isFastForward: boolean | null
		phaseTimings: PublishPhaseTimings
	},
	unknown
>

/**
 * The heavy publish steps over one staged file tree. External publish,
 * session publish, and finalize call these instead of the scans directly.
 */
export type PublishHeavyWork = {
	runChecks(input: PublishWorkChecksInput): Promise<PublishWorkChecksResult>
	loadNotices(input: PublishWorkNoticesInput): Promise<PublishWorkNotices>
	requireApproval(
		input: PublishWorkApprovalInput,
	): Promise<CredentialNeedsApprovalRequired | null>
	writeSnapshot(input: {
		source: EntitySourceRow
		publishedCommit: string
	}): Promise<{ written: boolean }>
	storeCredentialNeeds(input: {
		source: EntitySourceRow
		publishedCommit: string
	}): Promise<void>
	storeCredentialStamp(input: {
		source: EntitySourceRow
		publishedCommit: string
	}): Promise<{ stamped: boolean }>
	refreshProjection(input: PublishWorkProjectionInput): Promise<void>
	refreshAlreadyPublishedSnapshot(input: {
		source: EntitySourceRow
		publishedCommit: string
	}): Promise<{ forceArtifactRebuild: boolean }>
	reconcilePackageAppProfile(
		input: PublishWorkPackageAppProfileInput,
	): Promise<PackageAppProfileReconcileResult>
}

/**
 * Inline implementation over files already in this isolate. Worker-side
 * callers (published source sync, ref repair) use it, and publish work
 * isolates run it for the one step they were started for.
 *
 * `publishedFiles` is the `.kodyignore`-filtered published set, and checks
 * read it too (or `checkWorkspace`). `kodyIgnoredDeclarationFiles` names the
 * `.d.ts` files filtering dropped, for the typecheck warning.
 */
export function createInlinePublishHeavyWork(input: {
	env: Env
	userId?: OwnerId
	publishedFiles: Record<string, string>
	/** Source root the published set is keyed under, for scans. */
	publishedFilesSourceRoot?: string
	kodyIgnoredDeclarationFiles?: Array<string>
	checkWorkspace?: Parameters<typeof runRepoChecks>[0]['workspace']
	onStep?: (step: RepoCheckStep) => Promise<void>
}): PublishHeavyWork {
	const { env, publishedFiles } = input
	return {
		runChecks(checksInput) {
			return runEdge(
				Effect.gen(function* () {
					const workspace =
						input.checkWorkspace ??
						createPublishSnapshotCheckWorkspace(publishedFiles)
					if (!input.userId) {
						return yield* Effect.fail(
							new Error('Publish checks need the owning user id.'),
						)
					}
					const phaseTimings: PublishPhaseTimings = {}
					const common = {
						workspace,
						manifestPath: checksInput.manifestPath,
						sourceRoot: checksInput.sourceRoot,
						env,
						baseUrl: checksInput.baseUrl,
						userId: input.userId,
						...(checksInput.sourceId ? { sourceId: checksInput.sourceId } : {}),
						...(checksInput.expectedPackageScope !== undefined
							? { expectedPackageScope: checksInput.expectedPackageScope }
							: {}),
						phaseTimings,
						...(input.onStep ? { onStep: input.onStep } : {}),
						...(input.kodyIgnoredDeclarationFiles?.length
							? {
									kodyIgnoredDeclarationFiles:
										input.kodyIgnoredDeclarationFiles,
								}
							: {}),
					}
					const checks =
						checksInput.mode === 'authoring'
							? yield* legacy('runAuthoringPublishChecks', () =>
									runAuthoringPublishChecks({
										...common,
										...(checksInput.deferBundleCheckToRebuild === true
											? { deferBundleCheckToRebuild: true }
											: {}),
										...(checksInput.typecheckRanOffWorker === true
											? { typecheckRanOffWorker: true }
											: {}),
									}),
								)
							: yield* legacy('runRepoChecks', () =>
									runRepoChecks({
										...common,
										...(checksInput.requirePackageDocs === false
											? { requirePackageDocs: false }
											: {}),
										...(checksInput.enforceCredentialStamp === false
											? { enforceCredentialStamp: false }
											: {}),
									}),
								)
					return {
						ok: checks.ok,
						results: checks.results,
						manifest: checks.manifest,
						phaseTimings,
					}
				}),
			)
		},
		loadNotices(noticesInput) {
			return runEdge(
				Effect.gen(function* () {
					const { source } = noticesInput
					if (source.entity_kind !== 'package') {
						return {
							patternNotice: null,
							secretMountCompat: null,
							allowedPackagesPublishNotice: null,
						}
					}
					const patternNotice = noticesInput.includePatternNotice
						? yield* legacy('credentialPatternNoticeForFiles', () =>
								credentialPatternNoticeForFiles(
									publishedFiles,
									input.publishedFilesSourceRoot ?? source.source_root,
								),
							)
						: null
					const secretMountCompat = yield* legacy(
						'loadSecretMountCompatNotice',
						() =>
							loadSecretMountCompatNotice({
								env,
								userId: source.user_id,
								sourceId: source.id,
								nextCommit: noticesInput.nextCommit,
								nextFiles: publishedFiles,
								previousCommit: source.published_commit,
								sourceRoot: source.source_root,
							}),
					)
					// Independent of the locked-publish gate: lookup/scan failures
					// never change lock or approve results.
					const allowedPackagesPublishNotice = yield* legacy(
						'loadCredentialAllowedPackagesPublishWarningNotice',
						() =>
							loadCredentialAllowedPackagesPublishWarningNotice({
								env,
								baseUrl: noticesInput.baseUrl,
								userId: source.user_id as OwnerId,
								packageId: source.entity_id,
								files: publishedFiles,
								sourceRoot: input.publishedFilesSourceRoot,
								...(noticesInput.slots ? { slots: noticesInput.slots } : {}),
							}),
					)
					return {
						patternNotice,
						secretMountCompat,
						allowedPackagesPublishNotice,
					}
				}),
			)
		},
		requireApproval(approvalInput) {
			return runEdge(
				Effect.gen(function* () {
					return yield* legacy('requireCredentialNeedsApproval', () =>
						requireCredentialNeedsApproval({
							env,
							source: approvalInput.source,
							pendingCommit: approvalInput.pendingCommit,
							files: publishedFiles,
							requestedByUserId: approvalInput.requestedByUserId,
							...(approvalInput.pausedSession
								? { pausedSession: approvalInput.pausedSession }
								: {}),
							...(approvalInput.pausedExternalPublish
								? { pausedExternalPublish: approvalInput.pausedExternalPublish }
								: {}),
						}),
					)
				}),
			)
		},
		writeSnapshot(snapshotInput) {
			return runEdge(
				Effect.gen(function* () {
					if (!hasPublishedRuntimeArtifacts(env)) return { written: false }
					yield* legacy('writePublishedSourceSnapshot', () =>
						writePublishedSourceSnapshot({
							env,
							source: {
								...snapshotInput.source,
								published_commit: snapshotInput.publishedCommit,
							},
							files: publishedFiles,
						}),
					)
					return { written: true }
				}),
			)
		},
		storeCredentialNeeds(needsInput) {
			return runEdge(
				Effect.gen(function* () {
					yield* legacy('storePublishedCredentialNeeds', () =>
						storePublishedCredentialNeeds({
							env,
							source: needsInput.source,
							publishedCommit: needsInput.publishedCommit,
							files: publishedFiles,
						}),
					)
				}),
			)
		},
		storeCredentialStamp(stampInput) {
			return runEdge(
				Effect.gen(function* () {
					const stamp = yield* legacy('storePublishedCredentialStamp', () =>
						storePublishedCredentialStamp({
							env,
							source: stampInput.source,
							publishedCommit: stampInput.publishedCommit,
							files: publishedFiles,
						}),
					)
					// The checker version is sealed by finalize once the whole publish is
					// durable, so an interrupted finalize stays resumable.
					return { stamped: Boolean(stamp) }
				}),
			)
		},
		refreshProjection(projectionInput) {
			return runEdge(
				Effect.gen(function* () {
					const { source } = projectionInput
					yield* legacy('refreshSavedPackageProjection', () =>
						refreshSavedPackageProjection({
							env,
							baseUrl: projectionInput.baseUrl,
							userId: source.user_id,
							// No account email in this publish path; plan lookup fails open per entitlements.md.
							packageId: source.entity_id,
							sourceId: source.id,
							rebuildArtifacts: projectionInput.rebuildArtifacts,
							// Always pass the published file set so skills indexing runs even
							// when artifact rebuild is deferred (`rebuildArtifacts: false`).
							sourceFiles: publishedFiles,
							firstPublish: projectionInput.firstPublish,
							creatorUserId: projectionInput.creatorUserId,
							creatorProfileId: projectionInput.creatorProfileId ?? null,
							audit: projectionInput.writeAudit
								? optionalOrgAuditWriter(env, {
										userId: projectionInput.auditUserId,
									})
								: null,
						}),
					)
				}),
			)
		},
		reconcilePackageAppProfile(profileInput) {
			return runEdge(
				Effect.gen(function* () {
					const { reconcilePackageAppProfile } = yield* legacy(
						'import.package-app-profile-publish',
						() =>
							import('#worker/package-runtime/package-app-profile-publish.ts'),
					)
					return yield* legacy('reconcilePackageAppProfile', () =>
						reconcilePackageAppProfile({
							env,
							source: profileInput.source,
							publishedCommit: profileInput.publishedCommit,
							publisherId: profileInput.publisherId,
							files: publishedFiles,
							baseUrl: profileInput.baseUrl,
						}),
					)
				}),
			)
		},
		refreshAlreadyPublishedSnapshot(refreshInput) {
			return runEdge(
				Effect.gen(function* () {
					// D1 stays a no-op. Rewrite the KV snapshot only when the tip's
					// files differ from it, so a prior finalize that tagged this commit
					// with stale files cannot keep winning artifact rebuilds.
					const { source, publishedCommit } = refreshInput
					if (!hasPublishedRuntimeArtifacts(env)) {
						return { forceArtifactRebuild: false }
					}
					if (typeof publishedFiles[source.manifest_path] !== 'string') {
						return { forceArtifactRebuild: false }
					}
					const publishedSource = {
						...source,
						published_commit: publishedCommit,
					}
					const existingSnapshot = yield* legacy(
						'loadPublishedSourceSnapshot',
						() =>
							loadPublishedSourceSnapshot({
								env,
								userId: source.user_id,
								source: publishedSource,
							}),
					)
					if (
						publishedSourceSnapshotFilesMatch(existingSnapshot, publishedFiles)
					) {
						return { forceArtifactRebuild: false }
					}
					// Missing snapshot is the D1-finalize vs KV-write overlap: keep live
					// artifacts and do not force. Mismatch means this commit was tagged
					// with stale files: rewrite it (rebuild reads it) and stamp
					// invalidateArtifactsBefore so a later already_published cannot skip
					// leftovers. Rows are kept so invoke stays online.
					const snapshotExisted = existingSnapshot?.files != null
					yield* legacy('writePublishedSourceSnapshot', () =>
						writePublishedSourceSnapshot({
							env,
							source: publishedSource,
							files: publishedFiles,
							invalidateExistingArtifacts: snapshotExisted,
						}),
					)
					return { forceArtifactRebuild: snapshotExisted }
				}),
			)
		},
	}
}

/**
 * Step each op records once its staged tree is loaded. Checks record their
 * own finer steps (source walk, credentials, lint, bundle, typecheck).
 */
const publishWorkOpSteps: Record<PublishWorkOp, RepoCheckStep | null> = {
	checks: null,
	notices: 'credentials',
	approval: 'package-checks',
	'write-snapshot': 'finalize',
	'store-credential-needs': 'package-checks',
	'store-credential-stamp': 'credentials',
	'refresh-projection': 'finalize',
	'refresh-already-published-snapshot': 'finalize',
	'package-app-profile': 'finalize',
}

/** Run one publish work step over a staged tree already in this isolate. */
export const runPublishWorkStep = Effect.fn('publish-work.runPublishWorkStep')(
	function* <Op extends PublishWorkOp>(input: {
		env: Env
		request: PublishWorkRequestFor<Op>
		tree: PublishWorkTree
		onStep?: (step: RepoCheckStep) => Promise<void>
	}): Effect.fn.Return<PublishWorkResult<Op>, unknown> {
		const { request, tree } = input
		const opStep = publishWorkOpSteps[request.op]
		if (opStep)
			yield* publishIo('PublishWork.onStep', async () => input.onStep?.(opStep))
		const source =
			'source' in request.input
				? (request.input.source as EntitySourceRow)
				: null
		const work = createInlinePublishHeavyWork({
			env: input.env,
			userId: request.userId,
			publishedFiles: tree.files,
			...(source ? { publishedFilesSourceRoot: source.source_root } : {}),
			kodyIgnoredDeclarationFiles: tree.kodyIgnoredDeclarationFiles,
			...(input.onStep ? { onStep: input.onStep } : {}),
		})
		const run = Effect.gen(function* () {
			const typed = request as PublishWorkRequest
			switch (typed.op) {
				case 'checks':
					return yield* publishIo('PublishHeavyWork.runChecks', () =>
						work.runChecks(typed.input),
					)
				case 'notices':
					return yield* publishIo('PublishHeavyWork.loadNotices', () =>
						work.loadNotices(typed.input),
					)
				case 'approval':
					return yield* publishIo('PublishHeavyWork.requireApproval', () =>
						work.requireApproval(typed.input),
					)
				case 'write-snapshot':
					return yield* publishIo('PublishHeavyWork.writeSnapshot', () =>
						work.writeSnapshot(typed.input),
					)
				case 'store-credential-needs':
					yield* publishIo('PublishHeavyWork.storeCredentialNeeds', () =>
						work.storeCredentialNeeds(typed.input),
					)
					return null
				case 'store-credential-stamp':
					return yield* publishIo('PublishHeavyWork.storeCredentialStamp', () =>
						work.storeCredentialStamp(typed.input),
					)
				case 'refresh-projection':
					yield* publishIo('PublishHeavyWork.refreshProjection', () =>
						work.refreshProjection(typed.input),
					)
					return null
				case 'refresh-already-published-snapshot':
					return yield* publishIo(
						'PublishHeavyWork.refreshAlreadyPublishedSnapshot',
						() => work.refreshAlreadyPublishedSnapshot(typed.input),
					)
				case 'package-app-profile':
					return yield* publishIo(
						'PublishHeavyWork.reconcilePackageAppProfile',
						() => work.reconcilePackageAppProfile(typed.input),
					)
				default: {
					const exhaustive: never = typed
					return yield* Effect.fail(
						new Error(
							`Unknown publish work step: ${String((exhaustive as { op?: unknown }).op)}`,
						),
					)
				}
			}
		})
		return (yield* run) as PublishWorkResult<Op>
	},
)

/**
 * Body of the `RepoSession.runIsolatedPublishWork` RPC: load the staged tree
 * and run one step in this throwaway isolate.
 */
export const runStagedPublishWorkStep = Effect.fn(
	'publish-work.runStagedPublishWorkStep',
)(function* (input: {
	env: Env
	request: PublishWorkRequest
	onStep?: (step: RepoCheckStep) => Promise<void>
}): Effect.fn.Return<unknown, unknown> {
	if (
		!isolatedCheckStagingKeyBelongsToUser({
			stagingKey: input.request.stagingKey,
			userId: input.request.userId,
		})
	) {
		return yield* Effect.fail(
			new Error(
				'Publish work staging key does not belong to the requesting user.',
			),
		)
	}
	yield* publishIo('PublishWork.onStep', async () => input.onStep?.('staging'))
	const tree = yield* loadStagedPublishWorkFiles({
		kv: input.env.BUNDLE_ARTIFACTS_KV,
		stagingKey: input.request.stagingKey,
	})
	if (!tree) {
		return yield* Effect.fail(
			new Error(
				'Publish work staging data expired or is missing; retry the publish.',
			),
		)
	}
	return yield* runPublishWorkStep({
		env: input.env,
		request: input.request,
		tree,
		...(input.onStep ? { onStep: input.onStep } : {}),
	})
})

export type PublishWorkRunner = {
	/** True when steps run in throwaway isolates (production bindings). */
	isolated: boolean
	/** Stage a tree built by {@link createPublishWorkTree}. */
	stage(input: {
		userId: OwnerId
		tree: PublishWorkTree
	}): Effect.Effect<string, unknown>
	run<Op extends PublishWorkOp>(
		request: PublishWorkRequestFor<Op>,
	): Effect.Effect<PublishWorkResult<Op>, unknown>
	cloneExternalRef(
		request: ExternalRefCloneRequest,
	): Effect.Effect<ExternalRefCloneResult, unknown>
	discard(stagingKey: string): Effect.Effect<void, unknown>
}

type PublishWorkStub = {
	runIsolatedPublishWork(request: PublishWorkRequest): Promise<unknown>
	runIsolatedExternalRefClone(
		request: ExternalRefCloneRequest,
	): Promise<ExternalRefCloneResult>
	takeLastCheckStep(): Promise<RepoCheckStep | null>
}

function isResourceLimitReset(error: unknown) {
	return errorCauseChainIncludes(
		error,
		isDurableObjectIsolateResourceLimitResetMessage,
	)
}

function repoCheckKindForStep(step: RepoCheckStep | null): RepoCheckKind {
	switch (step) {
		case 'credentials':
			return 'credentials'
		case 'lint':
			return 'lint'
		case 'typecheck':
			return 'typecheck'
		default:
			return 'bundle'
	}
}

/**
 * Best effort: what a staged tree's step had to process after it hit the
 * memory/CPU limit (runtime inputs, npm dependencies, big ignorable files).
 */
const stagedPublishSizeHints = Effect.fn('publish-work.stagedPublishSizeHints')(
	function* (input: {
		kv: KVNamespace
		request: PublishWorkRequest
	}): Effect.fn.Return<PublishSizeHints | null> {
		return yield* Effect.gen(function* () {
			const tree = yield* loadStagedPublishWorkFiles({
				kv: input.kv,
				stagingKey: input.request.stagingKey,
			})
			if (!tree) return null
			const requestInput = input.request.input as {
				sourceRoot?: unknown
				source?: { source_root?: unknown }
			}
			const sourceRoot =
				typeof requestInput.sourceRoot === 'string'
					? requestInput.sourceRoot
					: typeof requestInput.source?.source_root === 'string'
						? requestInput.source.source_root
						: ''
			return publishSizeHints({ files: tree.files, sourceRoot })
		}).pipe(Effect.orElseSucceed(() => null))
	},
)

/**
 * Runs each publish step on a fresh `REPO_SESSION` id. A step that still hits
 * the memory/CPU limit on its own becomes an actionable compute-limit error
 * (or a failed check for `checks`) naming the step, never a raw reset that
 * edge mapping would mistake for a storage outage. Returns null when the env
 * lacks the bindings (unit tests, minimal envs).
 */
export function createIsolatedPublishWorkRunner(
	env: Env | undefined,
	offloadedBuild = false,
): PublishWorkRunner | null {
	const namespace = (
		env as (Env & { REPO_SESSION?: DurableObjectNamespace }) | undefined
	)?.REPO_SESSION
	const kv = (env as (Env & { BUNDLE_ARTIFACTS_KV?: KVNamespace }) | undefined)
		?.BUNDLE_ARTIFACTS_KV
	if (!namespace || !kv) return null
	const freshStubId = (userId: string, label: string) =>
		namespace.idFromName(
			`isolated-publish-${label}-${userId}-${crypto.randomUUID()}`,
		)
	const stubFor = (id: DurableObjectId) =>
		namespace.get(id) as unknown as PublishWorkStub
	const freshStub = (userId: string, label: string) =>
		stubFor(freshStubId(userId, label))
	return {
		isolated: true,
		stage(input) {
			return stagePublishWorkFiles({
				kv,
				userId: input.userId,
				tree: input.tree,
			})
		},
		run(request) {
			return Effect.gen(function* () {
				const stubId = freshStubId(request.userId, request.op)
				const stub = stubFor(stubId)
				const response = yield* Effect.result(
					publishIo('RepoSession.runIsolatedPublishWork', () =>
						stub.runIsolatedPublishWork(request),
					),
				)
				if (Result.isSuccess(response))
					return response.success as PublishWorkResult<typeof request.op>
				const error = response.failure
				if (!isResourceLimitReset(error)) return yield* Effect.fail(error)
				// Nothing recorded: the reset came before the step's own first
				// marker (loading the staged tree, for checks).
				// A reset stub stays broken; a new stub for the same id reaches the
				// restarted instance and the step it recorded.
				const step =
					(yield* legacy('readLastCheckStep', () =>
						readLastCheckStep(stubFor(stubId)),
					)) ??
					publishWorkOpSteps[request.op] ??
					'staging'
				const sizeHints = yield* stagedPublishSizeHints({
					kv,
					request,
				})
				if (request.op === 'checks') {
					return {
						ok: false,
						results: [
							{
								kind: repoCheckKindForStep(step),
								ok: false,
								message: authoringChecksResourceLimitMessage(step, sizeHints),
							},
						],
						manifest: null,
					} satisfies PublishWorkChecksResult as PublishWorkResult<
						typeof request.op
					>
				}
				return yield* Effect.fail(
					new Error(
						publishComputeLimitMessage(step, sizeHints, offloadedBuild),
						{
							cause: error,
						},
					),
				)
			})
		},
		cloneExternalRef(request) {
			return Effect.gen(function* () {
				const stub = freshStub(request.userId, 'clone')
				const response = yield* Effect.result(
					publishIo('RepoSession.runIsolatedExternalRefClone', () =>
						stub.runIsolatedExternalRefClone(request),
					),
				)
				if (Result.isSuccess(response)) return response.success
				const error = response.failure
				if (!isResourceLimitReset(error)) return yield* Effect.fail(error)
				return yield* Effect.fail(
					new Error(publishComputeLimitMessage('clone', null, offloadedBuild), {
						cause: error,
					}),
				)
			})
		},
		discard(stagingKey) {
			return Effect.gen(function* () {
				yield* discardStagedPublishWorkFiles({ kv, stagingKey })
			})
		},
	}
}

/**
 * Same interface, run in the calling isolate. Only for envs without the
 * isolate bindings; production always has them.
 */
export function createInlinePublishWorkRunner(input: {
	env: Env
	cloneExternalRefFiles: ExternalRefCloneFiles
	onStep?: (step: RepoCheckStep) => Promise<void>
}): PublishWorkRunner {
	const staged = new Map<string, PublishWorkTree>()
	const stage = (stageInput: { userId: OwnerId; tree: PublishWorkTree }) => {
		return Effect.sync(() => {
			const stagingKey = isolatedCheckStagingKeyForUser(stageInput.userId)
			staged.set(stagingKey, stageInput.tree)
			return stagingKey
		})
	}
	return {
		isolated: false,
		stage,
		run(request) {
			return Effect.gen(function* () {
				const tree = staged.get(request.stagingKey)
				if (!tree) {
					return yield* Effect.fail(
						new Error(
							'Publish work staging data expired or is missing; retry the publish.',
						),
					)
				}
				return yield* runPublishWorkStep({
					env: input.env,
					request,
					tree,
					...(input.onStep ? { onStep: input.onStep } : {}),
				})
			})
		},
		cloneExternalRef(request) {
			return Effect.gen(function* () {
				yield* publishIo('PublishWork.onStep', async () =>
					input.onStep?.('clone'),
				)
				const cloned = yield* input.cloneExternalRefFiles(request)
				return {
					stagingKey: yield* stage({
						userId: request.userId,
						tree: cloned.tree,
					}),
					headCommit: cloned.headCommit,
					isFastForward: cloned.isFastForward,
					phaseTimings: cloned.phaseTimings,
				}
			})
		},
		discard(stagingKey) {
			return Effect.sync(() => {
				staged.delete(stagingKey)
			})
		},
	}
}

/** {@link PublishHeavyWork} whose every step goes through `runner`. */
export function bindPublishHeavyWork(input: {
	runner: PublishWorkRunner
	stagingKey: string
	userId: OwnerId
}): PublishHeavyWork {
	const { runner, stagingKey, userId } = input
	return {
		runChecks: (checksInput) =>
			runEdge(
				runner.run({
					op: 'checks',
					stagingKey,
					userId,
					input: checksInput,
				}),
			),
		loadNotices: (noticesInput) =>
			runEdge(
				runner.run({
					op: 'notices',
					stagingKey,
					userId,
					input: noticesInput,
				}),
			),
		requireApproval: (approvalInput) =>
			runEdge(
				runner.run({
					op: 'approval',
					stagingKey,
					userId,
					input: approvalInput,
				}),
			),
		writeSnapshot: (snapshotInput) =>
			runEdge(
				runner.run({
					op: 'write-snapshot',
					stagingKey,
					userId,
					input: snapshotInput,
				}),
			),
		storeCredentialNeeds: (needsInput) => {
			return runEdge(
				Effect.gen(function* () {
					yield* runner.run({
						op: 'store-credential-needs',
						stagingKey,
						userId,
						input: needsInput,
					})
				}),
			)
		},
		storeCredentialStamp: (stampInput) =>
			runEdge(
				runner.run({
					op: 'store-credential-stamp',
					stagingKey,
					userId,
					input: stampInput,
				}),
			),
		refreshProjection: (projectionInput) => {
			return runEdge(
				Effect.gen(function* () {
					yield* runner.run({
						op: 'refresh-projection',
						stagingKey,
						userId,
						input: projectionInput,
					})
				}),
			)
		},
		refreshAlreadyPublishedSnapshot: (refreshInput) =>
			runEdge(
				runner.run({
					op: 'refresh-already-published-snapshot',
					stagingKey,
					userId,
					input: refreshInput,
				}),
			),
		reconcilePackageAppProfile: (profileInput) =>
			runEdge(
				runner.run({
					op: 'package-app-profile',
					stagingKey,
					userId,
					input: profileInput,
				}),
			),
	}
}
