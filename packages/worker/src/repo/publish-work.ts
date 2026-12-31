import type { BuildCheckContext } from '#worker/run-records/build-progress.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { errorCauseChainIncludes } from '@kody-internal/shared/error-message.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { shouldStoreArtifactBlobAsLatin1 } from '#universal/package-file-media.ts'
import {
	isDurableObjectIsolateResourceLimitResetMessage,
	throwawayIsolateResourceLimitKind,
} from '#worker/sentry-options.ts'
import { optionalOrgAuditWriter } from '#worker/orgs/org-audit.ts'
import {
	diffCredentialNeedsForPublish,
	requireCredentialNeedsApproval,
	type CredentialNeedsApprovalRequired,
	type PausedExternalPublish,
	type PausedSessionPublish,
} from '#worker/credentials/credential-needs-approval.ts'
import { storePublishedCredentialNeeds } from '#worker/credentials/credential-needs-closure.ts'
import { storePublishedCredentialStamp } from '#worker/credentials/credential-stamp-store.ts'
import { loadCredentialAllowedPackagesPublishWarningNotice } from '#worker/credentials/credential-allowed-packages-publish-warning.ts'
import { checkLegacyPlaceholderPublish } from '#worker/credentials/legacy-placeholder-publish-gate.ts'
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
	globSnapshotCheckFiles,
	runRepoChecks,
	type RepoCheckKind,
	type RepoCheckResult,
} from './checks.ts'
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
import { noteIgnoredDeclaration } from './publish-source-limits.ts'
import { partitionKodyIgnoredFiles } from './kodyignore.ts'
import {
	publishSizeHints,
	type PublishSizeHints,
} from './publish-size-hints.ts'
import type { PublishPhaseTimings } from './publish-phase-timing.ts'
import type { EntitySourceRow } from './types.ts'
import type {
	PackageAppProfileReconcileResult,
	PackageAppProfileScan,
} from '#worker/package-runtime/package-app-profile-publish.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

/**
 * Heavy publish work (checks, credential stamps, credential-needs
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
const stagedFileChunkChars = 64 * 1024
const stagedBatchMaxBytes = 4 * 1024 * 1024

type PublishWorkStagingManifest = {
	version: 'publish-files-v1'
	chunkCount: number
	kodyIgnoredDeclarationFiles: Array<string>
	/** Optional locator for a single unambiguous, unsplit package.json. */
	packageJson?: { path: string; chunk: number; sha256: string }
}

function publishWorkChunkKey(stagingKey: string, index: number) {
	return `${stagingKey}:chunk:${index}`
}

async function readPublishWorkStagingManifest(kv: KVNamespace, key: string) {
	const manifest = await kv.get<PublishWorkStagingManifest>(key, 'json')
	return manifest?.version === 'publish-files-v1' ? manifest : null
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
	const declarations: Array<string> = []
	for (const path of ignoredPaths) noteIgnoredDeclaration(declarations, path)
	return declarations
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

/**
 * Stage a file tree in KV for publish work isolates. Publish snapshots can be
 * exceed one KV value, so the retained files are chunked.
 */
export async function stagePublishWorkFiles(input: {
	kv: KVNamespace
	userId: string
	tree: PublishWorkTree
}) {
	const stagingKey = isolatedCheckStagingKeyForUser(input.userId)
	const options = { expirationTtl: stagingTtlSeconds }
	const encoder = new TextEncoder()
	let chunkCount = 0
	let batch: Array<string> = []
	let batchBytes = 2
	const flush = async () => {
		await input.kv.put(
			publishWorkChunkKey(stagingKey, chunkCount),
			`[${batch.join(',')}]`,
			options,
		)
		chunkCount++
		batch = []
		batchBytes = 2
	}
	const paths = Object.keys(input.tree.files)
	const manifests = paths.filter((path) =>
		/(^|\/)package\.json$/.test(normalizeRepoWorkspacePath(path)),
	)
	let located: { path: string; chunk: number; entry: string } | undefined
	for (const path of paths) {
		const content = input.tree.files[path]!
		for (
			let start = 0;
			start < Math.max(content.length, 1);
			start += stagedFileChunkChars
		) {
			const end = start + stagedFileChunkChars
			const entry = JSON.stringify([
				path,
				content.slice(start, end),
				end >= content.length,
			])
			const entryBytes = encoder.encode(entry).byteLength + 1
			if (batchBytes + entryBytes > stagedBatchMaxBytes && batch.length) {
				await flush()
			}
			if (
				manifests.length === 1 &&
				manifests[0] === path &&
				start === 0 &&
				end >= content.length
			) {
				located = { path, chunk: chunkCount, entry }
			}
			batch.push(entry)
			batchBytes += entryBytes
		}
	}
	if (batch.length) await flush()
	// Index the existing entry after flushing. No additional KV writes or
	// copies of the manifest body, and older readers see the original tree.
	const packageJson =
		located && chunkCount > 1
			? {
					path: located.path,
					chunk: located.chunk,
					sha256: await sha256Hex(located.entry),
				}
			: undefined
	await input.kv.put(
		stagingKey,
		JSON.stringify({
			version: 'publish-files-v1',
			chunkCount,
			kodyIgnoredDeclarationFiles: input.tree.kodyIgnoredDeclarationFiles,
			packageJson,
		} satisfies PublishWorkStagingManifest),
		options,
	)
	return stagingKey
}

export async function loadStagedPublishWorkFiles(input: {
	kv: KVNamespace
	stagingKey: string
	/** Only for steps that consume the declared manifest and no source files. */
	onlyManifestPath?: string
}): Promise<PublishWorkTree | null> {
	const manifest = await readPublishWorkStagingManifest(
		input.kv,
		input.stagingKey,
	)
	if (!manifest) return null
	const located =
		input.onlyManifestPath &&
		manifest.packageJson?.path === input.onlyManifestPath
			? manifest.packageJson
			: undefined
	const files: Record<string, string> = Object.create(null)
	let parts: Array<string> = []
	for (let index = 0; index < manifest.chunkCount; index++) {
		const key = publishWorkChunkKey(input.stagingKey, index)
		if (located && index !== located.chunk) {
			// Staging chunks can expire before the manifest. Keep the presence
			// check, but don't JSON-decode or reassemble unrelated assets.
			const stream = await input.kv.get(key, 'stream')
			if (!stream) return null
			await stream.cancel()
			continue
		}
		const chunk = await input.kv.get<Array<[string, string, boolean]>>(
			key,
			'json',
		)
		if (!chunk) return null
		if (located) {
			const matches = chunk.filter(([path]) => path === located.path)
			const entry = matches[0]
			if (
				matches.length !== 1 ||
				!entry ||
				!entry[2] ||
				(await sha256Hex(JSON.stringify(entry))) !== located.sha256
			)
				return null
			files[located.path] = entry[1]
			continue
		}
		for (const [path, part, last] of chunk) {
			parts.push(part)
			if (last) {
				files[path] = parts.join('')
				parts = []
			}
		}
	}
	return parts.length || (located && !Object.hasOwn(files, located.path))
		? null
		: {
				files,
				kodyIgnoredDeclarationFiles: manifest.kodyIgnoredDeclarationFiles,
			}
}

async function discardStagedPublishWorkFiles(input: {
	kv: KVNamespace
	stagingKey: string
}) {
	try {
		const manifest = await readPublishWorkStagingManifest(
			input.kv,
			input.stagingKey,
		)
		if (!manifest) return
		await input.kv.delete(input.stagingKey)
		for (let index = 0; index < manifest.chunkCount; index++) {
			await input.kv.delete(publishWorkChunkKey(input.stagingKey, index))
		}
	} catch (error) {
		// Best effort: staging entries expire via their TTL anyway.
		reportHandledError('discard-staged-publish-work-files-delete', error)
	}
}

function isSnapshotBinaryFile(path: string, content: string) {
	return content.includes('\0') || shouldStoreArtifactBlobAsLatin1(path)
}

function isWasmModulePath(path: string) {
	return path.toLowerCase().endsWith('.wasm')
}

/**
 * Check workspace over a snapshot file map (`bytesToSnapshotString`
 * encoding), read in place rather than copied. Binary blobs read as empty
 * and stat by size, except `.wasm` modules which preserve their snapshot
 * bytes so Wasm checks (sha256, size caps, denylist, bundling) inspect the
 * real binary instead of 0 bytes.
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
		async readFile(path: string) {
			const file = snapshotFile(path)
			if (!file) return null
			if (isWasmModulePath(file.path)) return file.content
			return isSnapshotBinaryFile(file.path, file.content) ? '' : file.content
		},
		async stat(path: string) {
			const file = snapshotFile(path)
			if (!file || !isSnapshotBinaryFile(file.path, file.content)) return null
			return { size: file.content.length }
		},
		async glob(pattern?: string) {
			return globSnapshotCheckFiles(files, pattern)
		},
	}
}

export type PublishWorkChecksInput = {
	build?: BuildCheckContext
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
	externalAssetDirectory?: string
	typecheckRanOffWorker?: boolean
	requirePackageDocs?: boolean

	enforceAppCapabilities?: boolean
}

type PublishWorkChecksResult = {
	ok: boolean
	results: Array<RepoCheckResult>
	manifest: AuthoredPackageJson | null
	phaseTimings?: PublishPhaseTimings
}

type PublishWorkNoticesInput = {
	source: EntitySourceRow
	nextCommit: string
	baseUrl: string
	slots?: Record<string, PackageCredentialSlot>
	skipLegacyPlaceholderGate?: boolean
}

type PublishWorkNotices = {
	secretMountCompat: string | null
	allowedPackagesPublishNotice: string | null
	allowedPackagesPublishNoticeEvaluated?: boolean
	legacyPlaceholderPublish?: Awaited<
		ReturnType<typeof checkLegacyPlaceholderPublish>
	>
}

type PublishWorkApprovalInput = {
	source: EntitySourceRow
	pendingCommit: string
	requestedByUserId?: string | null
	pausedSession?: PausedSessionPublish
	pausedExternalPublish?: PausedExternalPublish
}

type PublishWorkProjectionInput = {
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
	'check-approval': {
		input: Pick<PublishWorkApprovalInput, 'source' | 'pendingCommit'>
		result: boolean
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
	'package-app-profile-scan': {
		input: PublishWorkPackageAppProfileInput
		result: PackageAppProfileScan | null
	}
	'package-app-profile-grants': {
		input: PublishWorkPackageAppProfileInput & { scan: PackageAppProfileScan }
		result: PackageAppProfileReconcileResult
	}
}

type PublishWorkPackageAppProfileInput = {
	source: EntitySourceRow
	publishedCommit: string
	publisherId: string
	baseUrl: string
}

type PublishWorkOp = keyof PublishWorkOps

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

type PublishWorkResult<Op extends PublishWorkOp> = PublishWorkOps[Op]['result']

export type ExternalRefCloneRequest = {
	checkOnly?: true
	uploadedBuildId?: string
	userId: OwnerId
	source: EntitySourceRow
	commit: string
	/** Branch to resolve instead of the default branch; `expectedHead` is its tip. */
	branch?: string
	expectedHead?: string | null
	/** Published commit to test ancestry against. */
	previousCommit: string | null
}

export type ExternalRefCloneResult = {
	stagingKey: string
	headCommit: string | null
	/** Null when `previousCommit` was null or equal to `commit`. */
	isFastForward: boolean | null
	phaseTimings: PublishPhaseTimings
}

/** Read a pinned tree with `.kodyignore` applied. */
export type ExternalRefCloneFiles = (
	request: ExternalRefCloneRequest,
) => Promise<{
	tree: PublishWorkTree
	headCommit: string | null
	isFastForward: boolean | null
	phaseTimings: PublishPhaseTimings
}>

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
	checkApproval(
		input: PublishWorkOps['check-approval']['input'],
	): Promise<boolean>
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
		async runChecks(checksInput) {
			const workspace =
				input.checkWorkspace ??
				createPublishSnapshotCheckWorkspace(publishedFiles)
			if (!input.userId) {
				throw new Error('Publish checks need the owning user id.')
			}
			const phaseTimings: PublishPhaseTimings = {}
			const reporter = checksInput.build
				? (
						await import('#worker/run-records/build-progress.ts')
					).buildCheckReporter(env, input.userId, checksInput.build)
				: null
			const common = {
				workspace,
				externalAssetDirectory: checksInput.externalAssetDirectory,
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
				...(reporter
					? {
							onStep: async (step: RepoCheckStep) => {
								await Promise.all([input.onStep?.(step), reporter.step(step)])
							},
							onCheckBatch: reporter.batch,
							onCheckTask: reporter.task,
							onCheckResults: reporter.results,
						}
					: input.onStep
						? { onStep: input.onStep }
						: {}),
				...(input.kodyIgnoredDeclarationFiles?.length
					? { kodyIgnoredDeclarationFiles: input.kodyIgnoredDeclarationFiles }
					: {}),
			}
			const checks =
				checksInput.mode === 'authoring'
					? await runAuthoringPublishChecks({
							...common,
							requirePackageDocs: checksInput.requirePackageDocs,

							enforceAppCapabilities: checksInput.enforceAppCapabilities,
							...(checksInput.deferBundleCheckToRebuild === true
								? { deferBundleCheckToRebuild: true }
								: {}),
							...(checksInput.typecheckRanOffWorker === true
								? { typecheckRanOffWorker: true }
								: {}),
						})
					: await runRepoChecks({
							...common,
							...(checksInput.requirePackageDocs === false
								? { requirePackageDocs: false }
								: {}),
						})
			await reporter?.results(checks.results)
			return {
				ok: checks.ok,
				results: checks.results,
				manifest: checks.manifest,
				phaseTimings,
			}
		},
		async loadNotices(noticesInput) {
			const { source } = noticesInput
			if (source.entity_kind !== 'package') {
				return {
					secretMountCompat: null,
					allowedPackagesPublishNotice: null,
				}
			}
			const legacyPlaceholderPublish = noticesInput.skipLegacyPlaceholderGate
				? null
				: await checkLegacyPlaceholderPublish({
						env,
						source,
						files: publishedFiles,
						nextCommit: noticesInput.nextCommit,
					})
			if (legacyPlaceholderPublish?.block)
				return {
					secretMountCompat: null,
					allowedPackagesPublishNotice: null,
					legacyPlaceholderPublish,
				}
			const secretMountCompat = await loadSecretMountCompatNotice({
				env,
				userId: source.user_id,
				sourceId: source.id,
				nextCommit: noticesInput.nextCommit,
				nextFiles: publishedFiles,
				previousCommit: source.published_commit,
				sourceRoot: source.source_root,
			})
			// Independent of the locked-publish gate: lookup failures
			// never change lock or approve results.
			const allowedPackagesPublishNotice =
				await loadCredentialAllowedPackagesPublishWarningNotice({
					env,
					baseUrl: noticesInput.baseUrl,
					userId: source.user_id as OwnerId,
					packageId: source.entity_id,
					files: publishedFiles,
					sourceRoot: input.publishedFilesSourceRoot,
					...(noticesInput.slots ? { slots: noticesInput.slots } : {}),
				})
			return {
				secretMountCompat,
				legacyPlaceholderPublish,
				allowedPackagesPublishNotice: allowedPackagesPublishNotice ?? null,
				...(allowedPackagesPublishNotice === undefined
					? {}
					: { allowedPackagesPublishNoticeEvaluated: true }),
			}
		},
		async requireApproval(approvalInput) {
			return await requireCredentialNeedsApproval({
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
			})
		},
		async checkApproval(approvalInput) {
			return Boolean(
				await diffCredentialNeedsForPublish({
					env,
					...approvalInput,
					files: publishedFiles,
				}),
			)
		},
		async writeSnapshot(snapshotInput) {
			if (!hasPublishedRuntimeArtifacts(env)) return { written: false }
			await writePublishedSourceSnapshot({
				env,
				source: {
					...snapshotInput.source,
					published_commit: snapshotInput.publishedCommit,
				},
				files: publishedFiles,
			})
			return { written: true }
		},
		async storeCredentialNeeds(needsInput) {
			await storePublishedCredentialNeeds({
				env,
				source: needsInput.source,
				publishedCommit: needsInput.publishedCommit,
				files: publishedFiles,
			})
		},
		async storeCredentialStamp(stampInput) {
			const stamp = await storePublishedCredentialStamp({
				env,
				source: stampInput.source,
				publishedCommit: stampInput.publishedCommit,
				files: publishedFiles,
			})
			// The checker version is sealed by finalize once the whole publish is
			// durable, so an interrupted finalize stays resumable.
			return { stamped: Boolean(stamp) }
		},
		async refreshProjection(projectionInput) {
			const { source } = projectionInput
			await refreshSavedPackageProjection({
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
			})
		},
		async reconcilePackageAppProfile(profileInput) {
			const { reconcilePackageAppProfile } =
				await import('#worker/package-runtime/package-app-profile-publish.ts')
			return await reconcilePackageAppProfile({
				env,
				source: profileInput.source,
				publishedCommit: profileInput.publishedCommit,
				publisherId: profileInput.publisherId,
				files: publishedFiles,
				baseUrl: profileInput.baseUrl,
			})
		},
		async refreshAlreadyPublishedSnapshot(refreshInput) {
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
			const publishedSource = { ...source, published_commit: publishedCommit }
			const existingSnapshot = await loadPublishedSourceSnapshot({
				env,
				userId: source.user_id,
				source: publishedSource,
			})
			if (publishedSourceSnapshotFilesMatch(existingSnapshot, publishedFiles)) {
				return { forceArtifactRebuild: false }
			}
			// Missing snapshot is the D1-finalize vs KV-write overlap: keep live
			// artifacts and do not force. Mismatch means this commit was tagged
			// with stale files: rewrite it (rebuild reads it) and stamp
			// invalidateArtifactsBefore so a later already_published cannot skip
			// leftovers. Rows are kept so invoke stays online.
			const snapshotExisted = existingSnapshot?.files != null
			await writePublishedSourceSnapshot({
				env,
				source: publishedSource,
				files: publishedFiles,
				invalidateExistingArtifacts: snapshotExisted,
				resolvePublication: true,
			})
			return { forceArtifactRebuild: snapshotExisted }
		},
	}
}

/**
 * Step each op records once its staged tree is loaded. Checks record their
 * own finer steps (source walk, credentials, lint, bundle, typecheck).
 */
const publishWorkOpSteps: Record<PublishWorkOp, RepoCheckStep | null> = {
	checks: null,
	notices: 'notices',
	approval: 'package-checks',
	'check-approval': 'package-checks',
	'write-snapshot': 'source-snapshot',
	'store-credential-needs': 'package-checks',
	'store-credential-stamp': 'credentials',
	'refresh-projection': 'finalize',
	'refresh-already-published-snapshot': 'source-snapshot',
	'package-app-profile-scan': 'app-profile-scan',
	'package-app-profile-grants': 'app-profile-grants',
}

/** Run one publish work step over a staged tree already in this isolate. */
async function runPublishWorkStep<Op extends PublishWorkOp>(input: {
	env: Env
	request: PublishWorkRequestFor<Op>
	tree: PublishWorkTree
	onStep?: (step: RepoCheckStep) => Promise<void>
}): Promise<PublishWorkResult<Op>> {
	const { request, tree } = input
	const opStep = publishWorkOpSteps[request.op]
	if (opStep) await input.onStep?.(opStep)
	const source =
		'source' in request.input ? (request.input.source as EntitySourceRow) : null
	const work = createInlinePublishHeavyWork({
		env: input.env,
		userId: request.userId,
		publishedFiles: tree.files,
		...(source ? { publishedFilesSourceRoot: source.source_root } : {}),
		kodyIgnoredDeclarationFiles: tree.kodyIgnoredDeclarationFiles,
		...(input.onStep ? { onStep: input.onStep } : {}),
	})
	const run = async (): Promise<unknown> => {
		const typed = request as PublishWorkRequest
		switch (typed.op) {
			case 'checks':
				return await work.runChecks(typed.input)
			case 'notices':
				return await work.loadNotices(typed.input)
			case 'approval':
				return await work.requireApproval(typed.input)
			case 'check-approval':
				return await work.checkApproval(typed.input)
			case 'write-snapshot':
				return await work.writeSnapshot(typed.input)
			case 'store-credential-needs':
				await work.storeCredentialNeeds(typed.input)
				return null
			case 'store-credential-stamp':
				return await work.storeCredentialStamp(typed.input)
			case 'refresh-projection':
				await work.refreshProjection(typed.input)
				return null
			case 'refresh-already-published-snapshot':
				return await work.refreshAlreadyPublishedSnapshot(typed.input)
			case 'package-app-profile-scan': {
				const { scanPublishedPackageAppProfile } =
					await import('#worker/package-runtime/package-app-profile-publish.ts')
				return await scanPublishedPackageAppProfile({
					env: input.env,
					source: typed.input.source,
					files: tree.files,
					baseUrl: typed.input.baseUrl,
				})
			}
			case 'package-app-profile-grants': {
				const { reconcilePackageAppProfile } =
					await import('#worker/package-runtime/package-app-profile-publish.ts')
				return await reconcilePackageAppProfile({
					env: input.env,
					files: tree.files,
					...typed.input,
				})
			}
			default: {
				const exhaustive: never = typed
				throw new Error(
					`Unknown publish work step: ${String((exhaustive as { op?: unknown }).op)}`,
				)
			}
		}
	}
	return (await run()) as PublishWorkResult<Op>
}

/**
 * Body of the `RepoSession.runIsolatedPublishWork` RPC: load the staged tree
 * and run one step in this throwaway isolate.
 */
export async function runStagedPublishWorkStep(input: {
	env: Env
	request: PublishWorkRequest
	onStep?: (step: RepoCheckStep) => Promise<void>
}): Promise<unknown> {
	if (
		!isolatedCheckStagingKeyBelongsToUser({
			stagingKey: input.request.stagingKey,
			userId: input.request.userId,
		})
	) {
		throw new Error(
			'Publish work staging key does not belong to the requesting user.',
		)
	}
	await input.onStep?.('staging')
	// Notices inspect declared slots and mount aliases. The stamp also
	// resolves dependency pins. Credential needs and approvals still scan
	// source, and must always get the entire staged tree.
	const { request } = input
	const tree = await loadStagedPublishWorkFiles({
		kv: input.env.BUNDLE_ARTIFACTS_KV,
		stagingKey: request.stagingKey,
		...(request.op === 'notices' || request.op === 'store-credential-stamp'
			? { onlyManifestPath: request.input.source.manifest_path }
			: {}),
	})
	if (!tree) {
		throw new Error(
			'Publish work staging data expired or is missing; retry the publish.',
		)
	}
	return await runPublishWorkStep({
		env: input.env,
		request: input.request,
		tree,
		...(input.onStep ? { onStep: input.onStep } : {}),
	})
}

export type PublishWorkRunner = {
	/** True when steps run in throwaway isolates (production bindings). */
	isolated: boolean
	/** Stage a tree built by {@link createPublishWorkTree}. */
	stage(input: { userId: OwnerId; tree: PublishWorkTree }): Promise<string>
	run<Op extends PublishWorkOp>(
		request: PublishWorkRequestFor<Op>,
	): Promise<PublishWorkResult<Op>>
	cloneExternalRef(
		request: ExternalRefCloneRequest,
	): Promise<ExternalRefCloneResult>
	discard(stagingKey: string): Promise<void>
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
async function stagedPublishSizeHints(input: {
	kv: KVNamespace
	request: PublishWorkRequest
}): Promise<PublishSizeHints | null> {
	try {
		const tree = await loadStagedPublishWorkFiles({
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
	} catch (error) {
		reportHandledError('staged-publish-size-hints-read', error)
		return null
	}
}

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
	onStep?: (step: RepoCheckStep) => Promise<void>,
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
		async stage(input) {
			return await stagePublishWorkFiles({
				kv,
				userId: input.userId,
				tree: input.tree,
			})
		},
		async run(request) {
			const opStep =
				publishWorkOpSteps[request.op] ??
				(request.op === 'checks' ? 'package-checks' : undefined)
			if (opStep) await onStep?.(opStep)
			const stubId = freshStubId(request.userId, request.op)
			const stub = stubFor(stubId)
			try {
				return (await withDeadline(
					{
						label: 'stub.run_isolated_publish_work',
						timeoutMs: outboundTimeoutMs.durableObjectLongWork,
					},
					() => stub.runIsolatedPublishWork(request),
				)) as PublishWorkResult<typeof request.op>
			} catch (error) {
				if (!isResourceLimitReset(error)) throw error
				// A reset stub stays broken; a new stub for the same id reaches the
				// restarted instance. A missing marker cannot prove that staging
				// finished. Older isolates used 'credentials' for notices too.
				const recorded = await readLastCheckStep(stubFor(stubId))
				const step =
					recorded === 'credentials' && request.op === 'notices'
						? 'notices'
						: recorded
				const sizeHints =
					!step ||
					step === 'staging' ||
					step === 'source-snapshot' ||
					step === 'notices' ||
					step === 'credentials'
						? null
						: await stagedPublishSizeHints({ kv, request })
				if (request.op === 'checks') {
					const resourceKind = throwawayIsolateResourceLimitKind(error)
					return {
						ok: false,
						results: [
							{
								kind: repoCheckKindForStep(step),
								ok: false,
								message: authoringChecksResourceLimitMessage(
									step,
									sizeHints,
									offloadedBuild,
									resourceKind,
								),
							},
						],
						manifest: null,
					} satisfies PublishWorkChecksResult as PublishWorkResult<
						typeof request.op
					>
				}
				throw new Error(
					publishComputeLimitMessage(step, sizeHints, offloadedBuild),
					{
						cause: error,
					},
				)
			}
		},
		async cloneExternalRef(request) {
			await onStep?.('clone')
			const stub = freshStub(request.userId, 'clone')
			try {
				return await withDeadline(
					{
						label: 'stub.run_isolated_external_ref_clone',
						timeoutMs: outboundTimeoutMs.durableObjectLongWork,
					},
					() => stub.runIsolatedExternalRefClone(request),
				)
			} catch (error) {
				if (!isResourceLimitReset(error)) throw error
				throw new Error(
					publishComputeLimitMessage('clone', null, offloadedBuild),
					{ cause: error },
				)
			}
		},
		async discard(stagingKey) {
			await discardStagedPublishWorkFiles({ kv, stagingKey })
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
	const stage = async (stageInput: {
		userId: OwnerId
		tree: PublishWorkTree
	}) => {
		const stagingKey = isolatedCheckStagingKeyForUser(stageInput.userId)
		staged.set(stagingKey, stageInput.tree)
		return stagingKey
	}
	return {
		isolated: false,
		stage,
		async run(request) {
			const tree = staged.get(request.stagingKey)
			if (!tree) {
				throw new Error(
					'Publish work staging data expired or is missing; retry the publish.',
				)
			}
			return await runPublishWorkStep({
				env: input.env,
				request,
				tree,
				...(input.onStep ? { onStep: input.onStep } : {}),
			})
		},
		async cloneExternalRef(request) {
			await input.onStep?.('clone')
			const cloned = await input.cloneExternalRefFiles(request)
			return {
				stagingKey: await stage({
					userId: request.userId,
					tree: cloned.tree,
				}),
				headCommit: cloned.headCommit,
				isFastForward: cloned.isFastForward,
				phaseTimings: cloned.phaseTimings,
			}
		},
		async discard(stagingKey) {
			staged.delete(stagingKey)
		},
	}
}

/** {@link PublishHeavyWork} whose every step goes through `runner`. */
export function bindPublishHeavyWork(input: {
	build?: BuildCheckContext
	runner: PublishWorkRunner
	stagingKey: string
	userId: OwnerId
}): PublishHeavyWork {
	const { runner, stagingKey, userId } = input
	return {
		runChecks: async (checksInput) =>
			await runner.run({
				op: 'checks',
				stagingKey,
				userId,
				input: input.build
					? { ...checksInput, build: input.build }
					: checksInput,
			}),
		loadNotices: async (noticesInput) =>
			await runner.run({
				op: 'notices',
				stagingKey,
				userId,
				input: noticesInput,
			}),
		requireApproval: async (approvalInput) =>
			await runner.run({
				op: 'approval',
				stagingKey,
				userId,
				input: approvalInput,
			}),
		checkApproval: async (approvalInput) =>
			await runner.run({
				op: 'check-approval',
				stagingKey,
				userId,
				input: approvalInput,
			}),
		writeSnapshot: async (snapshotInput) =>
			await runner.run({
				op: 'write-snapshot',
				stagingKey,
				userId,
				input: snapshotInput,
			}),
		storeCredentialNeeds: async (needsInput) => {
			await runner.run({
				op: 'store-credential-needs',
				stagingKey,
				userId,
				input: needsInput,
			})
		},
		storeCredentialStamp: async (stampInput) =>
			await runner.run({
				op: 'store-credential-stamp',
				stagingKey,
				userId,
				input: stampInput,
			}),
		refreshProjection: async (projectionInput) => {
			await runner.run({
				op: 'refresh-projection',
				stagingKey,
				userId,
				input: projectionInput,
			})
		},
		refreshAlreadyPublishedSnapshot: async (refreshInput) =>
			await runner.run({
				op: 'refresh-already-published-snapshot',
				stagingKey,
				userId,
				input: refreshInput,
			}),
		async reconcilePackageAppProfile(profileInput) {
			const scan = await runner.run({
				op: 'package-app-profile-scan',
				stagingKey,
				userId,
				input: profileInput,
			})
			if (!scan) return { status: 'skipped' }
			return await runner.run({
				op: 'package-app-profile-grants',
				stagingKey,
				userId,
				input: { ...profileInput, scan },
			})
		},
	}
}
