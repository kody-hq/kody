import type { BuildCheckContext } from '#worker/run-records/build-progress.ts'
import type { PublisherAssets } from '#worker/publish-offload/asset-upload.ts'
import { meterSessionWrites } from '#worker/usage/write-scope.ts'
import type {
	IsolatedCredentialStampFleetPackageRequest,
	IsolatedCredentialStampFleetPackageResult,
} from '#worker/credentials/credential-stamp-fleet.ts'
import { storePublishedCredentialStamp } from '#worker/credentials/credential-stamp-store.ts'
import {
	StagedCredentialEvidenceReadError,
	storePublishedCredentialNeeds,
} from '#worker/credentials/credential-needs-closure.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	checkLegacyPlaceholderPublish,
	legacyPlaceholderPublishNotice,
} from '#worker/credentials/legacy-placeholder-publish-gate.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { startMergeRequestActivity } from '#worker/package-capabilities/merge-request-activity.ts'
import {
	readRootPackage,
	type StagedCredentialImport,
} from '#worker/package-runtime/module-graph-workspace.ts'
import { withPackageAppAdmissionWrites } from '#worker/package-runtime/package-app-admission-writes.ts'
import { packageAppPrewarmFailureLabel } from '#worker/package-runtime/package-app-prewarm-protocol.ts'
import type { SharedNpmModuleCache } from '#worker/package-runtime/shared-npm-modules.ts'
import type {
	PreviewPromotionReply,
	PreviewPromotionRequest,
} from '#worker/package-previews/promote.ts'
import {
	runIsolatedModuleArtifactRebuild,
	type IsolatedModuleArtifactRebuildOutcome,
	type IsolatedModuleArtifactRebuildRequest,
} from '#worker/package-invocations/module-artifacts.ts'
import { repoSessionState } from './repo-session-state.ts'
import {
	SessionPublishFinalization,
	type AdoptPackageFinalizationInput,
} from './session-publish-finalization.ts'
import {
	deletePackageSourceBranch,
	runPackageMergeEngine,
	type PackageMergeEngineInput,
} from './package-merge-engine.ts'
import type { PackageMergeRequestResult } from './package-merge-result.ts'
import { assertProfileCanPublishImports } from '#worker/profiles/publish-imports.ts'
import {
	runIsolatedLocalExecutePackageGraphBuild,
	runIsolatedLocalExecutePackageGraphServe,
	type IsolatedLocalExecutePackageGraphOutcome,
	type IsolatedLocalExecutePackageGraphRequest,
	type IsolatedLocalExecutePackageGraphServeOutcome,
	type IsolatedLocalExecutePackageGraphServeRequest,
} from '#worker/package-runtime/isolated-local-execute-package-graph.ts'
import {
	runIsolatedExecuteBundleBuild,
	runPooledExecuteBundleBuild,
	type IsolatedExecuteBundleOutcome,
	type IsolatedExecuteBundleRequest,
	type PooledExecuteBundleReply,
} from '#worker/package-runtime/isolated-execute-bundle.ts'
import type { StageUploadedPublishBuildResult } from '#worker/publish-offload/types.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { isUserCodeError } from '#worker/user-code-error.ts'
import * as Sentry from '@sentry/cloudflare'
import { DurableObject } from 'cloudflare:workers'
import {
	Workspace,
	WorkspaceFileSystem,
	createWorkspaceStateBackend,
} from '@cloudflare/shell'
import type { createGit } from '@cloudflare/shell/git'
import { applyPatch, formatPatch, parsePatch } from 'diff'
import {
	splitUnifiedDiffSections,
	resolveUnifiedDiffFileNames,
	stripUnifiedDiffPath,
} from './unified-diff-paths.ts'
import {
	deleteRepoSession,
	getRepoSessionById,
	insertRepoSession,
	updateRepoSession,
} from './repo-sessions.ts'
import {
	type ArtifactBootstrapAccess,
	buildArtifactsGitAuth,
	buildAuthenticatedArtifactsRemote,
	listArtifactServerRefs,
	resolveArtifactSourceHead,
	resolveExistingArtifactSourceRepo,
	resolveArtifactSourceRepo,
} from './artifacts.ts'
import { buildSentryOptions } from '#worker/sentry-options.ts'
import { bytesToSnapshotString } from '#universal/package-file-media.ts'
import {
	claimEntitySourcePublishAttempt,
	getEntitySourceById,
	markEntitySourcePendingExternalReconcile,
	moveEntitySourcePublishedCommit,
} from './entity-sources.ts'
import {
	normalizePackageWorkspacePath,
	parseAuthoredPackageJson,
	credentialSupplierAliasPublishNotice,
} from '#worker/package-registry/manifest.ts'
import { loadLockedSavedPackage } from '#worker/package-registry/package-publish-lock.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { writeStagedCheckBundle } from './staged-check-bundle.ts'
import {
	collectPublishedPackageArtifactTargets,
	isPublishedPackageArtifactBuiltForCommit,
	loadPublishedBundleArtifactsForPackageTargets,
	publishedBundleArtifactForPackageTarget,
	persistPublishedPackageArtifactTarget,
	persistPublishedPackageArtifactTargets,
	publishedPackageArtifactTargetsReusableForFiles,
	type PublishedPackageArtifactBuildTarget,
} from '#worker/package-runtime/published-bundle-artifacts.ts'
import type { PreparedKodyGraphCache } from '#worker/package-runtime/module-graph.ts'
import {
	buildPublishedPackageArtifactTargetBundle,
	memoizePublishedPackageArtifactBuilders,
	type PublishedPackageArtifactBuilders,
	persistTargetFailure,
} from '#worker/package-runtime/published-bundle-artifact-persist.ts'
import {
	type BundleArtifactDependency,
	hasPublishedRuntimeArtifacts,
	hasPublishedSourceSnapshot,
	loadPublishedSourceManifestSnapshot,
	loadPublishedSourceSnapshot,
	writePublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	loadStagedTransferPackages,
	StagedTransferPackageUnavailable,
} from '#worker/package-runtime/staged-transfer-packages.ts'
import {
	runWithStagedTransferPackages,
	type StagedTransferPackage,
} from '#worker/package-runtime/staged-transfer-overlay.ts'
import { planRepoSessionContentEdits } from './plan-repo-session-content-edits.ts'
import { searchRepoWorkspace } from './repo-session-search.ts'
// Keep serving reconciliation off the RepoSession startup graph.
import type {
	PackageServingUpdate,
	PackageServingUpdateQueue,
} from './package-serving-update.ts'
import {
	resolveRepoWorkspacePath,
	toExternalRepoPath,
	toRepoSessionInfoResult,
	toRepoSessionTreeResult,
} from './repo-session-tree.ts'
import {
	runPackageTypecheckLanguageService,
	runRepoSourceWalkChecks,
	validatePackageBundles,
} from './checks.ts'
import { createRepoChecksError } from './repo-checks-failed-error.ts'
import { confirmRemoteRefAtCommit } from './confirm-remote-ref.ts'
import { readRemoteRefNotConfirmedError } from './remote-ref-not-confirmed-error.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { checkOidcWebhookPublish } from '#worker/package-registry/oidc-webhook-publish.ts'
import { pausedSessionMovedMessage } from '#worker/credentials/credential-needs-approval.ts'
import {
	isolatedArtifactRebuildStagingKeyBelongsToUser,
	isolatedArtifactRebuildStagingKeyForUser,
	isolatedArtifactRebuildStagingTtlSeconds,
	type IsolatedArtifactBuildCheckRequest,
	type IsolatedArtifactReuseScanOutcome,
	type IsolatedArtifactReuseScanRequest,
	type IsolatedArtifactRebuildOutcome,
	type IsolatedArtifactRebuildRequest,
	type IsolatedArtifactRebuildTargetResult,
	type IsolatedUploadedBuildPersistRequest,
} from './isolated-artifact-rebuild.ts'
import {
	isolatedCheckStagingKeyBelongsToUser,
	type IsolatedCheckPhaseOutcome,
	type IsolatedCheckPhaseRequest,
} from './isolated-check-phases.ts'
import {
	artifactBuildFailureMessage,
	isRepoCheckStep,
	type RepoCheckStep,
} from './isolated-runner-limit-message.ts'
import type {
	EntitySourceRow,
	RepoSearchMode,
	RepoSearchOutputMode,
	RepoExternalPublishResult,
	RepoExternalRefCheckResult,
	RepoSourceBootstrapResult,
	RepoSessionApplyEditsResult,
	RepoSessionEdit,
	RepoSessionCheckRun,
	RepoSessionCheckStatus,
	RepoSessionDiscardResult,
	RepoSessionPublishResult,
	RepoSessionRebaseResult,
	RepoSessionRow,
	RepoSessionSearchResult,
	RepoSessionTreeResult,
	RepoSessionLastPublish,
} from './types.ts'
import {
	finalizePublishedEntitySource,
	publishFromExternalRef as publishExternalRefSource,
} from './external-publish.ts'
import { PublishSupersededError } from './publish-superseded-error.ts'
import { getStagedJson, putStagedJson } from './chunked-kv-staging.ts'
import { createEphemeralGitWorkspace } from './ephemeral-git-workspace.ts'
import {
	bindPublishHeavyWork,
	createInlinePublishWorkRunner,
	createIsolatedPublishWorkRunner,
	publishWorkIgnoredDeclarationFiles,
	runStagedPublishWorkStep,
	stagePublishWorkFiles,
	type ExternalRefCloneRequest,
	type ExternalRefCloneResult,
	type PublishWorkChecksInput,
	type PublishWorkRequest,
	type PublishWorkRunner,
	type PublishWorkTree,
} from './publish-work.ts'
import {
	createSourceRootKodyIgnoreMatcher,
	kodyIgnoreFilePath,
	omitKodyIgnoredFiles,
} from './kodyignore.ts'
import {
	buildWorkspaceSqliteTooBigCallerMessage,
	cloneExternalPublishWorkspace,
	isWorkspaceSqliteTooBigMessage,
} from './external-publish-clone.ts'
import { collectArtifactPublishFiles } from './artifact-publish-source.ts'
import {
	isArtifactAncestor,
	readArtifactBranchHead,
	readPinnedArtifactCommit,
} from './artifact-objects.ts'
import { classifyExternalPublishCloneError } from './requested-commit-error.ts'
import {
	buildArtifactsHeadChangedBeforePublishMessage,
	buildPublishedCommitMovedDuringPublishMessage,
	isPublishedCommitMovedDuringPublishMessage,
} from './publish-concurrency-caller-error.ts'
import {
	attachPublishPhaseTimings,
	timePublishExternalPushPhase,
	type PublishPhaseTimings,
} from './publish-phase-timing.ts'
import {
	buildRepoSessionWorkspaceName,
	measureRepoSessionWorkspaceBlobBytes,
	purgeRepoSessionWorkspaceBlobs,
} from './repo-session-blobs.ts'
import {
	prepareStagedPackageCheckUpload,
	type PackageCheckPrepareRequest,
	type PackageCheckPrepareResult,
} from './package-check-upload.ts'
import {
	buildRepoApplyPatchParseCallerMessage,
	buildRepoSessionDirectoryTargetMessage,
	buildRepoSessionEmptyBaseMovedMessage,
	buildRepoSessionEmptyPublishMessage,
	buildRepoSessionInactiveMessage,
	buildRepoSessionNotFoundForUserMessage,
	buildRepoSessionNotFoundMessage,
	externalPathFromRawWorkspaceEisdirMessage,
	isGitPushNotFastForwardError,
	isRawWorkspaceEisdirMessage,
	type RepoSessionDirectoryTargetKind,
} from './repo-session-caller-error.ts'
import { mergeSourceIntoSessionBranch } from './repo-session-rebase-merge.ts'
import {
	assertPackagePrivateVisibilityChangeAllowed,
	assertPackageSourceOverwriteAllowed,
	assertPublishedPackageSourceRepoHead,
	buildSourceRecoveryProblemMessage,
	loadPriorPackageManifestContent,
} from './source-safety-policy.ts'
import {
	hasTransferWriteBlock,
	hasUnreconciledTransfer,
	transferBranchLagMessage,
} from './transfer-branch-lag.ts'
import {
	attachPublishGitNoteBestEffort,
	buildPublishGitNote,
	readPublishGitNoteFromArtifactsRepo,
	type KodyPublishGitNoteChecks,
} from './publish-git-notes.ts'
import {
	createIsomorphicGitFs,
	isGitObjectNotFoundError,
} from './isomorphic-git-fs.ts'
import { loadIsomorphicGit, type IsomorphicGit } from './isomorphic-git-lazy.ts'
import { stageWorkspaceChanges } from './stage-workspace-changes.ts'
import {
	isTransientArtifactsGitError,
	runArtifactsGitWithRetry,
	wrapArtifactsGitHttpError,
} from './artifacts-git-retry.ts'
import {
	buildRepoDiffTooLargeMessage,
	buildRepoLargeFileMessage,
	isRepoDiffTooLargeMessage,
	maxRepoSourceFileBytes,
	maxRepoSourceFileDiffLines,
	measureRepoSourceFileBytes,
	measureRepoSourceFileLines,
} from './large-file-policy.ts'
import {
	deleteStorageBucketInventory,
	maybeRefreshStorageBucketEstimate,
	registerStorageBucketAndWait,
	repoSessionStorageBucketId,
	storageBucketInventoryExists,
} from '#worker/storage-buckets/service.ts'
import {
	pushServerTiming,
	type ServerTimingEntry,
} from '#worker/server-timing.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

const repoSessionWorkspacePrefix = '/session'
const lastCheckStatusStorageKey = 'repo-session:last-check-status'
const lastCheckStepStorageKey = 'repo-session:last-check-step'
const lastPublishStorageKey = 'repo-session:last-publish'

type RepoSessionPublishInput = {
	sessionId: string
	userId: OwnerId
	force?: boolean
	destructiveOverwriteConfirmed?: boolean
	privateVisibilityChangeConfirmed?: boolean
	rebuildPackageArtifacts?: boolean
	trackPackageFinalization?: boolean
	absorbedUpstreamCommit?: string
	expectedPackageScope?: string
	commitMessage?: string
	credentialNeedsApproved?: boolean
	requestedByUserId?: string | null
	promotePublished?: boolean
	/** Refuse unless the session still holds exactly this commit. */
	expectedHeadCommit?: string
	/** The publishing request; a profile-bound one must reach every import. */
	publisherRequest?: RequestContext | null
}

type RepoExternalRefPublishInput = {
	build?: BuildCheckContext
	sessionId: string
	sourceId: string
	userId: OwnerId
	newCommit: string
	/** Branch holding `newCommit` when it is not on the default branch. */
	branch?: string
	expectedHead?: string | null
	expectedPublishedCommit?: string | null
	allowForce?: boolean
	destructiveOverwriteConfirmed?: boolean
	baseUrl?: string
	rebuildPackageArtifacts?: boolean
	expectedPackageScope?: string
	protectedMainMerge?: boolean
	credentialNeedsApproved?: boolean
	requirePackageDocs?: boolean

	enforceAppCapabilities?: boolean
	requestedByUserId?: string | null
	publisherRequest?: RequestContext | null
	deferBundleCheckToRebuild?: boolean
	reconciledPush?: boolean
	assetsDigest?: string
	publisherAssets?: PublisherAssets
	uploadedBuildId?: string
	resumeFinalize?: boolean
	refuseCredentialNeedsApproval?: boolean
	beforeFinalize?: () => Promise<void>
}

const cachedSessionStateStorageKeyPrefix = 'repo-session:state:'
const defaultSessionBranch = 'main'
const publishedSessionRetentionMs = 14 * 24 * 60 * 60 * 1000
/**
 * Appended to successful `publishSession` messages so agents know the
 * workspace scratch no longer counts toward `storage_bytes`. Catalog rows
 * stay for {@link publishedSessionRetentionMs} (or until discard).
 */
export const publishedSessionScratchReleasedNotice =
	'This session is now closed: later edits and checks on it fail, so call repoOpenSession for a new session to keep working. Session scratch no longer counts toward storage; the catalog row is retained for 14 days (repoDiscardSession removes it sooner).'
const sessionCommitAuthor = {
	name: 'Kody Repo Session',
	email: 'repo-session@local.invalid',
}

type CachedRepoSessionState = {
	sessionRow: RepoSessionRow
	source: EntitySourceRow
}

type RawGitPushInput = Parameters<IsomorphicGit['git']['push']>[0]
type CreateGit = typeof createGit

function nowIso() {
	return new Date().toISOString()
}

function getCachedSessionStateStorageKey(sessionId: string) {
	return `${cachedSessionStateStorageKeyPrefix}${sessionId}`
}

// D1 read replicas can lag briefly behind the primary; when we know a row was
// just inserted (for example, openSession persisted a fresh repo session before
// returning to the worker), an immediate read from a different request handler
// may still miss it. A short retry with backoff papers over that lag without
// resorting to global throttling.
const repoLookupRetryDelaysMs = [50, 100, 200, 400] as const

async function readWithRetry<T>(
	read: () => Promise<T | null>,
	delaysMs: ReadonlyArray<number> = repoLookupRetryDelaysMs,
): Promise<T | null> {
	let result = await read()
	if (result != null) return result
	for (const delayMs of delaysMs) {
		await new Promise((resolve) => setTimeout(resolve, delayMs))
		result = await read()
		if (result != null) return result
	}
	return null
}

async function readRepoSessionWithRetry(
	env: Env,
	input: { userId: OwnerId; sessionId: string },
) {
	return readWithRetry(() => getRepoSessionById(env, input))
}

async function readEntitySourceWithRetry(db: D1Database, sourceId: string) {
	return readWithRetry(() => getEntitySourceById(db, sourceId))
}

function compactArtifactsRepoSuffix(value: string) {
	const compact = value.replace(/[^a-zA-Z0-9]/g, '').toLowerCase()
	return compact.length > 0 ? compact : 'session'
}

function buildSessionBranchName(sessionId: string) {
	const readable = compactArtifactsRepoSuffix(sessionId).slice(0, 32)
	const unique = crypto.randomUUID().replaceAll('-', '')
	return `sessions/${readable}-${unique}`
}

function isSessionBranchRef(ref: string) {
	const branch = ref.startsWith('refs/heads/')
		? ref.slice('refs/heads/'.length)
		: ref
	return branch.startsWith('sessions/')
}

function buildPublishedSessionExpiresAt(now: Date = new Date()) {
	return new Date(now.valueOf() + publishedSessionRetentionMs).toISOString()
}

function buildPendingExternalReconcile(
	db: D1Database,
	source: EntitySourceRow,
) {
	if (source.entity_kind !== 'package') return undefined
	return { db, source }
}

async function resolveLiveSourceHeadCommit(env: Env, source: EntitySourceRow) {
	const head = await withDeadline(
		{ label: 'artifacts.source_head', timeoutMs: outboundTimeoutMs.artifacts },
		() => resolveArtifactSourceHead(env, source.repo_id),
	)
	return head.commit
}

async function ensureArtifactRepoRemote(input: {
	repo: {
		info: () => Promise<{ remote: string } | null>
		createToken: (
			scope?: 'write' | 'read',
			ttl?: number,
		) => Promise<{
			plaintext: string
		}>
	}
	scope?: 'write' | 'read'
	pendingReconcile?: {
		db: D1Database
		source: Pick<EntitySourceRow, 'id' | 'user_id'>
	}
}) {
	const info = await withDeadline(
		{ label: 'artifacts.info', timeoutMs: outboundTimeoutMs.artifacts },
		() => input.repo.info(),
	)
	if (!info?.remote) {
		throw new Error('Artifact repo remote URL is unavailable.')
	}
	const tokenTtlSeconds = 3600
	const scope = input.scope ?? 'write'
	const token = await withDeadline(
		{ label: 'artifacts.create_token', timeoutMs: outboundTimeoutMs.artifacts },
		() => input.repo.createToken(scope, tokenTtlSeconds),
	)
	if (scope === 'write' && input.pendingReconcile) {
		await markEntitySourcePendingExternalReconcile(input.pendingReconcile.db, {
			id: input.pendingReconcile.source.id,
			userId: input.pendingReconcile.source.user_id,
			tokenExpiresAt: new Date(
				Date.now() + tokenTtlSeconds * 1000,
			).toISOString(),
		})
	}
	return {
		remote: info.remote,
		token: token.plaintext,
	}
}

function buildGitCloneAuth(input: { remote: string; token: string }) {
	return {
		url: input.remote,
		...buildArtifactsGitAuth({ token: input.token }),
	}
}

class RepoSessionBase extends DurableObject<Env> {
	readonly #writeMeter: ReturnType<typeof meterSessionWrites>
	readonly workspace: Workspace
	readonly fileSystem: WorkspaceFileSystem
	readonly rawGitFileSystem: ReturnType<typeof createIsomorphicGitFs>
	readonly state: ReturnType<typeof createWorkspaceStateBackend>

	constructor(original: DurableObjectState, env: Env) {
		super(
			original,
			withPackageAppAdmissionWrites(env, (work) => original.waitUntil(work)),
		)
		const meter = meterSessionWrites(this.ctx, env, 'RepoSession')
		this.ctx = meter.ctx
		this.#writeMeter = meter
		// Workspace retains its SQL handle, so install the meter before creating it.
		this.workspace = new Workspace({
			sql: this.ctx.storage.sql,
			name: () => buildRepoSessionWorkspaceName(this.ctx.id.toString()),
			r2: this.env.REPO_SESSION_BLOBS,
		})
		this.fileSystem = new WorkspaceFileSystem(this.workspace)
		this.rawGitFileSystem = createIsomorphicGitFs(this.fileSystem)
		this.state = createWorkspaceStateBackend(this.workspace)
	}

	private packageServingUpdateQueue?: PackageServingUpdateQueue
	private packageMergeLock: Promise<void> = Promise.resolve()

	private async withPackageMergeLock<T>(run: () => Promise<T>): Promise<T> {
		const previous = this.packageMergeLock
		let release!: () => void
		this.packageMergeLock = new Promise<void>((resolve) => {
			release = resolve
		})
		await previous
		try {
			return await run()
		} finally {
			release()
		}
	}

	async #servingQueue() {
		const { PackageServingUpdateQueue } =
			await import('./package-serving-update.ts')
		return (this.packageServingUpdateQueue ??= new PackageServingUpdateQueue(
			this.ctx.storage,
			undefined,
			this.#writeMeter.bind,
		))
	}

	async updatePackageServing(update: PackageServingUpdate) {
		const queue = await this.#servingQueue()
		const result = await queue.run(this.env, update)
		if (update.kind === 'advance' && result.advanced && result.packageId) {
			const { packageId } = result
			this.ctx.waitUntil(
				import('#worker/package-runtime/package-app-prewarm.ts')
					.then(({ prewarmPublishedPackageApp }) =>
						prewarmPublishedPackageApp({ env: this.env, ...update, packageId }),
					)
					.catch((error: unknown) => {
						reportHandledError(packageAppPrewarmFailureLabel, error)
					}),
			)
		}
		return result
	}

	private gitApi: ReturnType<CreateGit> | null = null

	private async ensureGit() {
		if (!this.gitApi) {
			const { createGit: createShellGit } = await loadIsomorphicGit()
			this.gitApi = createShellGit(this.fileSystem, repoSessionWorkspacePrefix)
		}
		return this.gitApi
	}

	private initializedSessionId: string | null = null

	/**
	 * Clone an Artifacts remote with brief retries for transient HTTP 5xx /
	 * 429 and isomorphic-git packfile corruption (KODY-CLOUDFLARE-55). Retries
	 * always reset the DO workspace so a partial unpack cannot poison the next
	 * attempt. Callers that already expect a clean tree (openSession / publish)
	 * pass `resetBeforeFirstAttempt`.
	 */
	private async cloneArtifactsRepoWithRetry(input: {
		remote: string
		token: string
		branch?: string | null
		resetBeforeFirstAttempt?: boolean
	}) {
		let attempt = 0
		try {
			await runArtifactsGitWithRetry(async () => {
				if (attempt > 0 || input.resetBeforeFirstAttempt) {
					await this.resetWorkspace()
				}
				attempt += 1
				await this.workspace.mkdir(repoSessionWorkspacePrefix, {
					recursive: true,
				})
				await (
					await this.ensureGit()
				).clone({
					dir: repoSessionWorkspacePrefix,
					...(input.branch
						? {
								branch: input.branch,
								singleBranch: true,
							}
						: {}),
					...buildGitCloneAuth({
						remote: input.remote,
						token: input.token,
					}),
				})
			})
		} catch (error) {
			// Only wrap Artifacts-transient signatures (HTTP 5xx / packfile
			// corruption). Bare Cloudflare opaque internals must stay unwrapped
			// so repoOpenSession can still match and retry with a fresh
			// session id (KODY-CLOUDFLARE-4H).
			if (isTransientArtifactsGitError(error)) {
				throw wrapArtifactsGitHttpError({
					operation: 'git clone',
					remote: input.remote,
					error,
				})
			}
			const message = getErrorMessage(error)
			if (isWorkspaceSqliteTooBigMessage(message)) {
				throw new Error(
					buildWorkspaceSqliteTooBigCallerMessage('Repo session clone'),
					{ cause: error },
				)
			}
			throw error
		}
	}

	// In-memory cache for the active DO instance. This serves as the primary
	// fallback for follow-up RPC calls on the same sessionId so that even the
	// shortest replication lag between D1 writes and reads does not surface as
	// a spurious "Repo session was not found" error during scheduled runs.
	private readonly inMemorySessionState = new Map<
		string,
		CachedRepoSessionState
	>()

	async getEstimatedBytes(): Promise<{ estimatedBytes: number }> {
		return { estimatedBytes: await this.readEstimatedWorkspaceBytes() }
	}

	private async readEstimatedWorkspaceBytes(): Promise<number> {
		const r2Bytes = await measureRepoSessionWorkspaceBlobBytes({
			blobs: this.env.REPO_SESSION_BLOBS,
			durableObjectId: this.ctx.id.toString(),
		})
		return this.ctx.storage.sql.databaseSize + r2Bytes
	}

	private refreshStoredEstimate(sessionId: string, userId: OwnerId): void {
		maybeRefreshStorageBucketEstimate({
			env: this.env,
			userId,
			storageId: repoSessionStorageBucketId(sessionId),
			readEstimatedBytes: async () => this.readEstimatedWorkspaceBytes(),
			waitUntil: (promise) => this.ctx.waitUntil(promise),
		})
	}

	private async purgeWorkspaceBlobs(): Promise<void> {
		await purgeRepoSessionWorkspaceBlobs({
			blobs: this.env.REPO_SESSION_BLOBS,
			durableObjectId: this.ctx.id.toString(),
		})
	}

	private async deleteStorageInventory(
		sessionId: string,
		userId: OwnerId,
	): Promise<void> {
		await deleteStorageBucketInventory({
			db: this.env.APP_DB,
			userId,
			storageId: repoSessionStorageBucketId(sessionId),
		})
	}

	/**
	 * After a successful publish, durable source lives in Artifacts + the
	 * published snapshot. Drop workspace scratch and its storage-bucket
	 * inventory so leftover session bytes cannot push the owner over their
	 * plan storage limit. Keeps the catalog row (`published` + expires_at).
	 * Idempotent and never throws: publish already committed; cleanup failure
	 * must not fail the capability or block getSessionInfo heal. Cron expiry
	 * still purges leftovers.
	 */
	private async releasePublishedSessionScratch(
		sessionId: string,
		userId: OwnerId,
	): Promise<void> {
		try {
			await this.clearCachedSessionState(sessionId)
			await this.resetWorkspace().catch(() => {
				// Best-effort; R2 prefix purge below is the safety net.
			})
			await this.purgeWorkspaceBlobs()
			await this.deleteStorageInventory(sessionId, userId)
			this.initializedSessionId = null
		} catch (error) {
			console.warn(
				JSON.stringify({
					message: 'published session scratch release failed',
					sessionId,
					error: getErrorMessage(error),
				}),
			)
		}
	}

	private async readCachedSessionState(
		sessionId: string,
	): Promise<CachedRepoSessionState | null> {
		const inMemory = this.inMemorySessionState.get(sessionId)
		if (inMemory) {
			return inMemory
		}
		const persisted =
			(await this.ctx.storage.get<CachedRepoSessionState | null>(
				getCachedSessionStateStorageKey(sessionId),
			)) ?? null
		if (persisted) {
			this.#writeMeter.bind(persisted.sessionRow.user_id)
			this.inMemorySessionState.set(sessionId, persisted)
		}
		return persisted
	}

	private async writeCachedSessionState(
		state: CachedRepoSessionState,
	): Promise<void> {
		this.#writeMeter.bind(state.sessionRow.user_id)
		this.inMemorySessionState.set(state.sessionRow.id, state)
		await this.ctx.storage.put(
			getCachedSessionStateStorageKey(state.sessionRow.id),
			state,
		)
	}

	private async clearCachedSessionState(sessionId: string): Promise<void> {
		this.inMemorySessionState.delete(sessionId)
		await this.ctx.storage.put(getCachedSessionStateStorageKey(sessionId), null)
	}

	private async touchRepoSession(sessionRow: RepoSessionRow) {
		await updateRepoSession(this.env, {
			id: sessionRow.id,
			userId: sessionRow.user_id,
		})
	}

	private async getSessionState(
		sessionId: string,
		userId: OwnerId,
		options: {
			allowedStatuses?: ReadonlyArray<RepoSessionRow['status']>
			/**
			 * When false, skip artifact remote mint + workspace clone. Use for
			 * catalog-only reads (getSessionInfo) so inspecting a published
			 * session cannot rehydrate scratch that publish already released.
			 */
			initialize?: boolean
		} = {},
	) {
		const cachedState = await this.readCachedSessionState(sessionId)
		// Prefer fresh catalog reads so correctness-sensitive flows like
		// rebaseSession and publishSession always observe the latest
		// base_commit and published_commit. The cache is only a fallback for
		// when a catalog read genuinely cannot see a row immediately after
		// openSession inserted it; this keeps scheduled jobs from throwing
		// "Repo session was not found" while still letting concurrent
		// mutations through updateRepoSession / updateEntitySource drive
		// rebase and publish decisions.
		const sessionRow =
			(await readRepoSessionWithRetry(this.env, { userId, sessionId })) ??
			cachedState?.sessionRow ??
			null
		if (!sessionRow) {
			throw new McpCallerError(buildRepoSessionNotFoundMessage(sessionId))
		}
		if (sessionRow.user_id !== userId) {
			throw new McpCallerError(
				buildRepoSessionNotFoundForUserMessage(sessionId),
			)
		}
		this.#writeMeter.bind(sessionRow.user_id)
		const allowedStatuses = options.allowedStatuses ?? ['active']
		if (!allowedStatuses.includes(sessionRow.status)) {
			throw new McpCallerError(
				buildRepoSessionInactiveMessage(sessionId, sessionRow.status),
			)
		}
		const source =
			(await readEntitySourceWithRetry(
				this.env.APP_DB,
				sessionRow.source_id,
			)) ??
			(cachedState?.source?.id === sessionRow.source_id
				? cachedState.source
				: null)
		if (!source) {
			// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the id comes from a stored row, not from the caller
			throw new Error(`Source "${sessionRow.source_id}" was not found.`)
		}
		await this.writeCachedSessionState({ sessionRow, source })
		const sourceRepo = await withDeadline(
			{
				label: 'artifacts.source_repo',
				timeoutMs: outboundTimeoutMs.artifacts,
			},
			() => resolveArtifactSourceRepo(this.env, source.repo_id),
		)
		const access = await ensureArtifactRepoRemote({
			repo: sourceRepo,
			scope: 'write',
			pendingReconcile: buildPendingExternalReconcile(this.env.APP_DB, source),
		})
		// Catalog-only reads (getSessionInfo) skip clone so inspecting a
		// published session cannot rehydrate scratch publish already released.
		if (options.initialize !== false) {
			await this.initialize({
				sessionId: sessionRow.id,
				repoRemote: access.remote,
				repoToken: access.token,
				sessionBranch: sessionRow.session_branch,
			})
		}
		return {
			sessionRow,
			source,
			sourceRepo,
			sessionAccess: access,
		}
	}

	private async ensureRemote(input: { name: string; url: string }) {
		const existing = await (
			await this.ensureGit()
		).remote({
			dir: repoSessionWorkspacePrefix,
			list: true,
		})
		const remotes = Array.isArray(existing) ? existing : []
		const current = remotes.find((remote) => remote.remote === input.name)
		if (current?.url === input.url) {
			return
		}
		if (current) {
			await (
				await this.ensureGit()
			).remote({
				dir: repoSessionWorkspacePrefix,
				remove: input.name,
			})
		}
		await (
			await this.ensureGit()
		).remote({
			dir: repoSessionWorkspacePrefix,
			add: {
				name: input.name,
				url: input.url,
			},
		})
	}

	private async resetWorkspace() {
		const gitConfigPath = `${repoSessionWorkspacePrefix}/.git/config`
		for (let attempt = 0; attempt < 2; attempt += 1) {
			await this.workspace.rm(repoSessionWorkspacePrefix, {
				force: true,
				recursive: true,
			})
			const [workspaceExists, gitConfigExists] = await Promise.all([
				this.workspace.exists(repoSessionWorkspacePrefix),
				this.workspace.exists(gitConfigPath),
			])
			if (!workspaceExists && !gitConfigExists) {
				this.initializedSessionId = null
				return
			}
		}
		throw new Error(
			`Failed to remove repo session workspace "${repoSessionWorkspacePrefix}" cleanly.`,
		)
	}

	private async hasExpectedOriginRemote(expectedUrl: string) {
		try {
			const remotes = await (
				await this.ensureGit()
			).remote({
				dir: repoSessionWorkspacePrefix,
				list: true,
			})
			if (!Array.isArray(remotes)) {
				return false
			}
			return remotes.some(
				(remote) => remote.remote === 'origin' && remote.url === expectedUrl,
			)
		} catch (error) {
			reportHandledError('has-expected-origin-remote-list', error)
			return false
		}
	}

	private async readManifestFromWorkspace(
		manifestPath: string,
		expectedPackageScope?: string,
	) {
		const manifestContent = await this.workspace.readFile(
			resolveRepoWorkspacePath(manifestPath, repoSessionWorkspacePrefix),
		)
		if (manifestContent == null) {
			throw new McpCallerError(`Manifest "${manifestPath}" was not found.`)
		}
		return parseAuthoredPackageJson({
			content: manifestContent,
			manifestPath,
			expectedPackageScope,
		})
	}

	/** A history-replacing publish commits with no parents. */
	private async headCommitReplacedHistory() {
		const [head] = await (
			await this.ensureGit()
		).log({
			dir: repoSessionWorkspacePrefix,
			depth: 1,
		})
		return Array.isArray(head?.parent) && head.parent.length === 0
	}

	private async getHeadCommit() {
		const log = await this.readSessionLog(1)
		return log[0]?.oid ?? null
	}

	/** Empty when HEAD is unborn (a session opened on an empty plain repo). */
	private async readSessionLog(depth?: number) {
		try {
			return await (
				await this.ensureGit()
			).log({
				dir: repoSessionWorkspacePrefix,
				depth,
			})
		} catch (error) {
			if (isGitObjectNotFoundError(error) && !(await this.hasHeadCommit())) {
				return []
			}
			throw error
		}
	}

	private async hasHeadCommit() {
		const { git } = await loadIsomorphicGit()
		try {
			await git.resolveRef({
				fs: this.rawGitFileSystem,
				dir: repoSessionWorkspacePrefix,
				ref: 'HEAD',
			})
			return true
		} catch (error) {
			if (isGitObjectNotFoundError(error)) return false
			throw error
		}
	}

	/**
	 * Keep HEAD on the session branch. Publish pushes the session branch, so
	 * commits made while HEAD sat on another branch never reach the remote and
	 * the push confirm fails on every retry. Older rebases left HEAD on the
	 * source branch. HEAD is what checks ran on and what publish publishes, so
	 * the session branch moves to it.
	 */
	private async attachHeadToSessionBranch(sessionBranch: string) {
		const { current } = await (
			await this.ensureGit()
		).branch({ dir: repoSessionWorkspacePrefix })
		if (current === sessionBranch) return
		const { git } = await loadIsomorphicGit()
		const fs = this.rawGitFileSystem
		const dir = repoSessionWorkspacePrefix
		const head = await git.resolveRef({ fs, dir, ref: 'HEAD' })
		await git.writeRef({
			fs,
			dir,
			ref: `refs/heads/${sessionBranch}`,
			value: head,
			force: true,
		})
		await git.writeRef({
			fs,
			dir,
			ref: 'HEAD',
			value: `refs/heads/${sessionBranch}`,
			force: true,
			symbolic: true,
		})
		console.warn('repo session HEAD reattached to session branch', {
			scope: 'repo.session-branch-reattach',
			sessionBranch,
			previousBranch: current ?? null,
			head,
		})
	}

	private async commitIfDirty(
		message: string,
		options?: { replaceHistory?: boolean },
	) {
		const replaceHistory = options?.replaceHistory === true
		const { git } = await loadIsomorphicGit()
		const hasChanges = await stageWorkspaceChanges({
			git,
			fileSystem: this.fileSystem,
			dir: repoSessionWorkspacePrefix,
		})
		if (!hasChanges && !replaceHistory) {
			return this.getHeadCommit()
		}
		if (replaceHistory) {
			return await git.commit({
				fs: this.rawGitFileSystem,
				dir: repoSessionWorkspacePrefix,
				message,
				author: sessionCommitAuthor,
				parent: [],
			})
		}
		const commit = await (
			await this.ensureGit()
		).commit({
			dir: repoSessionWorkspacePrefix,
			message,
			author: sessionCommitAuthor,
		})
		return commit.oid
	}

	/**
	 * Push the session branch to the source branch, then require the remote
	 * advertisement to show `expectedCommit` at that ref. Publish moves
	 * `published_commit` and releases session scratch right after this, so a
	 * push that "succeeds" without a durable ref update must fail here
	 * ({@link RemoteRefNotConfirmedError}) instead of stranding the commit.
	 */
	private async pushBranchToRemoteRef(input: {
		branch: string
		remoteRef: string
		remote: string
		token: string
		expectedCommit: string
		force?: boolean
	}) {
		const auth = buildArtifactsGitAuth({ token: input.token })
		const { git, http } = await loadIsomorphicGit()
		const result = await git.push({
			fs: this.rawGitFileSystem as RawGitPushInput['fs'],
			http,
			dir: repoSessionWorkspacePrefix,
			remote: 'origin',
			ref: input.branch,
			remoteRef: input.remoteRef,
			...(input.force === true ? { force: true } : {}),
			onAuth() {
				return auth
			},
		})
		await confirmRemoteRefAtCommit({
			remote: input.remote,
			token: input.token,
			ref: input.remoteRef,
			commit: input.expectedCommit,
		})
		return result
	}

	private buildPublishBaseMovedResult(input: {
		sessionId: string
		sessionBaseCommit: string
		currentPublishedCommit: string | null
	}): Extract<RepoSessionPublishResult, { status: 'base_moved' }> {
		return {
			status: 'base_moved',
			sessionId: input.sessionId,
			publishedCommit: null,
			sessionBaseCommit: input.sessionBaseCommit,
			currentPublishedCommit: input.currentPublishedCommit,
			repairHint: 'repoRebaseSession',
			message:
				'The source repo rejected a non-fast-forward publish. Rebase the session before publishing.',
		}
	}

	private async deleteRemoteBranch(input: { branch: string; token: string }) {
		const auth = buildArtifactsGitAuth({ token: input.token })
		const { git, http } = await loadIsomorphicGit()
		return git.push({
			fs: this.rawGitFileSystem as RawGitPushInput['fs'],
			http,
			dir: repoSessionWorkspacePrefix,
			remote: 'origin',
			ref: input.branch,
			delete: true,
			onAuth() {
				return auth
			},
		})
	}

	/**
	 * After a confirmed history-replace promote, drop every advertised
	 * `sessions/*` ref on this source repo so leftover source-sync (and other
	 * session) branches cannot keep prior objects reachable. Concurrent
	 * sessions are already stranded across the orphan root. Restorable KV
	 * backups are untouched.
	 */
	private async deleteAdvertisedSessionBranches(input: {
		sessionBranch: string
		remote: string
		token: string
	}) {
		const branches = new Set<string>([input.sessionBranch])
		try {
			const refs = await listArtifactServerRefs({
				remote: input.remote,
				token: input.token,
				prefix: 'refs/heads/sessions/',
			})
			for (const entry of refs) {
				if (!isSessionBranchRef(entry.ref)) continue
				const branch = entry.ref.startsWith('refs/heads/')
					? entry.ref.slice('refs/heads/'.length)
					: entry.ref
				branches.add(branch)
			}
		} catch (error) {
			console.warn(
				JSON.stringify({
					message: 'history-replace session ref list failed',
					sessionBranch: input.sessionBranch,
					error: getErrorMessage(error),
				}),
			)
		}
		for (const branch of branches) {
			try {
				await this.deleteRemoteBranch({
					branch,
					token: input.token,
				})
			} catch (error) {
				console.warn(
					JSON.stringify({
						message: 'history-replace session branch delete failed',
						branch,
						error: getErrorMessage(error),
					}),
				)
			}
		}
	}

	private async listWorkspaceFileEntries(
		root = repoSessionWorkspacePrefix,
	): Promise<Array<{ path: string }>> {
		const normalizedRoot = root.replace(/\/+$/, '')
		const entries = await this.workspace.glob(`${normalizedRoot}/**/*`)
		return entries
			.filter((entry) => entry.type === 'file')
			.filter((entry) => !entry.path.includes('/.git/'))
			.sort((left, right) => left.path.localeCompare(right.path))
			.map((entry) => ({ path: entry.path }))
	}

	private async collectWorkspaceFiles(
		root = repoSessionWorkspacePrefix,
	): Promise<Record<string, string>> {
		const snapshot = await this.collectWorkspacePublishSnapshot(root)
		return snapshot.files
	}

	/**
	 * One workspace walk that yields both the relative-path file map and the
	 * tree hash used for checks_outdated. Publish reuses this instead of
	 * globbing and re-reading every file three times.
	 *
	 * With `kodyIgnoreSourceRoot`, files that package's `.kodyignore` drops
	 * stay in the tree hash but are left out of `files`, so they are never
	 * staged for (or loaded by) the publish work isolates.
	 */
	private async collectWorkspacePublishSnapshot(
		root = repoSessionWorkspacePrefix,
		options: { kodyIgnoreSourceRoot?: string } = {},
	): Promise<{
		files: Record<string, string>
		kodyIgnoredPaths: Array<string>
		treeHash: string
	}> {
		const entries = await this.listWorkspaceFileEntries(root)
		const rootPrefix = `${root.replace(/\/+$/, '')}/`
		const ignoredPath =
			options.kodyIgnoreSourceRoot === undefined
				? null
				: createSourceRootKodyIgnoreMatcher({
						ignoreFileContent: await this.workspace.readFile(
							`${rootPrefix}${kodyIgnoreFilePath(options.kodyIgnoreSourceRoot)}`,
						),
						sourceRoot: options.kodyIgnoreSourceRoot,
					})
		const files: Record<string, string> = {}
		const kodyIgnoredPaths: Array<string> = []
		const chunks: Array<string> = []
		for (const entry of entries) {
			// Raw bytes — UTF-8 `readFile` replaces invalid sequences with
			// U+FFFD (PNG `0x89` → `0xFD`), which then poisons `/_assets`.
			const bytes = await this.workspace.readFileBytes(entry.path)
			// Treat an unreadable file as a hard failure so the caller aborts
			// and triggers rollback instead of persisting a KV snapshot that
			// is silently missing files. A null read here usually means the
			// file was unlinked between glob and read, which means the tree
			// we are about to publish is not the tree we scanned.
			if (bytes == null) {
				throw new Error(
					`Failed to read repo session file "${entry.path}" while collecting workspace snapshot.`,
				)
			}
			const relativePath = entry.path.startsWith(rootPrefix)
				? entry.path.slice(rootPrefix.length)
				: entry.path
			const content = bytesToSnapshotString(bytes, relativePath)
			const ignored = ignoredPath?.(relativePath) ?? null
			if (ignored === null) files[relativePath] = content
			else kodyIgnoredPaths.push(ignored)
			chunks.push(`${entry.path}\n${content}\n`)
		}
		const data = new TextEncoder().encode(chunks.join(''))
		const digest = await crypto.subtle.digest('SHA-256', data)
		const treeHash = [...new Uint8Array(digest)]
			.map((byte) => byte.toString(16).padStart(2, '0'))
			.join('')
		return { files, kodyIgnoredPaths, treeHash }
	}

	/**
	 * Session snapshot for the publish work runner: the full-tree hash plus
	 * the `.kodyignore`-filtered tree every staged step reads. Checks apply
	 * `.kodyignore` to package and plain-repo sources alike.
	 */
	private async collectWorkspacePublishWorkTree(source: EntitySourceRow) {
		const snapshot = await this.collectWorkspacePublishSnapshot(
			repoSessionWorkspacePrefix,
			{ kodyIgnoreSourceRoot: source.source_root },
		)
		const tree: PublishWorkTree = {
			files: snapshot.files,
			kodyIgnoredDeclarationFiles: publishWorkIgnoredDeclarationFiles(
				snapshot.kodyIgnoredPaths,
			),
		}
		return { tree, treeHash: snapshot.treeHash }
	}

	private async computeTreeHash(root = repoSessionWorkspacePrefix) {
		const entries = await this.listWorkspaceFileEntries(root)
		const rootPrefix = `${root.replace(/\/+$/, '')}/`
		const chunks: Array<string> = []
		for (const entry of entries) {
			const bytes = await this.workspace.readFileBytes(entry.path)
			const relativePath = entry.path.startsWith(rootPrefix)
				? entry.path.slice(rootPrefix.length)
				: entry.path
			const content =
				bytes == null ? '' : bytesToSnapshotString(bytes, relativePath)
			chunks.push(`${entry.path}\n${content}\n`)
		}
		const data = new TextEncoder().encode(chunks.join(''))
		const digest = await crypto.subtle.digest('SHA-256', data)
		return [...new Uint8Array(digest)]
			.map((byte) => byte.toString(16).padStart(2, '0'))
			.join('')
	}

	private async writeCheckStatus(status: RepoSessionCheckStatus) {
		await this.ctx.storage.put(lastCheckStatusStorageKey, status)
	}

	private async readCheckStatus(): Promise<RepoSessionCheckStatus> {
		return (
			(await this.ctx.storage.get<RepoSessionCheckStatus>(
				lastCheckStatusStorageKey,
			)) ?? {
				runId: null,
				treeHash: null,
				checkedAt: null,
				ok: null,
				results: null,
			}
		)
	}

	private buildPublishGitNoteChecks(
		checkStatus: RepoSessionCheckStatus,
	): KodyPublishGitNoteChecks | null {
		if (!checkStatus.runId || checkStatus.ok == null) {
			return null
		}
		return {
			runId: checkStatus.runId,
			treeHash: checkStatus.treeHash,
			checkedAt: checkStatus.checkedAt,
			ok: checkStatus.ok,
			results: (checkStatus.results ?? []).map((entry) => ({
				kind: entry.kind,
				ok: entry.ok,
				message: entry.message,
			})),
		}
	}

	private async attachSourcePublishGitNote(input: {
		source: EntitySourceRow
		commitOid: string
		remote: string
		token: string
		remoteName?: string
		publishedBy: 'repo_session' | 'source_bootstrap' | 'external_push'
		sessionId?: string | null
		conversationId?: string | null
		baseCommit?: string | null
		previousPublishedCommit?: string | null
		checks?: KodyPublishGitNoteChecks | null
		scope: string
	}) {
		await attachPublishGitNoteBestEffort({
			filesystem: this.fileSystem,
			dir: repoSessionWorkspacePrefix,
			commitOid: input.commitOid,
			remote: input.remote,
			token: input.token,
			remoteName: input.remoteName,
			note: buildPublishGitNote({
				publishedBy: input.publishedBy,
				source: input.source,
				commit: input.commitOid,
				sessionId: input.sessionId,
				conversationId: input.conversationId,
				baseCommit: input.baseCommit,
				previousPublishedCommit: input.previousPublishedCommit,
				checks: input.checks,
			}),
			scope: input.scope,
		})
	}

	private async resolvePublishSource(input: {
		sessionId?: string
		sourceId?: string
		userId: OwnerId
	}) {
		if (input.sessionId) {
			// Catalog first without clone. Published sessions must not
			// rehydrate scratch after publish released storage inventory;
			// active sessions still need the workspace for pre-publish
			// manifest / rebuild fallbacks when no published snapshot exists.
			const { source, sessionRow } = await this.getSessionState(
				input.sessionId,
				input.userId,
				{
					allowedStatuses: ['active', 'published'],
					initialize: false,
				},
			)
			if (sessionRow.status === 'active') {
				await this.getSessionState(input.sessionId, input.userId, {
					allowedStatuses: ['active'],
				})
			}
			return source
		}
		if (!input.sourceId) {
			throw new Error('A sessionId or sourceId is required.')
		}
		const source = await getEntitySourceById(this.env.APP_DB, input.sourceId)
		if (!source || source.user_id !== input.userId) {
			throw new McpCallerError('Repo source was not found for this user.')
		}
		return source
	}

	private async listPackageArtifactTargetsForSource(source: EntitySourceRow) {
		if (source.entity_kind !== 'package') return []
		const manifest = await this.readPackageManifestForPublishedArtifacts(source)
		return collectPublishedPackageArtifactTargets(
			manifest as Parameters<typeof collectPublishedPackageArtifactTargets>[0],
		)
	}

	/**
	 * External publish (KODY-CLOUDFLARE-57) clones into ephemeral FS and never
	 * populates the session Durable Object workspace. The long-lived
	 * `external-publish-${sourceId}` DO can still hold a leftover workspace
	 * from an older clone or initialize(), so listing and staging must prefer
	 * the published source snapshot written from that in-memory clone.
	 */
	private async readPackageManifestForPublishedArtifacts(
		source: EntitySourceRow,
	) {
		const manifestSnapshot = await loadPublishedSourceManifestSnapshot({
			env: this.env,
			userId: source.user_id,
			source,
		})
		if (typeof manifestSnapshot?.manifestContent === 'string') {
			return parseAuthoredPackageJson({
				content: manifestSnapshot.manifestContent,
				manifestPath: source.manifest_path,
			})
		}
		const snapshot = await loadPublishedSourceSnapshot({
			env: this.env,
			userId: source.user_id,
			source,
		})
		const snapshotContent = snapshot?.files[source.manifest_path]
		if (typeof snapshotContent === 'string') {
			return parseAuthoredPackageJson({
				content: snapshotContent,
				manifestPath: source.manifest_path,
			})
		}
		const workspaceContent = await this.workspace.readFile(
			resolveRepoWorkspacePath(
				source.manifest_path,
				repoSessionWorkspacePrefix,
			),
		)
		if (typeof workspaceContent === 'string') {
			return parseAuthoredPackageJson({
				content: workspaceContent,
				manifestPath: source.manifest_path,
			})
		}
		throw new McpCallerError(
			`Manifest "${source.manifest_path}" was not found.`,
		)
	}

	private assertPublishedCommitUnchanged(input: {
		source: EntitySourceRow
		publishedCommit: string
	}) {
		const currentCommit = input.source.published_commit?.trim() || null
		if (currentCommit === input.publishedCommit) return
		throw new Error(
			`Published commit changed from "${input.publishedCommit}" to "${currentCommit ?? 'unpublished'}" during package artifact rebuild; retry this package.`,
		)
	}

	/**
	 * Load source files for the requested published commit's immutable snapshot.
	 * Never stages the current source row's commit when the caller asked for a
	 * different one — that mislabels newer files under an older commit.
	 * Workspace fallback is only allowed when the source is still at that
	 * commit (re-checked after a snapshot miss).
	 */
	private async collectSourceFilesForPublishedArtifactRebuild(
		source: EntitySourceRow,
		publishedCommit: string,
	) {
		const sourceAtPublishedCommit = {
			...source,
			published_commit: publishedCommit,
		}
		const snapshot = await loadPublishedSourceSnapshot({
			env: this.env,
			userId: source.user_id,
			source: sourceAtPublishedCommit,
		})
		if (snapshot && typeof snapshot.files[source.manifest_path] === 'string') {
			return snapshot.files
		}
		// Snapshot miss: only fall back to the session workspace when the
		// source is still published at the requested commit.
		const freshSource = await this.resolvePublishSource({
			sourceId: source.id,
			userId: source.user_id,
		})
		this.assertPublishedCommitUnchanged({
			source: freshSource,
			publishedCommit,
		})
		const workspaceFiles = await this.collectWorkspaceFiles()
		if (typeof workspaceFiles[source.manifest_path] === 'string') {
			return workspaceFiles
		}
		throw new McpCallerError(
			`Manifest "${source.manifest_path}" was not found.`,
		)
	}

	async initialize(input: {
		sessionId: string
		repoRemote: string
		repoToken: string
		sessionBranch?: string | null
	}): Promise<void> {
		if (this.initializedSessionId === input.sessionId) return
		const gitConfigPath = `${repoSessionWorkspacePrefix}/.git/config`
		const hasGitDir = await this.workspace.exists(gitConfigPath)
		if (hasGitDir) {
			const hasExpectedOrigin = await this.hasExpectedOriginRemote(
				input.repoRemote,
			)
			if (!hasExpectedOrigin) {
				await this.resetWorkspace()
			}
		}
		const hasCleanGitDir = await this.workspace.exists(gitConfigPath)
		if (!hasCleanGitDir) {
			await this.cloneArtifactsRepoWithRetry({
				remote: input.repoRemote,
				token: input.repoToken,
				branch: input.sessionBranch,
			})
		}
		this.initializedSessionId = input.sessionId
	}

	/**
	 * Reject write-like targets that are existing directories before the shell
	 * throws raw `EISDIR`. Agents often pass a folder from `repoTree`
	 * (`src` instead of `src/index.ts`). KODY-A6.
	 */
	private async assertWorkspaceEditTargetIsFile(input: {
		path: string
		kind: RepoSessionDirectoryTargetKind
	}) {
		const workspacePath = resolveRepoWorkspacePath(
			input.path,
			repoSessionWorkspacePrefix,
		)
		const stat = await this.workspace.stat(workspacePath)
		if (stat?.type === 'directory') {
			throw new Error(
				buildRepoSessionDirectoryTargetMessage(input.kind, input.path),
			)
		}
	}

	private remapWorkspaceEisdirError(
		error: unknown,
		kind: RepoSessionDirectoryTargetKind,
		fallbackPath?: string,
	): never {
		const message = error instanceof Error ? error.message : String(error)
		if (!isRawWorkspaceEisdirMessage(message)) {
			throw error
		}
		const extracted = externalPathFromRawWorkspaceEisdirMessage(
			message,
			repoSessionWorkspacePrefix,
		)
		const path = extracted ?? fallbackPath ?? 'file'
		throw new Error(buildRepoSessionDirectoryTargetMessage(kind, path), {
			cause: error,
		})
	}

	private async applyWorkspaceEdits(input: {
		edits: Array<RepoSessionEdit>
		dryRun?: boolean
		rollbackOnError?: boolean
	}): Promise<RepoSessionApplyEditsResult> {
		type WorkspaceContentEdit = Exclude<
			RepoSessionEdit,
			{ kind: 'delete' } | { kind: 'move' }
		>
		type WorkspaceStructuralEdit = Extract<
			RepoSessionEdit,
			{ kind: 'delete' } | { kind: 'move' }
		>
		const contentEdits: Array<WorkspaceContentEdit> = []
		const structuralEdits: Array<WorkspaceStructuralEdit> = []
		for (const edit of input.edits) {
			switch (edit.kind) {
				case 'write':
				case 'replace':
				case 'writeJson':
					contentEdits.push(edit)
					break
				case 'delete':
				case 'move':
					structuralEdits.push(edit)
					break
				default: {
					const exhaustive: never = edit
					return exhaustive
				}
			}
		}

		// Structural edits (delete/move) execute after content edits, so a batch
		// that touches the same path from both sides has ambiguous,
		// order-dependent results (a write can be silently discarded). Reject
		// those batches outright: callers split them into separate calls.
		// Comparison keys use the resolved workspace path so aliased
		// spellings (`./src/a.ts`, `src/../exports/a.ts`) still collide.
		const editConflictKey = (path: string) =>
			resolveRepoWorkspacePath(path, repoSessionWorkspacePrefix)
		const contentEditConflictKeys = new Set(
			contentEdits.map((edit) => editConflictKey(edit.path)).filter(Boolean),
		)
		const assertNoContentConflict = (path: string) => {
			if (contentEditConflictKeys.has(editConflictKey(path))) {
				throw new Error(
					`repo session edits cannot combine a delete/move touching "${path}" with a write/replace/writeJson edit for the same path in one call. Split them into separate repoEditFiles calls.`,
				)
			}
		}
		type PlannedStructuralEdit = {
			kind: 'delete' | 'move'
			path: string
			to?: string
			workspacePath: string
			targetWorkspacePath?: string
			changed: boolean
			content: string
			diff: string
		}
		const plannedStructural: Array<PlannedStructuralEdit> = []
		const moveTargets = new Set<string>()
		for (const edit of structuralEdits) {
			if (edit.kind === 'delete') {
				const path = edit.path.trim()
				if (!path) {
					throw new Error('repo session delete edits require path.')
				}
				const workspacePath = resolveRepoWorkspacePath(
					path,
					repoSessionWorkspacePrefix,
				)
				assertNoContentConflict(path)
				const exists = await this.workspace.exists(workspacePath)
				if (!exists) {
					throw new McpCallerError(
						`repo session delete edit target "${path}" was not found.`,
					)
				}
				await this.assertWorkspaceEditTargetIsFile({ path, kind: 'delete' })
				const currentContent =
					(await this.workspace.readFile(workspacePath)) ?? ''
				plannedStructural.push({
					kind: 'delete',
					path,
					workspacePath,
					changed: true,
					content: '',
					diff: formatPatch({
						oldFileName: `a/${path}`,
						newFileName: '/dev/null',
						oldHeader: '',
						newHeader: '',
						hunks: [
							{
								oldStart: 1,
								oldLines: currentContent.split('\n').length,
								newStart: 0,
								newLines: 0,
								lines: currentContent.split('\n').map((line) => `-${line}`),
							},
						],
					}),
				})
				continue
			}
			const fromPath = edit.path.trim()
			const toPath = edit.to?.trim() ?? ''
			if (!fromPath || !toPath) {
				throw new Error('repo session move edits require path and to.')
			}
			if (fromPath === toPath) {
				throw new Error(
					`repo session move edit source and destination are the same: "${fromPath}".`,
				)
			}
			if (moveTargets.has(editConflictKey(toPath))) {
				throw new Error(
					`repo session move edits cannot target the same destination twice: "${toPath}".`,
				)
			}
			moveTargets.add(editConflictKey(toPath))
			const sourceWorkspacePath = resolveRepoWorkspacePath(
				fromPath,
				repoSessionWorkspacePrefix,
			)
			const targetWorkspacePath = resolveRepoWorkspacePath(
				toPath,
				repoSessionWorkspacePrefix,
			)
			assertNoContentConflict(fromPath)
			assertNoContentConflict(toPath)
			const sourceExists = await this.workspace.exists(sourceWorkspacePath)
			if (!sourceExists) {
				throw new McpCallerError(
					`repo session move edit source "${fromPath}" was not found.`,
				)
			}
			await this.assertWorkspaceEditTargetIsFile({
				path: fromPath,
				kind: 'move',
			})
			const targetExists = await this.workspace.exists(targetWorkspacePath)
			if (targetExists) {
				throw new Error(
					`repo session move edit destination "${toPath}" already exists.`,
				)
			}
			const currentContent =
				(await this.workspace.readFile(sourceWorkspacePath)) ?? ''
			plannedStructural.push({
				kind: 'move',
				path: toPath,
				to: toPath,
				workspacePath: sourceWorkspacePath,
				targetWorkspacePath,
				changed: true,
				content: currentContent,
				diff: formatPatch({
					oldFileName: `a/${fromPath}`,
					newFileName: `b/${toPath}`,
					oldHeader: '',
					newHeader: '',
					hunks: [
						{
							oldStart: 1,
							oldLines: currentContent.split('\n').length,
							newStart: 1,
							newLines: currentContent.split('\n').length,
							lines: currentContent.split('\n').map((line) => ` ${line}`),
						},
					],
				}),
			})
		}

		let contentResult: RepoSessionApplyEditsResult = {
			dryRun: input.dryRun ?? false,
			totalChanged: 0,
			edits: [],
		}
		if (contentEdits.length > 0) {
			// Reject directory targets before the shell throws raw EISDIR.
			for (const edit of contentEdits) {
				const path = edit.path.trim()
				if (!path) continue
				await this.assertWorkspaceEditTargetIsFile({
					path,
					kind: edit.kind,
				})
			}
			// @cloudflare/shell planEdits reads every instruction against the
			// file at batch start, so same-path writes overwrite one another.
			// Plan through a staged overlay so sequential edits observe prior
			// results, matching applyUnifiedDiff and the batch contract.
			const plan = await planRepoSessionContentEdits(
				contentEdits.map((edit) => {
					const path = resolveRepoWorkspacePath(
						edit.path,
						repoSessionWorkspacePrefix,
					)
					switch (edit.kind) {
						case 'write':
							if (typeof edit.content !== 'string') {
								throw new Error('repo session write edits require content.')
							}
							return {
								kind: 'write' as const,
								path,
								content: edit.content,
							}
						case 'replace':
							if (typeof edit.search !== 'string') {
								throw new Error('repo session replace edits require search.')
							}
							return {
								kind: 'replace' as const,
								path,
								search: edit.search,
								replacement: edit.replacement ?? '',
								options: edit.options,
							}
						case 'writeJson':
							if (edit.value === undefined) {
								throw new Error('repo session writeJson edits require a value.')
							}
							return {
								kind: 'writeJson' as const,
								path,
								value: edit.value,
								options:
									typeof edit.options?.spaces === 'number'
										? { spaces: edit.options.spaces }
										: undefined,
							}
						default: {
							const exhaustive: never = edit
							return exhaustive
						}
					}
				}),
				async (path) => (await this.workspace.readFile(path)) ?? null,
			)
			// Track prior contents the same way `@cloudflare/shell`
			// `applyTextEdits` does: each changed edit diffs previous → next,
			// and a write earlier in the batch updates previous for later
			// same-path edits. Gate both sides against the shell line ceiling
			// before applyEditPlan so agents never see raw EFBIG.
			const previousContentByPath = new Map<string, string>()
			for (const plannedEdit of plan.edits) {
				const externalPath = toExternalRepoPath(
					plannedEdit.path,
					repoSessionWorkspacePrefix,
				)
				const previousContent = previousContentByPath.has(plannedEdit.path)
					? (previousContentByPath.get(plannedEdit.path) ?? '')
					: ((await this.workspace.readFile(plannedEdit.path)) ?? '')
				if (plannedEdit.changed) {
					const previousLineCount = measureRepoSourceFileLines(previousContent)
					const nextLineCount = measureRepoSourceFileLines(plannedEdit.content)
					if (
						previousLineCount > maxRepoSourceFileDiffLines ||
						nextLineCount > maxRepoSourceFileDiffLines
					) {
						throw new McpCallerError(
							buildRepoDiffTooLargeMessage({
								path: externalPath,
								lineCount: Math.max(previousLineCount, nextLineCount),
							}),
						)
					}
					const byteLength = measureRepoSourceFileBytes(plannedEdit.content)
					if (byteLength > maxRepoSourceFileBytes) {
						throw new McpCallerError(
							buildRepoLargeFileMessage({
								path: externalPath,
								byteLength,
							}),
						)
					}
				}
				previousContentByPath.set(plannedEdit.path, plannedEdit.content)
			}
			let appliedPlan: {
				dryRun: boolean
				totalChanged: number
				edits: Array<{
					path: string
					changed: boolean
					content: string
					diff: string
				}>
			}
			try {
				appliedPlan = await this.state.applyEditPlan(plan, {
					dryRun: input.dryRun,
					rollbackOnError: input.rollbackOnError,
				})
			} catch (error) {
				// Defense in depth: remap any shell EFBIG that slipped past
				// preflight (or arrived wrapped in StateBatchOperationError).
				const message = error instanceof Error ? error.message : String(error)
				if (isRepoDiffTooLargeMessage(message) && message.includes('EFBIG')) {
					const oversized = plan.edits.find((edit) => {
						if (!edit.changed) return false
						return (
							measureRepoSourceFileLines(edit.content) >
							maxRepoSourceFileDiffLines
						)
					})
					const path = oversized
						? toExternalRepoPath(oversized.path, repoSessionWorkspacePrefix)
						: toExternalRepoPath(
								plan.edits.find((edit) => edit.changed)?.path ??
									plan.edits[0]?.path ??
									'file',
								repoSessionWorkspacePrefix,
							)
					const lineCount = oversized
						? measureRepoSourceFileLines(oversized.content)
						: maxRepoSourceFileDiffLines + 1
					throw new McpCallerError(
						buildRepoDiffTooLargeMessage({ path, lineCount }),
					)
				}
				// Same for EISDIR: map to a stable caller-correctable phrase
				// when preflight missed (race, or wrapped batch error). KODY-A6.
				if (isRawWorkspaceEisdirMessage(message)) {
					const extractedPath = externalPathFromRawWorkspaceEisdirMessage(
						message,
						repoSessionWorkspacePrefix,
					)
					const targetEdit = extractedPath
						? plan.edits.find(
								(edit) =>
									toExternalRepoPath(edit.path, repoSessionWorkspacePrefix) ===
									extractedPath,
							)
						: undefined
					const fallbackPath = toExternalRepoPath(
						targetEdit?.path ??
							plan.edits.find((edit) => edit.changed)?.path ??
							plan.edits[0]?.path ??
							'file',
						repoSessionWorkspacePrefix,
					)
					const instructionKind =
						targetEdit?.instruction.kind ?? plan.edits[0]?.instruction.kind
					const kind: RepoSessionDirectoryTargetKind =
						instructionKind === 'replace' || instructionKind === 'writeJson'
							? instructionKind
							: 'write'
					this.remapWorkspaceEisdirError(error, kind, fallbackPath)
				}
				throw error
			}
			contentResult = {
				dryRun: appliedPlan.dryRun,
				totalChanged: appliedPlan.totalChanged,
				edits: appliedPlan.edits.map((edit) => ({
					path: toExternalRepoPath(edit.path, repoSessionWorkspacePrefix),
					changed: edit.changed,
					content: edit.content,
					diff: edit.diff,
				})),
			}
		}

		if (!input.dryRun) {
			for (const planned of plannedStructural) {
				if (planned.kind === 'delete') {
					await this.workspace.rm(planned.workspacePath, { force: true })
					continue
				}
				await this.workspace.writeFile(
					planned.targetWorkspacePath ?? planned.workspacePath,
					planned.content,
				)
				await this.workspace.rm(planned.workspacePath, { force: true })
			}
		}

		const structuralResults = plannedStructural.map((planned) => ({
			path: planned.path,
			changed: planned.changed,
			content: planned.content,
			diff: planned.diff,
		}))
		return {
			dryRun: input.dryRun ?? false,
			totalChanged:
				contentResult.totalChanged +
				structuralResults.filter((edit) => edit.changed).length,
			edits: [...contentResult.edits, ...structuralResults],
		}
	}

	async openSession(input: {
		sessionId: string
		sourceId: string
		userId: OwnerId
		baseUrl: string
		conversationId?: string | null
		sourceRoot?: string | null
		defaultBranch?: string | null
	}) {
		let sessionRow = await getRepoSessionById(this.env, {
			userId: input.userId,
			sessionId: input.sessionId,
		})
		if (!sessionRow) {
			const source = await getEntitySourceById(this.env.APP_DB, input.sourceId)
			if (!source) {
				throw new McpCallerError(`Source "${input.sourceId}" was not found.`)
			}
			if (source.user_id !== input.userId) {
				throw new McpCallerError(
					`Source "${input.sourceId}" was not found for this user.`,
				)
			}
			this.#writeMeter.bind(source.user_id)
			const baseCommit =
				source.entity_kind === 'repo'
					? await resolveLiveSourceHeadCommit(this.env, source)
					: source.published_commit
			// A plain repo with no commits (fresh from repoCreate) opens on an
			// empty tree; the first publish becomes the repo's initial commit.
			if (!baseCommit && source.entity_kind !== 'repo') {
				throw new Error(
					`Source "${source.id}" has no published commit yet. Bootstrap the source repo before opening a repo session.`,
				)
			}
			const unreconciled =
				source.entity_kind === 'package' &&
				(await hasUnreconciledTransfer(this.env.APP_DB, source.id, baseCommit))
			const sourceHead =
				source.entity_kind === 'package'
					? await assertPublishedPackageSourceRepoHead({
							env: this.env,
							source,
							operation: 'repoOpenSession',
							requirePublishedCommitHead: !unreconciled,
						})
					: null
			const sourceRepo =
				sourceHead?.repo ??
				(await withDeadline(
					{
						label: 'artifacts.source_repo',
						timeoutMs: outboundTimeoutMs.artifacts,
					},
					() => resolveArtifactSourceRepo(this.env, source.repo_id),
				))
			const sourceAccess = await ensureArtifactRepoRemote({
				repo: sourceRepo,
				scope: 'write',
				pendingReconcile: buildPendingExternalReconcile(
					this.env.APP_DB,
					source,
				),
			})
			// Plain repos publish to the Artifacts default branch, which is also
			// where the live HEAD (and so the session base) is read from.
			const sourceInfoBranch = sourceHead
				? null
				: (await sourceRepo.info())?.defaultBranch || null
			const sourceDefaultBranch =
				sourceHead?.defaultBranch ??
				(source.entity_kind === 'repo' ? sourceInfoBranch : null)
			const sourceBranch =
				sourceDefaultBranch ??
				input.defaultBranch ??
				sourceInfoBranch ??
				defaultSessionBranch
			if (
				sourceDefaultBranch &&
				input.defaultBranch &&
				input.defaultBranch !== sourceBranch
			) {
				throw new Error(
					`Source "${source.id}" is published from "${sourceBranch}", not "${input.defaultBranch}".`,
				)
			}
			const sessionBranch = buildSessionBranchName(input.sessionId)
			if (baseCommit) {
				await this.cloneArtifactsRepoWithRetry({
					remote: sourceAccess.remote,
					token: sourceAccess.token,
					branch: sourceBranch,
					resetBeforeFirstAttempt: true,
				})
				if (unreconciled && sourceHead?.commit !== baseCommit) {
					const { git, http } = await loadIsomorphicGit()
					await withDeadline(
						{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
						() =>
							git.fetch({
								fs: this.rawGitFileSystem,
								http,
								dir: repoSessionWorkspacePrefix,
								remote: 'origin',
								ref: baseCommit,
								singleBranch: true,
								tags: false,
								onAuth: () =>
									buildArtifactsGitAuth({ token: sourceAccess.token }),
							}),
					)
				}
				await (
					await this.ensureGit()
				).checkout({
					dir: repoSessionWorkspacePrefix,
					ref: baseCommit,
					force: true,
				})
				await (
					await this.ensureGit()
				).checkout({
					dir: repoSessionWorkspacePrefix,
					branch: sessionBranch,
				})
				await (
					await this.ensureGit()
				).push({
					dir: repoSessionWorkspacePrefix,
					remote: 'origin',
					ref: sessionBranch,
					...buildArtifactsGitAuth({ token: sourceAccess.token }),
				})
			} else {
				// Nothing to clone or push yet: the session branch is unborn
				// until the first commit.
				await this.resetWorkspace()
				await this.workspace.mkdir(repoSessionWorkspacePrefix, {
					recursive: true,
				})
				await (
					await this.ensureGit()
				).init({
					dir: repoSessionWorkspacePrefix,
					defaultBranch: sessionBranch,
				})
				await (
					await this.ensureGit()
				).remote({
					dir: repoSessionWorkspacePrefix,
					add: { name: 'origin', url: sourceAccess.remote },
				})
			}
			try {
				const now = nowIso()
				const newSessionRow: RepoSessionRow = {
					id: input.sessionId,
					user_id: input.userId,
					source_id: input.sourceId,
					source_repo_id: source.repo_id,
					session_branch: sessionBranch,
					source_branch: sourceBranch,
					base_commit: baseCommit ?? '',
					source_root: input.sourceRoot ?? source.source_root,
					conversation_id: input.conversationId ?? null,
					status: 'active',
					expires_at: null,
					last_checkpoint_at: null,
					last_checkpoint_commit: baseCommit,
					last_check_run_id: null,
					last_check_tree_hash: null,
					created_at: now,
					updated_at: now,
				}
				await insertRepoSession(this.env, newSessionRow)
				sessionRow = newSessionRow
			} catch (error) {
				await this.deleteRemoteBranch({
					branch: sessionBranch,
					token: sourceAccess.token,
				}).catch((deleteError: unknown) =>
					reportHandledError('open-session-delete-remote-branch', deleteError),
				)
				throw error
			}
		} else {
			if (sessionRow.user_id !== input.userId) {
				throw new McpCallerError(
					buildRepoSessionNotFoundForUserMessage(input.sessionId),
				)
			}
			if (sessionRow.status !== 'active') {
				throw new McpCallerError(
					buildRepoSessionInactiveMessage(input.sessionId, sessionRow.status),
				)
			}
			const source = await getEntitySourceById(
				this.env.APP_DB,
				sessionRow.source_id,
			)
			if (!source) {
				// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the id comes from a stored row, not from the caller
				throw new Error(`Source "${sessionRow.source_id}" was not found.`)
			}
			const sourceRepo = await withDeadline(
				{
					label: 'artifacts.source_repo',
					timeoutMs: outboundTimeoutMs.artifacts,
				},
				() => resolveArtifactSourceRepo(this.env, source.repo_id),
			)
			const access = await ensureArtifactRepoRemote({
				repo: sourceRepo,
				scope: 'write',
				pendingReconcile: buildPendingExternalReconcile(
					this.env.APP_DB,
					source,
				),
			})
			await this.initialize({
				sessionId: sessionRow.id,
				repoRemote: access.remote,
				repoToken: access.token,
				sessionBranch: sessionRow.session_branch,
			})
		}
		const source = await getEntitySourceById(
			this.env.APP_DB,
			sessionRow.source_id,
		)
		if (!source) {
			// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the id comes from a stored row, not from the caller
			throw new Error(`Source "${sessionRow.source_id}" was not found.`)
		}
		await this.writeCachedSessionState({ sessionRow, source })
		await registerStorageBucketAndWait({
			env: this.env,
			userId: sessionRow.user_id,
			storageId: repoSessionStorageBucketId(sessionRow.id),
			kind: 'repo_session',
		})
		this.refreshStoredEstimate(sessionRow.id, sessionRow.user_id)
		return toRepoSessionInfoResult(sessionRow, source)
	}

	async bootstrapSource(input: {
		sessionId: string
		sourceId: string
		userId: OwnerId
		bootstrapAccess?: ArtifactBootstrapAccess | null
		existingHeadCommit?: string
		/**
		 * Forwarded to `runRepoChecks`. Community forks may also set
		 * `runPublishChecks: false` so install can persist an inert source
		 * before its own checks choose live vs adaptation. Default matches
		 * `publishFromExternalRef` (docs required) when checks run.
		 */
		requirePackageDocs?: boolean
		/**
		 * When false, skip the throwing publish-check gate. Community install
		 * persists first and evaluates checks separately.
		 */
		runPublishChecks?: boolean
		/**
		 * Forwarded to `runRepoChecks` so bootstrap rejects a wrong
		 * `package.json#name` scope before advancing published_commit.
		 */
		expectedPackageScope?: string
		edits: Array<{
			kind: 'write' | 'replace' | 'writeJson'
			path: string
			content?: string
			search?: string
			replacement?: string
			value?: unknown
			options?: {
				caseSensitive?: boolean
				regex?: boolean
				wholeWord?: boolean
				contextBefore?: number
				contextAfter?: number
				maxMatches?: number
				spaces?: number
			}
		}>
	}): Promise<RepoSourceBootstrapResult> {
		const serverTiming: Array<ServerTimingEntry> = []
		const source = await getEntitySourceById(this.env.APP_DB, input.sourceId)
		if (!source) {
			throw new McpCallerError(`Source "${input.sourceId}" was not found.`)
		}
		if (source.user_id !== input.userId) {
			throw new McpCallerError(
				`Source "${input.sourceId}" was not found for this user.`,
			)
		}
		if (source.published_commit) {
			throw new Error(
				`Source "${source.id}" already has a published commit. Use repo sessions for later edits.`,
			)
		}
		this.#writeMeter.bind(source.user_id)
		const remoteSetup = await pushServerTiming(
			serverTiming,
			'bootstrap-artifact-remote',
			async () => {
				if (input.bootstrapAccess) {
					return {
						remote: input.bootstrapAccess.remote,
						token: input.bootstrapAccess.token,
						sourceInfo: null,
					}
				}
				const sourceRepo = await withDeadline(
					{
						label: 'artifacts.source_repo',
						timeoutMs: outboundTimeoutMs.artifacts,
					},
					() => resolveArtifactSourceRepo(this.env, source.repo_id),
				)
				const sourceInfo = await sourceRepo.info()
				const access = await ensureArtifactRepoRemote({
					repo: sourceRepo,
					scope: 'write',
					pendingReconcile: buildPendingExternalReconcile(
						this.env.APP_DB,
						source,
					),
				})
				return {
					remote: access.remote,
					token: access.token,
					sourceInfo,
				}
			},
		)
		const targetBranch =
			input.bootstrapAccess?.defaultBranch ??
			remoteSetup.sourceInfo?.defaultBranch ??
			defaultSessionBranch
		const sourceRemoteUrl = buildAuthenticatedArtifactsRemote({
			remote: remoteSetup.remote,
			token: remoteSetup.token,
		})
		if (input.existingHeadCommit) {
			await pushServerTiming(serverTiming, 'bootstrap-git-clone', async () => {
				await this.cloneArtifactsRepoWithRetry({
					remote: remoteSetup.remote,
					token: remoteSetup.token,
					branch: targetBranch,
					resetBeforeFirstAttempt: true,
				})
				const head = await this.getHeadCommit()
				if (head !== input.existingHeadCommit) {
					throw new Error(
						`Forked dest HEAD "${head ?? 'none'}" does not match expected "${input.existingHeadCommit}".`,
					)
				}
				await this.ensureRemote({
					name: 'source',
					url: sourceRemoteUrl,
				})
			})
		} else {
			await pushServerTiming(serverTiming, 'bootstrap-git-init', async () => {
				await this.resetWorkspace()
				await this.workspace.mkdir(repoSessionWorkspacePrefix, {
					recursive: true,
				})
				await (
					await this.ensureGit()
				).init({
					dir: repoSessionWorkspacePrefix,
					defaultBranch: targetBranch,
				})
				await this.ensureRemote({
					name: 'source',
					url: sourceRemoteUrl,
				})
			})
		}
		await pushServerTiming(serverTiming, 'bootstrap-write-files', () =>
			this.applyWorkspaceEdits({
				edits: input.edits as Array<RepoSessionEdit>,
				dryRun: false,
				rollbackOnError: true,
			}),
		)
		const publishedCommit = await pushServerTiming(
			serverTiming,
			'bootstrap-commit',
			async () => {
				const commit = await this.commitIfDirty(
					`Bootstrap source repo ${source.id}`,
				)
				if (!commit) {
					throw new Error(`Source "${source.id}" bootstrap produced no commit.`)
				}
				switch (source.entity_kind) {
					case 'package':
						await this.readManifestFromWorkspace(source.manifest_path)
						break
					case 'repo':
						break
					default: {
						const entityKind: never = source.entity_kind
						throw new Error(`Unsupported entity kind: ${String(entityKind)}`)
					}
				}
				return commit
			},
		)
		if (source.entity_kind === 'package' && input.runPublishChecks !== false) {
			await pushServerTiming(
				serverTiming,
				'bootstrap-repo-checks',
				async () => {
					const checks = await this.runSessionTreeChecks({
						tree: (await this.collectWorkspacePublishWorkTree(source)).tree,
						userId: input.userId,
						checks: {
							mode: 'session',
							manifestPath: source.manifest_path,
							sourceRoot: source.source_root || '/',
							baseUrl: getAppBaseUrl({ env: this.env }),
							sourceId: source.id,
							...(input.expectedPackageScope !== undefined
								? { expectedPackageScope: input.expectedPackageScope }
								: {}),
							...(input.requirePackageDocs === false
								? { requirePackageDocs: false }
								: {}),
						},
					})
					if (!checks.ok) {
						throw createRepoChecksError(checks.results)
					}
				},
			)
		}
		const snapshotFiles = await pushServerTiming(
			serverTiming,
			'bootstrap-workspace-snapshot',
			() => this.collectWorkspaceFiles(),
		)
		if (input.existingHeadCommit && Object.keys(snapshotFiles).length === 0) {
			throw new Error(
				`Source "${source.id}" first-publish from dest HEAD produced an empty workspace snapshot.`,
			)
		}
		const legacyNotice = legacyPlaceholderPublishNotice(
			await checkLegacyPlaceholderPublish({
				env: this.env,
				source,
				files: omitKodyIgnoredFiles(snapshotFiles, source.source_root),
				nextCommit: publishedCommit,
			}),
		)
		const attempt = await claimEntitySourcePublishAttempt(this.env.APP_DB, {
			id: source.id,
			userId: source.user_id,
		})
		if (attempt === null) throw new PublishSupersededError()
		await pushServerTiming(serverTiming, 'bootstrap-credential-needs', () =>
			storePublishedCredentialNeeds({
				env: this.env,
				source,
				publishedCommit,
				files: snapshotFiles,
			}),
		)
		await pushServerTiming(serverTiming, 'bootstrap-credential-stamp', () =>
			storePublishedCredentialStamp({
				env: this.env,
				source,
				publishedCommit,
				files: snapshotFiles,
			}),
		)
		await pushServerTiming(serverTiming, 'bootstrap-git-push', async () => {
			await (
				await this.ensureGit()
			).push({
				dir: repoSessionWorkspacePrefix,
				remote: 'source',
				ref: targetBranch,
				...buildArtifactsGitAuth({ token: remoteSetup.token }),
			})
			// published_commit is set below; require the ref to hold it first.
			await confirmRemoteRefAtCommit({
				remote: remoteSetup.remote,
				token: remoteSetup.token,
				ref: targetBranch,
				commit: publishedCommit,
			})
		})
		await pushServerTiming(serverTiming, 'bootstrap-git-note', () =>
			this.attachSourcePublishGitNote({
				source,
				commitOid: publishedCommit,
				remote: remoteSetup.remote,
				token: remoteSetup.token,
				remoteName: 'source',
				publishedBy: 'source_bootstrap',
				sessionId: input.sessionId,
				previousPublishedCommit: null,
				scope: 'repo.bootstrapSource.publish-git-note',
			}),
		)
		// The snapshot is stored before `published_commit` names the commit. A
		// caller that dies after this call returns then leaves a source whose
		// published commit can be read, never a pointer to a missing snapshot.
		await pushServerTiming(serverTiming, 'bootstrap-published-snapshot', () =>
			writePublishedSourceSnapshot({
				env: this.env,
				source: { ...source, published_commit: publishedCommit },
				files: snapshotFiles,
			}),
		)
		await pushServerTiming(
			serverTiming,
			'bootstrap-published-commit',
			async () => {
				// A failed D1 response can follow a successful move. Keep the
				// commit-keyed snapshot for that move or a concurrent retry.
				const moved = await moveEntitySourcePublishedCommit(this.env.APP_DB, {
					id: source.id,
					userId: source.user_id,
					attempt,
					expectedCommit: source.published_commit,
					publishedCommit,
					manifestPath: source.manifest_path,
					sourceRoot: source.source_root,
				})
				if (!moved) throw new PublishSupersededError()
			},
		)
		return {
			sessionId: input.sessionId,
			publishedCommit,
			message: `Bootstrapped source ${source.id} in ${source.repo_id}.${legacyNotice ? `\n\n${legacyNotice}` : ''}`,
			...(legacyNotice ? { legacyPlaceholderPublishNotice: legacyNotice } : {}),
			files: snapshotFiles,
			serverTiming,
		}
	}

	async getSessionInfo(input: { sessionId: string; userId: OwnerId }) {
		const { sessionRow, source } = await this.getSessionState(
			input.sessionId,
			input.userId,
			{
				allowedStatuses: ['active', 'published'],
				// Catalog + heal only: never re-clone published scratch.
				initialize: false,
			},
		)
		// Lazy heal: older publishes kept counting workspace bytes until
		// discard/expiry. Release scratch the first time a published session
		// still holding inventory is inspected.
		if (
			sessionRow.status === 'published' &&
			(await storageBucketInventoryExists({
				db: this.env.APP_DB,
				userId: sessionRow.user_id,
				storageId: repoSessionStorageBucketId(sessionRow.id),
			}))
		) {
			await this.releasePublishedSessionScratch(
				sessionRow.id,
				sessionRow.user_id,
			)
		}
		await this.touchRepoSession(sessionRow)
		return {
			...toRepoSessionInfoResult(sessionRow, source),
			last_publish: await this.readLastPublish(),
		}
	}

	async discardSession(input: {
		sessionId: string
		userId: OwnerId
	}): Promise<RepoSessionDiscardResult> {
		const sessionRow = await getRepoSessionById(this.env, {
			userId: input.userId,
			sessionId: input.sessionId,
		})
		if (!sessionRow) {
			await this.clearCachedSessionState(input.sessionId)
			await this.deleteStorageInventory(input.sessionId, input.userId)
			return {
				ok: true,
				sessionId: input.sessionId,
				deleted: false,
			}
		}
		if (sessionRow.user_id !== input.userId) {
			throw new McpCallerError(
				buildRepoSessionNotFoundForUserMessage(input.sessionId),
			)
		}
		this.#writeMeter.bind(sessionRow.user_id)
		repoSessionState.parse(
			repoSessionState.is(sessionRow.status) ? 'discarded' : sessionRow.status,
		)
		await updateRepoSession(this.env, {
			id: sessionRow.id,
			userId: sessionRow.user_id,
			status: 'discarded',
			expiresAt: buildPublishedSessionExpiresAt(),
			lastCheckpointAt: nowIso(),
		})
		await this.clearCachedSessionState(input.sessionId)
		await this.resetWorkspace()
		await this.purgeWorkspaceBlobs()
		await this.deleteStorageInventory(input.sessionId, sessionRow.user_id)
		return {
			ok: true,
			sessionId: input.sessionId,
			deleted: true,
		}
	}

	async purgeSession(input: { sessionId: string; userId: OwnerId }) {
		const sessionRow = await getRepoSessionById(this.env, {
			userId: input.userId,
			sessionId: input.sessionId,
		})
		if (sessionRow && sessionRow.user_id !== input.userId) {
			throw new McpCallerError(
				buildRepoSessionNotFoundForUserMessage(input.sessionId),
			)
		}
		if (sessionRow) this.#writeMeter.bind(sessionRow.user_id)
		this.sessionFinalization().stopForPurge()
		await this.clearCachedSessionState(input.sessionId)
		await this.resetWorkspace().catch(() => {
			// deleteAll below clears the SQLite-backed workspace state even if the
			// higher-level workspace adapter cannot remove a path cleanly.
		})
		this.inMemorySessionState.delete(input.sessionId)
		this.initializedSessionId = null
		await this.ctx.storage.deleteAll()
		await this.ctx.storage.deleteAlarm()
		await this.purgeWorkspaceBlobs()
		await this.deleteStorageInventory(input.sessionId, input.userId)
		return {
			ok: true as const,
			sessionId: input.sessionId,
		}
	}

	async cleanupSessionBranch(input: {
		sessionId: string
		userId: OwnerId
		reason: 'expired' | 'abandoned' | 'source_deleted'
	}) {
		const sessionRow = await getRepoSessionById(this.env, {
			userId: input.userId,
			sessionId: input.sessionId,
		})
		if (!sessionRow) {
			await this.deleteStorageInventory(input.sessionId, input.userId)
			return {
				ok: true as const,
				sessionId: input.sessionId,
				branch: '',
				branchDeleted: true,
			}
		}
		if (sessionRow.user_id !== input.userId) {
			throw new McpCallerError(
				buildRepoSessionNotFoundForUserMessage(input.sessionId),
			)
		}
		this.#writeMeter.bind(sessionRow.user_id)
		const sessionBranch = sessionRow.session_branch
		// Remote branch delete is best-effort. Cron selects the same expired
		// rows every tick until the catalog row is removed; a sticky remote
		// failure (for example a broken raw-git fs adapter) must not pin those
		// rows forever and burn ~50 DO wakes each scheduled run.
		let branchDeleted = false
		try {
			branchDeleted = await this.deleteSessionRemoteBranch({
				sessionRow,
			})
		} catch (error) {
			console.warn(
				JSON.stringify({
					message: 'repo session remote branch delete failed',
					reason: input.reason,
					sessionId: input.sessionId,
					branch: sessionBranch,
					error: getErrorMessage(error),
				}),
			)
		}
		await this.clearCachedSessionState(input.sessionId)
		await this.resetWorkspace().catch(() => {
			// Workspace wipe is best-effort; prefix purge below is the R2 safety net.
		})
		// Purge before dropping the catalog row so a failed R2 delete keeps the
		// row for cron retry. A missing row is not ownership proof — do not wipe.
		await this.purgeWorkspaceBlobs()
		await deleteRepoSession(this.env, {
			userId: input.userId,
			sessionId: input.sessionId,
		})
		await this.deleteStorageInventory(input.sessionId, sessionRow.user_id)
		console.info(
			JSON.stringify({
				message: branchDeleted
					? 'repo session branch deleted'
					: 'repo session cleanup completed without remote branch delete',
				reason: input.reason,
			}),
		)
		return {
			ok: true as const,
			sessionId: input.sessionId,
			branch: sessionBranch,
			branchDeleted,
		}
	}

	private async deleteSessionRemoteBranch(input: {
		sessionRow: RepoSessionRow
	}): Promise<boolean> {
		const sessionBranch = input.sessionRow.session_branch
		const source = await getEntitySourceById(
			this.env.APP_DB,
			input.sessionRow.source_id,
		)
		if (!source) {
			const sourceRepo = await resolveExistingArtifactSourceRepo(
				this.env,
				input.sessionRow.source_repo_id,
			)
			if (!sourceRepo) {
				return true
			}
			const access = await ensureArtifactRepoRemote({
				repo: sourceRepo,
				scope: 'write',
			})
			await this.initialize({
				sessionId: input.sessionRow.id,
				repoRemote: access.remote,
				repoToken: access.token,
				sessionBranch,
			})
			await this.deleteRemoteBranch({
				branch: sessionBranch,
				token: access.token,
			})
			return true
		}
		const sourceRepo = await withDeadline(
			{
				label: 'artifacts.source_repo',
				timeoutMs: outboundTimeoutMs.artifacts,
			},
			() => resolveArtifactSourceRepo(this.env, source.repo_id),
		)
		const access = await ensureArtifactRepoRemote({
			repo: sourceRepo,
			scope: 'write',
			pendingReconcile: buildPendingExternalReconcile(this.env.APP_DB, source),
		})
		await this.initialize({
			sessionId: input.sessionRow.id,
			repoRemote: access.remote,
			repoToken: access.token,
			sessionBranch,
		})
		await this.deleteRemoteBranch({
			branch: sessionBranch,
			token: access.token,
		})
		return true
	}

	async readFile(input: {
		sessionId: string
		userId: OwnerId
		path: string
	}): Promise<{ path: string; content: string | null }> {
		const { sessionRow } = await this.getSessionState(
			input.sessionId,
			input.userId,
		)
		await this.touchRepoSession(sessionRow)
		const workspacePath = resolveRepoWorkspacePath(
			input.path,
			repoSessionWorkspacePrefix,
		)
		let content: string | null
		try {
			content = await this.workspace.readFile(workspacePath)
		} catch (error) {
			// Agents pass a folder from repoTree (`src`); the shell throws raw
			// EISDIR. KODY-CA.
			this.remapWorkspaceEisdirError(error, 'read', input.path)
		}
		return { path: input.path, content }
	}

	async writeFile(input: {
		sessionId: string
		userId: OwnerId
		path: string
		content: string
	}): Promise<{ ok: true; path: string }> {
		const { sessionRow } = await this.getSessionState(
			input.sessionId,
			input.userId,
		)
		const byteLength = measureRepoSourceFileBytes(input.content)
		if (byteLength > maxRepoSourceFileBytes) {
			throw new McpCallerError(
				buildRepoLargeFileMessage({ path: input.path, byteLength }),
			)
		}
		await this.assertWorkspaceEditTargetIsFile({
			path: input.path,
			kind: 'write',
		})
		try {
			await this.workspace.writeFile(
				resolveRepoWorkspacePath(input.path, repoSessionWorkspacePrefix),
				input.content,
			)
		} catch (error) {
			this.remapWorkspaceEisdirError(error, 'write', input.path)
		}
		await updateRepoSession(this.env, {
			id: input.sessionId,
			userId: sessionRow.user_id,
			lastCheckpointAt: nowIso(),
		})
		this.refreshStoredEstimate(input.sessionId, sessionRow.user_id)
		return { ok: true, path: input.path }
	}

	async search(input: {
		sessionId: string
		userId: OwnerId
		pattern: string
		mode?: RepoSearchMode
		glob?: string | null
		path?: string | null
		caseSensitive?: boolean
		before?: number
		after?: number
		limit?: number
		outputMode?: RepoSearchOutputMode
	}): Promise<RepoSessionSearchResult> {
		const { sessionRow } = await this.getSessionState(
			input.sessionId,
			input.userId,
		)
		await this.touchRepoSession(sessionRow)
		const root = resolveRepoWorkspacePath(
			input.path?.trim() ||
				sessionRow.source_root ||
				repoSessionWorkspacePrefix,
			repoSessionWorkspacePrefix,
		)
		return searchRepoWorkspace({
			workspace: this.workspace,
			root,
			pattern: input.pattern,
			mode: input.mode,
			glob: input.glob,
			caseSensitive: input.caseSensitive,
			before: input.before,
			after: input.after,
			limit: input.limit,
			outputMode: input.outputMode,
			toExternalPath: (path) =>
				toExternalRepoPath(path, repoSessionWorkspacePrefix),
		})
	}

	private async applyUnifiedDiff(input: { patch: string; dryRun?: boolean }) {
		let parsedSections
		try {
			parsedSections = splitUnifiedDiffSections(input.patch).flatMap(
				(section) =>
					parsePatch(section.text).map((patch) => ({
						patch,
						header: section.header,
					})),
			)
		} catch (error) {
			// `diff` parsePatch throws plain Errors (malformed hunks, line-count
			// mismatches). Remap so DO RPC still classifies them as caller
			// failures while preserving the actionable parse detail and a
			// hunk-header hint agents can act on. KODY-A3 / KODY-A4.
			throw new Error(
				buildRepoApplyPatchParseCallerMessage(getErrorMessage(error)),
				{ cause: error },
			)
		}
		if (parsedSections.length === 0) {
			throw new Error('git apply patch did not contain any file changes.')
		}
		const edits: Array<{
			path: string
			changed: boolean
			content: string
			diff: string
		}> = []
		// Two phases so a patch set is all-or-nothing: plan (and validate) every
		// patch before any workspace mutation, so an unclean or oversized later
		// patch cannot leave earlier patches partially applied. The staged
		// overlay lets sequential patches in one set observe prior results in
		// both dry-run and real apply.
		const stagedContents = new Map<string, string | null>()
		const plannedOps: Array<{
			workspacePath: string
			sourceWorkspacePath: string
			isDelete: boolean
			isRename: boolean
			nextContent: string
		}> = []
		for (const { patch, header } of parsedSections) {
			const resolvedNames = resolveUnifiedDiffFileNames(patch, header)
			// Keep formatPatch / isDelete aligned with the names we actually used.
			patch.oldFileName = resolvedNames.oldFileName
			patch.newFileName = resolvedNames.newFileName
			const oldPath = stripUnifiedDiffPath(resolvedNames.oldFileName)
			const newPath = stripUnifiedDiffPath(resolvedNames.newFileName)
			const targetPath = newPath ?? oldPath
			const sourcePath = oldPath ?? newPath
			if (!targetPath || !sourcePath) {
				throw new Error('git apply patch is missing a target file path.')
			}
			const workspacePath = resolveRepoWorkspacePath(
				targetPath,
				repoSessionWorkspacePrefix,
			)
			const sourceWorkspacePath = resolveRepoWorkspacePath(
				sourcePath,
				repoSessionWorkspacePrefix,
			)
			await this.assertWorkspaceEditTargetIsFile({
				path: targetPath,
				kind: 'applyPatch',
			})
			if (sourcePath !== targetPath) {
				await this.assertWorkspaceEditTargetIsFile({
					path: sourcePath,
					kind: 'applyPatch',
				})
			}
			const stagedContent = stagedContents.get(sourceWorkspacePath)
			let currentContent: string
			try {
				currentContent =
					stagedContent !== undefined
						? (stagedContent ?? '')
						: ((await this.workspace.readFile(sourceWorkspacePath)) ?? '')
			} catch (error) {
				this.remapWorkspaceEisdirError(error, 'applyPatch', sourcePath)
			}
			const nextContent = applyPatch(currentContent, patch)
			if (nextContent === false) {
				throw new Error(
					`git apply patch did not apply cleanly to ${targetPath}.`,
				)
			}
			const patchedByteLength = measureRepoSourceFileBytes(nextContent)
			if (patchedByteLength > maxRepoSourceFileBytes) {
				throw new McpCallerError(
					buildRepoLargeFileMessage({
						path: targetPath,
						byteLength: patchedByteLength,
					}),
				)
			}
			const isDelete = resolvedNames.newFileName === '/dev/null'
			const isRename = Boolean(oldPath && newPath && oldPath !== newPath)
			if (isDelete) {
				stagedContents.set(workspacePath, null)
			} else {
				stagedContents.set(workspacePath, nextContent)
				if (isRename) {
					stagedContents.set(sourceWorkspacePath, null)
				}
			}
			plannedOps.push({
				workspacePath,
				sourceWorkspacePath,
				isDelete,
				isRename,
				nextContent,
			})
			edits.push({
				path: targetPath,
				changed: nextContent !== currentContent,
				content: nextContent,
				diff: formatPatch(patch),
			})
		}
		if (!input.dryRun) {
			for (const op of plannedOps) {
				if (op.isDelete) {
					await this.workspace.rm(op.workspacePath, { force: true })
				} else {
					try {
						await this.workspace.writeFile(op.workspacePath, op.nextContent)
					} catch (error) {
						this.remapWorkspaceEisdirError(
							error,
							'applyPatch',
							toExternalRepoPath(op.workspacePath, repoSessionWorkspacePrefix),
						)
					}
					if (op.isRename) {
						await this.workspace.rm(op.sourceWorkspacePath, { force: true })
					}
				}
			}
		}
		return {
			dryRun: input.dryRun ?? false,
			totalChanged: edits.filter((edit) => edit.changed).length,
			edits,
		}
	}

	async applyPatch(input: {
		sessionId: string
		userId: OwnerId
		patch: string
		dryRun?: boolean
	}): Promise<RepoSessionApplyEditsResult> {
		const { sessionRow } = await this.getSessionState(
			input.sessionId,
			input.userId,
		)
		const result = await this.applyUnifiedDiff({
			patch: input.patch,
			dryRun: input.dryRun,
		})
		if (!input.dryRun) {
			await updateRepoSession(this.env, {
				id: input.sessionId,
				userId: sessionRow.user_id,
				lastCheckpointAt: nowIso(),
			})
			this.refreshStoredEstimate(input.sessionId, sessionRow.user_id)
		}
		return result
	}

	async sessionStatus(input: { sessionId: string; userId: OwnerId }) {
		await this.getSessionState(input.sessionId, input.userId)
		return (await this.ensureGit()).status({ dir: repoSessionWorkspacePrefix })
	}

	async sessionDiff(input: { sessionId: string; userId: OwnerId }) {
		await this.getSessionState(input.sessionId, input.userId)
		return (await this.ensureGit()).diff({ dir: repoSessionWorkspacePrefix })
	}

	async sessionLog(input: {
		sessionId: string
		userId: OwnerId
		depth?: number
	}) {
		await this.getSessionState(input.sessionId, input.userId)
		return this.readSessionLog(input.depth)
	}

	async sessionCommit(input: {
		sessionId: string
		userId: OwnerId
		message: string
	}) {
		const { sessionRow } = await this.getSessionState(
			input.sessionId,
			input.userId,
		)
		if (!input.message.trim()) {
			throw new Error('Commit message cannot be empty.')
		}
		await (
			await this.ensureGit()
		).add({
			dir: repoSessionWorkspacePrefix,
			filepath: '.',
		})
		const commit = await (
			await this.ensureGit()
		).commit({
			dir: repoSessionWorkspacePrefix,
			message: input.message,
			author: sessionCommitAuthor,
		})
		await updateRepoSession(this.env, {
			id: input.sessionId,
			userId: sessionRow.user_id,
			lastCheckpointAt: nowIso(),
			lastCheckpointCommit: commit.oid,
		})
		this.refreshStoredEstimate(input.sessionId, sessionRow.user_id)
		return {
			oid: commit.oid,
			message: input.message,
		}
	}

	async restorePublishedSkill(input: {
		sessionId: string
		userId: OwnerId
		commit: string
		name: string
	}) {
		const { sessionRow } = await this.getSessionState(
			input.sessionId,
			input.userId,
		)
		const { readPublishedSourceSnapshot } =
			await import('#worker/package-runtime/published-runtime-artifacts.ts')
		const { planSkillRestore } =
			await import('#worker/package-registry/skill-history.ts')
		const { snapshotStringToBytes } =
			await import('#universal/package-file-media.ts')
		const snapshot = await readPublishedSourceSnapshot({
			env: this.env,
			sourceId: sessionRow.source_id,
			publishedCommit: input.commit,
		})
		if (!snapshot) throw new Error('This published snapshot is unavailable.')
		const plan = planSkillRestore({
			name: input.name,
			current: await this.collectWorkspaceFiles(),
			previous: snapshot.files,
		})
		for (const [path, content] of plan.writes) {
			await this.workspace.writeFileBytes(
				resolveRepoWorkspacePath(path, repoSessionWorkspacePrefix),
				snapshotStringToBytes(content, path),
			)
		}
		for (const path of plan.deletes)
			await this.workspace.rm(
				resolveRepoWorkspacePath(path, repoSessionWorkspacePrefix),
				{ force: true },
			)
		await updateRepoSession(this.env, {
			id: input.sessionId,
			userId: sessionRow.user_id,
			lastCheckpointAt: nowIso(),
		})
		this.refreshStoredEstimate(input.sessionId, sessionRow.user_id)
		return { changed: plan.writes.length > 0 || plan.deletes.length > 0 }
	}

	async restoreFiles(input: {
		sessionId: string
		userId: OwnerId
		paths: Array<string>
		commit?: string
	}) {
		const { sessionRow } = await this.getSessionState(
			input.sessionId,
			input.userId,
		)
		if (input.paths.length === 0) {
			throw new Error('Provide at least one path to restore.')
		}
		const commit = input.commit ?? sessionRow.base_commit
		if (!commit) {
			throw new McpCallerError(
				`Path "${input.paths[0]?.trim() ?? ''}" was not found at the session base: this session opened on an empty repo. Pass commit with an oid from repoLog, or delete the file with repoEditFiles.`,
			)
		}
		const { git } = await loadIsomorphicGit()
		const plannedRestores: Array<{
			path: string
			workspacePath: string
			// Raw blob bytes: decoding to a string would corrupt binary files
			// (invalid UTF-8 becomes U+FFFD), so restores write bytes verbatim.
			bytes: Uint8Array
		}> = []
		for (const path of input.paths) {
			const trimmedPath = path.trim()
			if (!trimmedPath) {
				throw new Error('Restore paths cannot be empty.')
			}
			try {
				const result = await git.readBlob({
					fs: this.rawGitFileSystem,
					dir: repoSessionWorkspacePrefix,
					oid: commit,
					filepath: trimmedPath,
				})
				plannedRestores.push({
					path: trimmedPath,
					workspacePath: resolveRepoWorkspacePath(
						trimmedPath,
						repoSessionWorkspacePrefix,
					),
					bytes: result.blob,
				})
			} catch (error) {
				throw new McpCallerError(
					`Path "${trimmedPath}" was not found at commit ${commit}.`,
					{ cause: error },
				)
			}
		}
		for (const restore of plannedRestores) {
			await this.workspace.writeFileBytes(restore.workspacePath, restore.bytes)
		}
		await updateRepoSession(this.env, {
			id: input.sessionId,
			userId: sessionRow.user_id,
			lastCheckpointAt: nowIso(),
		})
		this.refreshStoredEstimate(input.sessionId, sessionRow.user_id)
		return {
			commit,
			restored: plannedRestores.map((restore) => restore.path),
		}
	}

	async tree(input: {
		sessionId: string
		userId: OwnerId
		path?: string | null
		maxDepth?: number
	}): Promise<RepoSessionTreeResult> {
		const { sessionRow } = await this.getSessionState(
			input.sessionId,
			input.userId,
		)
		await this.touchRepoSession(sessionRow)
		const root = resolveRepoWorkspacePath(
			input.path?.trim() ||
				sessionRow.source_root ||
				repoSessionWorkspacePrefix,
			repoSessionWorkspacePrefix,
		)
		const tree = await this.state.walkTree(root, {
			maxDepth: input.maxDepth,
		})
		return toRepoSessionTreeResult({
			node: tree,
			workspacePrefix: repoSessionWorkspacePrefix,
		})
	}

	async applyEdits(input: {
		sessionId: string
		userId: OwnerId
		edits: Array<RepoSessionEdit>
		dryRun?: boolean
		rollbackOnError?: boolean
	}): Promise<RepoSessionApplyEditsResult> {
		const { sessionRow } = await this.getSessionState(
			input.sessionId,
			input.userId,
		)
		const result = await this.applyWorkspaceEdits(input)
		if (!input.dryRun) {
			await updateRepoSession(this.env, {
				id: input.sessionId,
				userId: sessionRow.user_id,
				lastCheckpointAt: nowIso(),
			})
			this.refreshStoredEstimate(input.sessionId, sessionRow.user_id)
		}
		return result
	}

	async runChecks(input: {
		sessionId: string
		userId: OwnerId
		expectedPackageScope?: string
		/**
		 * Forwarded to `runRepoChecks`. Codemod / community lanes may pass
		 * `false`; authoring publish defaults to requiring docs.
		 */
		requirePackageDocs?: boolean
		/**
		 * Forwarded to `runRepoChecks`. Codemod / community lanes may pass
		 * `false`; authoring publish defaults to enforcing the stamp.
		 */
	}): Promise<RepoSessionCheckRun> {
		const { sessionRow, source } = await this.getSessionState(
			input.sessionId,
			input.userId,
		)
		// One workspace walk yields both the checked tree and its hash; the
		// checks themselves run off this Durable Object.
		const snapshot = await this.collectWorkspacePublishWorkTree(source)
		const result = await this.runSessionTreeChecks({
			tree: snapshot.tree,
			userId: input.userId,
			checks: {
				mode: 'session',
				manifestPath: source.manifest_path,
				sourceRoot: source.source_root || '/',
				baseUrl: getAppBaseUrl({ env: this.env }),
				sourceId: source.id,
				// Honor an explicit scope even on a still-plain repo: promote
				// runs package checks before flipping entity_kind.
				...(input.expectedPackageScope !== undefined
					? { expectedPackageScope: input.expectedPackageScope }
					: {}),
				...(input.requirePackageDocs === false
					? { requirePackageDocs: false }
					: {}),
			},
		})
		const publicResult = {
			ok: result.ok,
			results: result.results,
			manifest: result.manifest,
		}
		const runId = crypto.randomUUID()
		const treeHash = snapshot.treeHash
		const checkedAt = nowIso()
		await updateRepoSession(this.env, {
			id: input.sessionId,
			userId: sessionRow.user_id,
			lastCheckRunId: runId,
			lastCheckTreeHash: treeHash,
			lastCheckpointAt: checkedAt,
		})
		await this.writeCheckStatus({
			runId,
			treeHash,
			checkedAt,
			ok: publicResult.ok,
			results: publicResult.results.map((entry) => ({
				kind: entry.kind,
				ok: entry.ok,
				message: entry.message,
			})),
		})
		this.refreshStoredEstimate(input.sessionId, sessionRow.user_id)
		return {
			...publicResult,
			runId,
			treeHash,
			checkedAt,
		}
	}

	async getCheckStatus(input: { sessionId: string; userId: OwnerId }) {
		const { sessionRow } = await this.getSessionState(
			input.sessionId,
			input.userId,
		)
		await this.touchRepoSession(sessionRow)
		return this.readCheckStatus()
	}

	/**
	 * Stamp an ok check-status for the current workspace tree without running
	 * validators. Trusted opt-out for community inert-fork persist
	 * (`runPublishChecks: false`): publishSession can then proceed without
	 * `force`, so the destructive-overwrite gate stays intact. Do not use this
	 * to weaken `publishFromExternalRef` / packageSave (those keep real checks).
	 */
	async acceptCurrentTreeForPublish(input: {
		sessionId: string
		userId: OwnerId
	}): Promise<RepoSessionCheckStatus> {
		const { sessionRow } = await this.getSessionState(
			input.sessionId,
			input.userId,
		)
		const runId = crypto.randomUUID()
		const treeHash = await this.computeTreeHash()
		const checkedAt = nowIso()
		const status: RepoSessionCheckStatus = {
			runId,
			treeHash,
			checkedAt,
			ok: true,
			results: [
				{
					kind: 'manifest',
					ok: true,
					message:
						'Publish checks accepted without running validators (trusted opt-out).',
				},
			],
		}
		await updateRepoSession(this.env, {
			id: input.sessionId,
			userId: sessionRow.user_id,
			lastCheckRunId: runId,
			lastCheckTreeHash: treeHash,
			lastCheckpointAt: checkedAt,
		})
		await this.writeCheckStatus(status)
		this.refreshStoredEstimate(input.sessionId, sessionRow.user_id)
		return status
	}

	/**
	 * Pure-compute entrypoint for one heavy repo-check phase, invoked on a
	 * throwaway Durable Object id so the phase's peak memory lives in its own
	 * isolate (see isolated-check-phases.ts and kody-hq/kody#987). It has
	 * no session and never touches this instance's storage; the staged source
	 * files come from a short-TTL KV entry written by the orchestrating
	 * checks run.
	 */
	async runIsolatedCheckPhase(
		input: IsolatedCheckPhaseRequest,
	): Promise<IsolatedCheckPhaseOutcome> {
		if (
			!isolatedCheckStagingKeyBelongsToUser({
				stagingKey: input.stagingKey,
				userId: input.userId,
			})
		) {
			return {
				ok: false,
				failureOrigin: 'platform',
				message:
					'Isolated check phase staging key does not belong to the requesting user.',
			}
		}
		const staged = await getStagedJson<{
			sourceFiles?: Record<string, string>
		}>({
			kv: this.env.BUNDLE_ARTIFACTS_KV,
			key: input.stagingKey,
		})
		const sourceFiles = staged?.sourceFiles
		if (!sourceFiles) {
			return {
				ok: false,
				failureOrigin: 'platform',
				message:
					'Isolated check phase staging data expired or is missing; run the checks again.',
			}
		}
		if (input.phase === 'bundle-chunk') {
			return await validatePackageBundles({
				env: this.env,
				baseUrl: input.baseUrl,
				userId: input.userId,
				sourceFiles,
				entryPoints: input.bundleTargets,
			})
		}
		return await runPackageTypecheckLanguageService({
			sourceFiles,
			targets: input.typecheckTargets,
		})
	}

	/**
	 * Durably records the authoring-check step about to run, so a memory or
	 * CPU reset of this isolate can still be reported against that step.
	 */
	private checkStepRecorder() {
		return async (step: RepoCheckStep) => {
			await this.ctx.storage.put(lastCheckStepStorageKey, step)
			await this.ctx.storage.sync()
		}
	}

	private async clearCheckStep() {
		await this.ctx.storage.delete(lastCheckStepStorageKey)
	}

	/**
	 * Publish work runner for this instance: each heavy step on a fresh
	 * throwaway isolate (see `publish-work.ts`), or inline when the env lacks
	 * the isolate bindings.
	 */
	private publishWorkRunner(offloadedBuild = false): PublishWorkRunner {
		const onStep = this.checkStepRecorder()
		return (
			createIsolatedPublishWorkRunner(this.env, offloadedBuild, onStep) ??
			createInlinePublishWorkRunner({
				env: this.env,
				cloneExternalRefFiles: (request) => this.cloneExternalRefFiles(request),
				onStep,
			})
		)
	}

	/** Checks over a collected session tree, run through the publish runner. */
	private async runSessionTreeChecks(input: {
		tree: PublishWorkTree
		userId: OwnerId
		checks: PublishWorkChecksInput
	}) {
		const runner = this.publishWorkRunner()
		const stagingKey = await runner.stage({
			userId: input.userId,
			tree: input.tree,
		})
		try {
			return await bindPublishHeavyWork({
				runner,
				stagingKey,
				userId: input.userId,
			}).runChecks(input.checks)
		} finally {
			await runner.discard(stagingKey)
			await this.clearCheckStep()
		}
	}

	/** One binary-safe tree shared by publish, offloaded builds and promotion checks. */
	private async cloneExternalRefFiles(request: ExternalRefCloneRequest) {
		if (request.source.user_id !== request.userId) {
			throw new McpCallerError('Repo source was not found for this user.')
		}
		const phaseTimings: PublishPhaseTimings = {}
		const { collected, headCommit, isFastForward } =
			await this.cloneExternalRefForPublish(request, phaseTimings)
		if (
			!request.checkOnly &&
			request.source.entity_kind === 'package' &&
			request.source.manifest_path === 'package.json' &&
			request.source.source_root === '/' &&
			collected.files['package.json']
		) {
			const { verifyUploadedAssets } =
				await import('#worker/publish-offload/persist-uploaded.ts')
			await verifyUploadedAssets({
				env: this.env,
				source: request.source,
				publishedCommit: request.commit,
				buildId: request.uploadedBuildId,
				files: collected.files,
			})
		}
		const tree: PublishWorkTree = {
			files: collected.files,
			kodyIgnoredDeclarationFiles: publishWorkIgnoredDeclarationFiles(
				collected.ignoredPaths,
			),
		}
		return {
			tree,
			headCommit,
			isFastForward,
			phaseTimings,
		}
	}

	/**
	 * Throwaway-isolate half of `publishWorkRunner().cloneExternalRef`: clone,
	 * collect, settle ancestry, and stage the tree for the publish steps.
	 */
	async runIsolatedExternalRefClone(
		request: ExternalRefCloneRequest,
	): Promise<ExternalRefCloneResult> {
		const recordCheckStep = this.checkStepRecorder()
		await recordCheckStep('clone')
		// A memory or CPU reset kills this isolate before `finally`, leaving the
		// step for `takeLastCheckStep`.
		try {
			const cloned = await this.cloneExternalRefFiles(request)
			const stagingKey = await stagePublishWorkFiles({
				kv: this.env.BUNDLE_ARTIFACTS_KV,
				userId: request.userId,
				tree: cloned.tree,
			})
			return {
				stagingKey,
				headCommit: cloned.headCommit,
				isFastForward: cloned.isFastForward,
				phaseTimings: cloned.phaseTimings,
			}
		} finally {
			await this.clearCheckStep()
		}
	}

	/**
	 * Throwaway-isolate half of `publishWorkRunner().run`: one heavy publish
	 * step over a staged tree (checks, credential scans, stamps, finalize).
	 */
	/**
	 * First phase of a durable `packageCheck` run, in a throwaway isolate:
	 * turn the staged upload into the tree the later phases read.
	 */
	async runIsolatedPackageCheckPrepare(
		request: PackageCheckPrepareRequest,
	): Promise<PackageCheckPrepareResult> {
		return await prepareStagedPackageCheckUpload({ env: this.env, request })
	}

	async runIsolatedPublishWork(request: PublishWorkRequest): Promise<unknown> {
		return await runStagedPublishWorkStep({
			env: this.env,
			request,
			onStep: this.checkStepRecorder(),
		}).finally(() => this.clearCheckStep())
	}

	/** Reads and clears the step recorded by `checkStepRecorder`. */
	async takeLastCheckStep(): Promise<RepoCheckStep | null> {
		const step = await this.ctx.storage.get(lastCheckStepStorageKey)
		await this.ctx.storage.delete(lastCheckStepStorageKey)
		return isRepoCheckStep(step) ? step : null
	}

	async listPublishedPackageArtifactTargets(input: {
		sessionId?: string
		sourceId?: string
		userId: OwnerId
	}): Promise<Array<PublishedPackageArtifactBuildTarget>> {
		const source = await this.resolvePublishSource(input)
		return await this.listPackageArtifactTargetsForSource(source)
	}

	/**
	 * Collect the requested published commit's immutable snapshot once on the
	 * long-lived publish session and stage it in KV for throwaway rebuild
	 * isolates (see isolated-artifact-rebuild.ts). Callers list and filter
	 * targets before staging so already-built resumes skip this work.
	 * Rejects when the source's current published commit differs so a
	 * concurrent publish cannot stage newer files under an older label.
	 */
	async stagePublishedPackageArtifactRebuild(input: {
		sessionId?: string
		sourceId?: string
		userId: OwnerId
		publishedCommit: string
	}): Promise<{
		stagingKey: string
	}> {
		const source = await this.resolvePublishSource(input)
		if (source.entity_kind !== 'package') {
			throw new Error(
				'Published bundle artifacts can only be rebuilt for packages.',
			)
		}
		this.assertPublishedCommitUnchanged({
			source,
			publishedCommit: input.publishedCommit,
		})
		const stagingKv = (this.env as Env & { BUNDLE_ARTIFACTS_KV?: KVNamespace })
			.BUNDLE_ARTIFACTS_KV
		if (!stagingKv) {
			throw new Error(
				'BUNDLE_ARTIFACTS_KV binding is required to stage published package artifact rebuilds.',
			)
		}
		const stagingKey = isolatedArtifactRebuildStagingKeyForUser(input.userId)
		const sourceAtPublishedCommit = {
			...source,
			published_commit: input.publishedCommit,
		}
		if (
			await hasPublishedSourceSnapshot({
				env: this.env,
				source: sourceAtPublishedCommit,
			})
		) {
			await putStagedJson({
				kv: stagingKv,
				key: stagingKey,
				value: {
					source: 'published-snapshot' as const,
					publishedCommit: input.publishedCommit,
				},
				expirationTtl: isolatedArtifactRebuildStagingTtlSeconds,
			})
			return { stagingKey }
		}
		const sourceFiles =
			await this.collectSourceFilesForPublishedArtifactRebuild(
				source,
				input.publishedCommit,
			)
		await putStagedJson({
			kv: stagingKv,
			key: stagingKey,
			value: { sourceFiles, publishedCommit: input.publishedCommit },
			expirationTtl: isolatedArtifactRebuildStagingTtlSeconds,
		})
		return { stagingKey }
	}

	/**
	 * Splits `targets` into the ones whose artifact is already stored for
	 * `publishedCommit` (returned as skipped results) and the rest.
	 */
	private async skipTargetsBuiltForCommit(input: {
		sourceId: string
		userId: OwnerId
		publishedCommit: string
		targets: ReadonlyArray<PublishedPackageArtifactBuildTarget>
		force?: boolean
	}) {
		const results: Array<IsolatedArtifactRebuildTargetResult> = []
		const remaining: Array<PublishedPackageArtifactBuildTarget> = []
		const snapshotCache = new Map()
		const loadedByIdentity =
			!input.force && hasPublishedRuntimeArtifacts(this.env)
				? await loadPublishedBundleArtifactsForPackageTargets({
						env: this.env,
						userId: input.userId,
						sourceId: input.sourceId,
						targets: input.targets,
					})
				: null
		for (const target of input.targets) {
			const alreadyBuilt =
				!input.force &&
				loadedByIdentity != null &&
				(await isPublishedPackageArtifactBuiltForCommit({
					env: this.env,
					userId: input.userId,
					sourceId: input.sourceId,
					publishedCommit: input.publishedCommit,
					target,
					snapshotCache,
					preloaded: publishedBundleArtifactForPackageTarget({
						sourceId: input.sourceId,
						target,
						loadedByIdentity,
					}),
				}))
			if (alreadyBuilt) {
				results.push({
					ok: true,
					message: 'Published package artifact already built for this commit.',
					skipped: true,
					kvKey: null,
					target,
				})
				continue
			}
			remaining.push(target)
		}
		return { results, remaining }
	}

	/**
	 * Pure-compute entrypoint for a chunk of published-package artifact
	 * rebuilds, invoked on a throwaway Durable Object id so the rebuild's
	 * peak memory lives in its own isolate (see isolated-artifact-rebuild.ts).
	 * It has no session and never touches this instance's storage; the staged
	 * source files come from a short-TTL KV entry written by
	 * `stagePublishedPackageArtifactRebuild`.
	 */
	async runIsolatedArtifactRebuild(
		input: IsolatedArtifactRebuildRequest,
	): Promise<IsolatedArtifactRebuildOutcome> {
		const failTargets = (
			targets: ReadonlyArray<PublishedPackageArtifactBuildTarget>,
			message: string,
		): Array<IsolatedArtifactRebuildTargetResult> =>
			targets.map((target) => ({
				ok: false,
				message,
				target,
			}))

		if (
			!isolatedArtifactRebuildStagingKeyBelongsToUser({
				stagingKey: input.stagingKey,
				userId: input.userId,
			})
		) {
			const message =
				'Isolated artifact rebuild staging key does not belong to the requesting user.'
			return {
				ok: false,
				message,
				results: failTargets(input.targets, message),
			}
		}
		const { results, remaining } = await this.skipTargetsBuiltForCommit(input)
		if (remaining.length === 0) {
			return {
				ok: true,
				message: 'Published package artifacts already built for this commit.',
				results,
			}
		}
		const staged = await getStagedJson<{
			source?: 'published-snapshot'
			sourceFiles?: Record<string, string>
			publishedCommit?: string
		}>({
			kv: this.env.BUNDLE_ARTIFACTS_KV,
			key: input.stagingKey,
		})
		const usesPublishedSnapshot = staged?.source === 'published-snapshot'
		if (!staged || (!usesPublishedSnapshot && !staged.sourceFiles)) {
			const message =
				'Isolated artifact rebuild staging data expired or is missing; re-run the publish capability to repair artifacts.'
			results.push(...failTargets(remaining, message))
			return { ok: false, message, results }
		}
		if (
			typeof staged.publishedCommit === 'string' &&
			staged.publishedCommit !== input.publishedCommit
		) {
			const message = `Isolated artifact rebuild staging was for commit "${staged.publishedCommit}" but rebuild requested "${input.publishedCommit}".`
			results.push(...failTargets(remaining, message))
			return { ok: false, message, results }
		}
		try {
			const source = await this.resolvePublishSource({
				sourceId: input.sourceId,
				userId: input.userId,
			})
			if (source.entity_kind !== 'package') {
				const message =
					'Published bundle artifacts can only be rebuilt for packages.'
				results.push(...failTargets(remaining, message))
				return { ok: false, message, results }
			}
			// Reject before writing so a publish that landed after staging
			// cannot leave newer files labeled as the caller's older commit.
			this.assertPublishedCommitUnchanged({
				source,
				publishedCommit: input.publishedCommit,
			})
			let sourceFiles = staged.sourceFiles
			if (!sourceFiles) {
				const snapshot = await loadPublishedSourceSnapshot({
					env: this.env,
					userId: source.user_id,
					source: {
						...source,
						published_commit: input.publishedCommit,
					},
				})
				if (
					!snapshot ||
					typeof snapshot.files[source.manifest_path] !== 'string'
				) {
					const message =
						'Published source snapshot is missing for this commit; re-run the publish capability to repair artifacts.'
					results.push(...failTargets(remaining, message))
					return { ok: false, message, results }
				}
				sourceFiles = snapshot.files
			}
			const savedPackage = await getSavedPackageById(this.env.APP_DB, {
				userId: input.userId,
				packageId: source.entity_id,
			})
			if (!savedPackage) {
				const message = `Saved package "${source.entity_id}" was not found.`
				results.push(...failTargets(remaining, message))
				return { ok: false, message, results }
			}
			const prepareCache: PreparedKodyGraphCache = new Map()
			const persisted =
				await this.persistPublishedPackageArtifactTargetsFromFiles({
					source,
					savedPackage,
					userId: input.userId,
					publishedCommit: input.publishedCommit,
					targets: remaining,
					baseUrl: input.baseUrl,
					sourceFiles,
					prepareCache,
				})
			for (const outcome of persisted) {
				if (outcome.ok) {
					results.push({
						ok: true,
						message: 'Published package artifact rebuilt.',
						kvKey: outcome.kvKey,
						target: outcome.target,
					})
					continue
				}
				results.push({
					ok: false,
					message: artifactBuildFailureMessage(
						getErrorMessage(outcome.error),
						'rebuild',
					),
					...(isUserCodeError(outcome.error) ? { callerFailure: true } : {}),
					target: outcome.target,
				})
			}
		} catch (error) {
			const message = getErrorMessage(error)
			const recorded = new Set(results.map((result) => result.target))
			for (const target of remaining) {
				if (recorded.has(target)) continue
				results.push({
					ok: false,
					message,
					target,
				})
			}
			return { ok: false, message, results }
		}

		const failed = results.filter((result) => !result.ok)
		if (failed.length === 0) {
			return {
				ok: true,
				message: 'Published package artifacts rebuilt.',
				results,
			}
		}
		return {
			ok: false,
			message: failed.map((result) => result.message).join('; '),
			results,
		}
	}

	/**
	 * Publish offload commit, first step: check a sealed upload against this
	 * published commit, then stage the commit's files for the throwaway
	 * isolates that store its targets in bounded batches
	 * (`runIsolatedUploadedBuildPersist`). See
	 * `#worker/publish-offload/persist-uploaded.ts`.
	 */
	async stageUploadedPublishBuild(input: {
		sessionId?: string
		sourceId: string
		userId: OwnerId
		publishedCommit: string
		buildId: string
	}): Promise<StageUploadedPublishBuildResult> {
		const source = await this.resolvePublishSource(input)
		if (source.entity_kind !== 'package') {
			throw new Error('Only packages can publish a build.')
		}
		this.assertPublishedCommitUnchanged({
			source,
			publishedCommit: input.publishedCommit,
		})
		const sourceAtCommit = {
			...source,
			published_commit: input.publishedCommit,
		}
		// The snapshot is already `.kodyignore`-filtered; the workspace
		// fallback is not, and the builder's manifest never has ignored files.
		const sourceFiles = omitKodyIgnoredFiles(
			await this.collectSourceFilesForPublishedArtifactRebuild(
				source,
				input.publishedCommit,
			),
			source.source_root,
		)
		const targets =
			await this.listPackageArtifactTargetsForSource(sourceAtCommit)
		const { verifyUploadedPublishBuild } =
			await import('#worker/publish-offload/persist-uploaded.ts')
		const verified = await verifyUploadedPublishBuild({
			env: this.env,
			buildId: input.buildId,
			userId: input.userId,
			source: sourceAtCommit,
			publishedCommit: input.publishedCommit,
			sourceFiles,
			targets,
		})
		if (!verified.ok) return verified
		const stagingKey = isolatedArtifactRebuildStagingKeyForUser(input.userId)
		await putStagedJson({
			kv: this.env.BUNDLE_ARTIFACTS_KV,
			key: stagingKey,
			value: {
				sourceFiles,
				buildId: input.buildId,
				publishedCommit: input.publishedCommit,
			},
			expirationTtl: isolatedArtifactRebuildStagingTtlSeconds,
		})
		return { ok: true, stagingKey, targets: verified.targets }
	}

	/**
	 * Pure-compute entrypoint for one batch of an uploaded build's commit,
	 * invoked on a throwaway Durable Object id like
	 * `runIsolatedArtifactRebuild`.
	 * A retry may use a different approved builder for the same Git commit.
	 * Write every target from this verified upload, even after a partial publish.
	 */
	async runIsolatedUploadedBuildPersist(
		input: IsolatedUploadedBuildPersistRequest,
	): Promise<IsolatedArtifactRebuildOutcome> {
		const failTargets = (
			targets: ReadonlyArray<PublishedPackageArtifactBuildTarget>,
			message: string,
			uploadRejection?: string,
		): Array<IsolatedArtifactRebuildTargetResult> =>
			targets.map((target) => ({
				ok: false,
				message,
				...(uploadRejection !== undefined
					? { callerFailure: true, uploadRejection }
					: {}),
				target,
			}))
		if (
			!isolatedArtifactRebuildStagingKeyBelongsToUser({
				stagingKey: input.stagingKey,
				userId: input.userId,
			})
		) {
			const message =
				'Uploaded build staging key does not belong to the requesting user.'
			return {
				ok: false,
				message,
				results: failTargets(input.targets, message),
			}
		}
		const results: Array<IsolatedArtifactRebuildTargetResult> = []
		const staged = await getStagedJson<{
			buildId?: string
			sourceFiles?: Record<string, string>
			publishedCommit?: string
		}>({
			kv: this.env.BUNDLE_ARTIFACTS_KV,
			key: input.stagingKey,
		})
		if (
			!staged?.sourceFiles ||
			staged.buildId !== input.buildId ||
			staged.publishedCommit !== input.publishedCommit
		) {
			const message =
				'Uploaded build staging data is missing or belongs to another build. Publish again.'
			results.push(...failTargets(input.targets, message))
			return { ok: false, message, results }
		}
		const source = await this.resolvePublishSource({
			sourceId: input.sourceId,
			userId: input.userId,
		})
		if (source.entity_kind !== 'package') {
			throw new Error('Only packages can publish a build.')
		}
		// A publish that landed after staging must not get this upload's
		// artifacts labeled as its commit.
		this.assertPublishedCommitUnchanged({
			source,
			publishedCommit: input.publishedCommit,
		})
		const savedPackage = await getSavedPackageById(this.env.APP_DB, {
			userId: input.userId,
			packageId: source.entity_id,
		})
		if (!savedPackage) {
			// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the id comes from a stored row, not from the caller
			throw new Error(`Saved package "${source.entity_id}" was not found.`)
		}
		const { persistUploadedPublishBuildTargets } =
			await import('#worker/publish-offload/persist-uploaded.ts')
		const persisted = await persistUploadedPublishBuildTargets({
			env: this.env,
			buildId: input.buildId,
			baseUrl: input.baseUrl,
			userId: input.userId,
			source: { ...source, published_commit: input.publishedCommit },
			savedPackage,
			publishedCommit: input.publishedCommit,
			sourceFiles: staged.sourceFiles,
			targets: input.targets,
		})
		if (!persisted.ok) {
			if ('retrySmallerBatch' in persisted) {
				return {
					ok: false,
					message: 'The linked build exceeds the persist batch budget.',
					results,
					retrySmallerBatch: true,
				}
			}
			results.push(
				...failTargets(
					input.targets,
					persisted.message,
					persisted.uploadRejection,
				),
			)
			return { ok: false, message: persisted.message, results }
		}
		for (const outcome of persisted.results) {
			results.push(
				outcome.ok
					? {
							ok: true,
							message: 'Uploaded build target stored.',
							kvKey: outcome.kvKey,
							target: outcome.target,
						}
					: {
							ok: false,
							message: `Writing uploaded artifacts failed: ${getErrorMessage(outcome.error)}`,
							target: outcome.target,
						},
			)
		}
		const failed = results.filter((result) => !result.ok)
		return failed.length === 0
			? { ok: true, message: 'Uploaded build targets stored.', results }
			: {
					ok: false,
					message: failed.map((result) => result.message).join('; '),
					results,
				}
	}

	async rebuildPublishedPackageArtifact(input: {
		sessionId?: string
		sourceId?: string
		userId: OwnerId
		publishedCommit: string
		target: PublishedPackageArtifactBuildTarget
		baseUrl?: string
	}): Promise<{
		ok: true
		target: PublishedPackageArtifactBuildTarget
		kvKey: string | null
	}> {
		const source = await this.resolvePublishSource(input)
		if (source.entity_kind !== 'package') {
			throw new Error(
				'Published bundle artifacts can only be rebuilt for packages.',
			)
		}
		this.assertPublishedCommitUnchanged({
			source,
			publishedCommit: input.publishedCommit,
		})
		const savedPackage = await getSavedPackageById(this.env.APP_DB, {
			userId: input.userId,
			packageId: source.entity_id,
		})
		if (!savedPackage) {
			// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the id comes from a stored row, not from the caller
			throw new Error(`Saved package "${source.entity_id}" was not found.`)
		}
		const sourceFiles =
			await this.collectSourceFilesForPublishedArtifactRebuild(
				source,
				input.publishedCommit,
			)
		// Re-check immediately before persist: staging/collection is not
		// atomic with a concurrent publish updating the source row.
		const freshSource = await this.resolvePublishSource(input)
		this.assertPublishedCommitUnchanged({
			source: freshSource,
			publishedCommit: input.publishedCommit,
		})
		const kvKey = await this.persistPublishedPackageArtifactTargetFromFiles({
			source: freshSource,
			savedPackage,
			userId: input.userId,
			publishedCommit: input.publishedCommit,
			target: input.target,
			baseUrl: input.baseUrl,
			sourceFiles,
		})
		return {
			ok: true,
			target: input.target,
			kvKey,
		}
	}

	private async persistPublishedPackageArtifactTargetFromFiles(input: {
		source: EntitySourceRow
		savedPackage: SavedPackageRecord
		userId: OwnerId
		publishedCommit: string
		target: PublishedPackageArtifactBuildTarget
		baseUrl?: string
		sourceFiles: Record<string, string>
		prepareCache?: PreparedKodyGraphCache
	}) {
		const sourceAtPublishedCommit = {
			...input.source,
			published_commit: input.publishedCommit,
		}
		const {
			buildKodyAppBundle,
			buildKodyAppClientBundle,
			buildKodyModuleBundle,
			buildKodyImportableModuleBundle,
		} = await import('#worker/package-runtime/module-graph.ts')
		const prepareCache = input.prepareCache ?? new Map()
		const rootManifest = readRootPackage(
			input.sourceFiles,
			undefined,
			input.source.manifest_path,
		)?.manifest
		return await persistPublishedPackageArtifactTarget({
			env: this.env,
			userId: input.userId,
			source: sourceAtPublishedCommit,
			savedPackage: input.savedPackage,
			target: input.target,
			buildAppBundle: async ({ entryPoint }) =>
				await buildKodyAppBundle({
					env: this.env,
					baseUrl: input.baseUrl ?? getAppBaseUrl({ env: this.env }),
					userId: input.userId,
					sourceFiles: input.sourceFiles,
					rootManifest,
					entryPoint,
					rootPackageId: input.savedPackage.id,
					cacheKey: null,
					prepareCache,
				}),
			buildAppClientBundle: async ({ entryPoint }) =>
				await buildKodyAppClientBundle({
					env: this.env,
					sourceFiles: input.sourceFiles,
					rootManifest,
					entryPoint,
				}),
			buildModuleBundle: async ({ entryPoint }) =>
				await buildKodyModuleBundle({
					env: this.env,
					baseUrl: input.baseUrl ?? getAppBaseUrl({ env: this.env }),
					userId: input.userId,
					sourceFiles: input.sourceFiles,
					rootManifest,
					entryPoint,
					rootPackageId: input.savedPackage.id,
					prepareCache,
				}),
			buildImportableModuleBundle: async ({ entryPoint }) =>
				await buildKodyImportableModuleBundle({
					env: this.env,
					baseUrl: input.baseUrl ?? getAppBaseUrl({ env: this.env }),
					userId: input.userId,
					sourceFiles: input.sourceFiles,
					rootManifest,
					entryPoint,
					rootPackageId: input.savedPackage.id,
					prepareCache,
				}),
		})
	}

	/**
	 * The bundle builders the published artifact rebuild uses. `packageCheck`
	 * builds through the same ones (without a package id for a package that
	 * was never published) so a dev check hits the rebuild's bundling.
	 */
	private async publishedPackageArtifactBuilders(input: {
		userId: OwnerId
		baseUrl: string
		sourceFiles: Record<string, string>
		manifestPath?: string
		rootPackageId?: string
		prepareCache: PreparedKodyGraphCache
		onCredentialSourceFallback?: (
			packageName: string,
			entryPoint: string,
		) => void
		onResolvedDependencies?: (
			dependencies: ReadonlyArray<BundleArtifactDependency>,
			credentialImports: Array<StagedCredentialImport>,
		) => void
	}): Promise<PublishedPackageArtifactBuilders> {
		const {
			buildKodyAppBundle,
			buildKodyAppClientBundle,
			buildKodyModuleBundle,
			buildKodyImportableModuleBundle,
		} = await import('#worker/package-runtime/module-graph.ts')
		const rootManifest = input.manifestPath
			? readRootPackage(input.sourceFiles, undefined, input.manifestPath)
					?.manifest
			: undefined
		const shared = {
			env: this.env,
			baseUrl: input.baseUrl,
			userId: input.userId,
			sourceFiles: input.sourceFiles,
			rootManifest,
			...(input.rootPackageId ? { rootPackageId: input.rootPackageId } : {}),
			prepareCache: input.prepareCache,
			onResolvedDependencies: input.onResolvedDependencies,
			onCredentialSourceFallback: input.onCredentialSourceFallback,
			recordCredentialImports: true as const,
			sharedModules: new Map() as SharedNpmModuleCache,
		}
		return memoizePublishedPackageArtifactBuilders({
			buildAppBundle: async ({ entryPoint }) =>
				await buildKodyAppBundle({ ...shared, entryPoint, cacheKey: null }),
			buildAppClientBundle: async ({ entryPoint }) =>
				await buildKodyAppClientBundle({
					env: this.env,
					sourceFiles: input.sourceFiles,
					rootManifest,
					entryPoint,
				}),
			buildModuleBundle: async ({ entryPoint }) =>
				await buildKodyModuleBundle({ ...shared, entryPoint }),
			buildImportableModuleBundle: async ({ entryPoint }) =>
				await buildKodyImportableModuleBundle({ ...shared, entryPoint }),
		})
	}

	/**
	 * The platform Worker deploys before origin. Keep the build-only RPC for
	 * the previous origin version during the fleet rollout.
	 */
	async buildIsolatedLocalExecutePackageGraph(
		input: IsolatedLocalExecutePackageGraphRequest,
	): Promise<IsolatedLocalExecutePackageGraphOutcome> {
		return await runIsolatedLocalExecutePackageGraphBuild(this.env, input)
	}

	async serveIsolatedLocalExecutePackageGraph(
		input: IsolatedLocalExecutePackageGraphServeRequest,
	): Promise<IsolatedLocalExecutePackageGraphServeOutcome> {
		return await runIsolatedLocalExecutePackageGraphServe(this.env, input)
	}

	/**
	 * An invocation's missing module artifact, rebuilt in this throwaway
	 * isolate so a large package cannot reset the isolate that jobs, webhooks,
	 * and requests share (`#worker/package-invocations/module-artifacts.ts`).
	 */
	async rebuildIsolatedModuleArtifact(
		input: IsolatedModuleArtifactRebuildRequest,
	): Promise<IsolatedModuleArtifactRebuildOutcome> {
		return await runIsolatedModuleArtifactRebuild(this.env, input)
	}

	async scanIsolatedCredentialStampFleetPackage(
		input: IsolatedCredentialStampFleetPackageRequest,
	): Promise<IsolatedCredentialStampFleetPackageResult> {
		const { runIsolatedCredentialStampFleetPackage } =
			await import('#worker/credentials/credential-stamp-fleet.ts')
		return await runIsolatedCredentialStampFleetPackage(this.env, input)
	}

	/**
	 * Hosted execute's module bundle in this throwaway isolate, so a large
	 * import can exceed the isolate limits without resetting the caller's
	 * isolate (`#worker/package-runtime/isolated-execute-bundle.ts`).
	 */
	async buildIsolatedExecuteBundle(
		input: IsolatedExecuteBundleRequest,
	): Promise<IsolatedExecuteBundleOutcome> {
		return await runIsolatedExecuteBundleBuild(this.env, input)
	}

	/**
	 * The same build on a pool instance, which may answer `busy` instead of
	 * building. A separate method, so an instance on code from before the pool
	 * rejects the call and the caller builds on the instance named for the
	 * source.
	 */
	async buildPooledExecuteBundle(
		input: IsolatedExecuteBundleRequest,
	): Promise<PooledExecuteBundleReply> {
		return await runPooledExecuteBundleBuild(this.env, input)
	}

	/**
	 * `packageCheck`'s stand-in for {@link runIsolatedArtifactRebuild}: builds
	 * one chunk of artifact targets from the staged files in this throwaway
	 * isolate with the rebuild's builders, and saves nothing.
	 */
	async runIsolatedArtifactBuildCheck(
		input: IsolatedArtifactBuildCheckRequest,
	): Promise<IsolatedArtifactRebuildOutcome> {
		const failAll = (message: string): IsolatedArtifactRebuildOutcome => ({
			ok: false,
			message,
			results: input.targets.map((target) => ({ ok: false, message, target })),
		})
		if (
			!isolatedArtifactRebuildStagingKeyBelongsToUser({
				stagingKey: input.stagingKey,
				userId: input.userId,
			})
		) {
			return failAll(
				'Isolated artifact build check staging key does not belong to the requesting user.',
			)
		}
		const { stagedPackages, ...request } = input
		if (stagedPackages?.length) {
			let packages: Array<StagedTransferPackage>
			try {
				packages = await loadStagedTransferPackages({
					env: this.env,
					toOwnerId: input.userId,
					refs: stagedPackages,
				})
			} catch (error) {
				if (error instanceof StagedTransferPackageUnavailable)
					return failAll(error.message)
				throw error
			}
			return await runWithStagedTransferPackages(input.userId, packages, () =>
				this.runIsolatedArtifactBuildCheck(request),
			)
		}
		const staged = await getStagedJson<{
			sourceFiles?: Record<string, string>
		}>({
			kv: this.env.BUNDLE_ARTIFACTS_KV,
			key: input.stagingKey,
		})
		if (!staged?.sourceFiles) {
			return failAll(
				'Isolated artifact build check staging data expired or is missing; run the check again.',
			)
		}
		const dependencyPins: NonNullable<
			IsolatedArtifactRebuildTargetResult['stagedBundle']
		>['dependencyPins'] = []
		const credentialImportGraphs: NonNullable<
			NonNullable<
				IsolatedArtifactRebuildTargetResult['stagedBundle']
			>['credentialImportGraphs']
		> = []
		const credentialFallbacks = new Map<string, Set<string>>()
		const builders = await this.publishedPackageArtifactBuilders({
			userId: input.userId,
			baseUrl: input.baseUrl,
			sourceFiles: staged.sourceFiles,
			...(input.rootPackageId ? { rootPackageId: input.rootPackageId } : {}),
			prepareCache: new Map(),
			...(input.verifyCredentialImports && {
				onCredentialSourceFallback: (name: string, entryPoint: string) => {
					let packages = credentialFallbacks.get(entryPoint)
					if (!packages)
						credentialFallbacks.set(entryPoint, (packages = new Set()))
					packages.add(name)
				},
			}),
			...((input.saveStagedBundles || input.verifyCredentialImports) && {
				onResolvedDependencies(dependencies, credentialImports) {
					if (!input.saveStagedBundles || credentialImports.length > 0)
						credentialImportGraphs.push(credentialImports)
					if (!input.saveStagedBundles) return
					for (const {
						sourceId,
						publishedCommit,
						packageName,
						transitive,
					} of dependencies)
						dependencyPins.push({
							sourceId,
							publishedCommit,
							packageName,
							...(transitive && { transitive }),
						})
				},
			}),
		})
		const results: Array<IsolatedArtifactRebuildTargetResult> = []
		const stagedWrites = new Map<
			string,
			ReturnType<typeof writeStagedCheckBundle>
		>()
		for (const target of input.targets) {
			let saving = false
			try {
				const bundle = await buildPublishedPackageArtifactTargetBundle({
					...builders,
					target,
				})
				saving = input.saveStagedBundles === true
				const stagedBundle = input.saveStagedBundles
					? await writeStagedCheckBundle({
							kv: this.env.BUNDLE_ARTIFACTS_KV,
							stagingKey: input.stagedBundleScope
								? `${input.stagingKey}:${input.stagedBundleScope}`
								: input.stagingKey,
							stagingTtlSeconds: input.stagingTtlSeconds,
							bundle,
							writes: stagedWrites,
						})
					: undefined
				results.push({
					ok: true,
					message: 'Built.',
					target,
					...(!stagedBundle &&
						input.verifyCredentialImports && {
							credentialImportGraphs: credentialImportGraphs.splice(0),
						}),
					...(stagedBundle
						? {
								stagedBundle: {
									...stagedBundle,
									dependencyPins: dependencyPins.splice(0),
									credentialImportGraphs: credentialImportGraphs.splice(0),
								},
							}
						: {}),
				})
			} catch (error) {
				dependencyPins.length = 0
				credentialImportGraphs.length = 0
				if (error instanceof StagedCredentialEvidenceReadError) throw error
				const fallbackPackages = credentialFallbacks.get(
					normalizePackageWorkspacePath(target.entryPoint),
				)
				results.push({
					...artifactBuildCheckTargetFailure(target, error),
					...(!saving &&
						fallbackPackages?.size && {
							unverifiedCredentialPackages: [...fallbackPackages].sort(),
						}),
					...(saving && { retryableStagedWrite: true as const }),
				})
			}
		}
		const failed = results.filter((result) => !result.ok)
		return {
			ok: failed.length === 0,
			message:
				failed.length === 0
					? 'Package artifacts built.'
					: failed.map((result) => result.message).join('; '),
			results,
		}
	}

	/**
	 * `packageCheck`'s unchanged-artifact scan for the staged files, in this
	 * throwaway isolate: it holds every current artifact, the published
	 * snapshot, and the parsed imports of both trees at once.
	 */
	async runIsolatedArtifactReuseScan(
		input: IsolatedArtifactReuseScanRequest,
	): Promise<IsolatedArtifactReuseScanOutcome> {
		if (
			!isolatedArtifactRebuildStagingKeyBelongsToUser({
				stagingKey: input.stagingKey,
				userId: input.userId,
			})
		) {
			return {
				ok: false,
				message:
					'Isolated artifact reuse scan staging key does not belong to the requesting user.',
			}
		}
		const staged = await getStagedJson<{
			sourceFiles?: Record<string, string>
		}>({
			kv: this.env.BUNDLE_ARTIFACTS_KV,
			key: input.stagingKey,
		})
		if (!staged?.sourceFiles) {
			return {
				ok: false,
				message:
					'Isolated artifact reuse scan staging data expired or is missing; run the check again.',
			}
		}
		const reusable = await publishedPackageArtifactTargetsReusableForFiles({
			env: this.env,
			userId: input.userId,
			source: input.source,
			targets: input.targets,
			files: staged.sourceFiles,
		})
		return {
			ok: true,
			reusableIndexes: input.targets.flatMap((target, index) =>
				reusable.has(target) ? [index] : [],
			),
		}
	}

	private async persistPublishedPackageArtifactTargetsFromFiles(input: {
		source: EntitySourceRow
		savedPackage: SavedPackageRecord
		userId: OwnerId
		publishedCommit: string
		targets: ReadonlyArray<PublishedPackageArtifactBuildTarget>
		baseUrl?: string
		sourceFiles: Record<string, string>
		prepareCache?: PreparedKodyGraphCache
	}) {
		if (input.targets.length === 0) return []
		const sourceAtPublishedCommit = {
			...input.source,
			published_commit: input.publishedCommit,
		}
		const builders = await this.publishedPackageArtifactBuilders({
			userId: input.userId,
			baseUrl: input.baseUrl ?? getAppBaseUrl({ env: this.env }),
			sourceFiles: input.sourceFiles,
			manifestPath: input.source.manifest_path,
			rootPackageId: input.savedPackage.id,
			prepareCache: input.prepareCache ?? new Map(),
		})
		if (input.targets.length === 1) {
			const target = input.targets[0]!
			try {
				const kvKey = await persistPublishedPackageArtifactTarget({
					env: this.env,
					userId: input.userId,
					source: sourceAtPublishedCommit,
					savedPackage: input.savedPackage,
					target,
					...builders,
				})
				return [{ ok: true as const, target, kvKey }]
			} catch (error) {
				return [persistTargetFailure(target, error)]
			}
		}
		return await persistPublishedPackageArtifactTargets({
			env: this.env,
			userId: input.userId,
			source: sourceAtPublishedCommit,
			savedPackage: input.savedPackage,
			targets: input.targets,
			...builders,
		})
	}

	async rebaseSession(input: {
		sessionId: string
		userId: OwnerId
	}): Promise<RepoSessionRebaseResult> {
		const { sessionRow, source, sessionAccess } = await this.getSessionState(
			input.sessionId,
			input.userId,
		)
		const sessionBranch = sessionRow.session_branch
		await this.attachHeadToSessionBranch(sessionBranch)
		// Uncommitted edits are the agent's in-progress work (publish commits
		// them too). Commit them first so the merge carries them onto the
		// latest source instead of a checkout refusing to overwrite them.
		await this.commitIfDirty(
			`Save repo session ${sessionRow.id} changes before rebase`,
		)
		if (!sessionRow.base_commit && source.entity_kind === 'repo') {
			if (await resolveLiveSourceHeadCommit(this.env, source)) {
				// Unrelated histories: the session root cannot merge onto commits
				// another writer pushed after it opened on the empty repo.
				throw new Error(buildRepoSessionEmptyBaseMovedMessage(sessionRow.id))
			}
			// Still empty: nothing to merge.
			return {
				ok: true,
				sessionId: sessionRow.id,
				baseCommit: '',
				headCommit: await this.getHeadCommit(),
				merged: false,
			}
		}
		const { git, http } = await loadIsomorphicGit()
		const fetchAuth = buildArtifactsGitAuth({ token: sessionAccess.token })
		const { fetchHead } = await withDeadline(
			{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
			() =>
				git.fetch({
					fs: this.rawGitFileSystem,
					http,
					dir: repoSessionWorkspacePrefix,
					remote: 'origin',
					ref: sessionRow.source_branch,
					singleBranch: true,
					onAuth() {
						return fetchAuth
					},
				}),
		)
		if (!fetchHead) {
			throw new McpCallerError(
				`Source branch "${sessionRow.source_branch}" was not found on the session remote.`,
			)
		}
		// Merge into the session branch, never the local source branch, so
		// later commits stay on the branch publish pushes.
		await mergeSourceIntoSessionBranch({
			git,
			fs: this.rawGitFileSystem,
			dir: repoSessionWorkspacePrefix,
			sessionBranch,
			sourceBranch: sessionRow.source_branch,
			sourceCommit: fetchHead,
			author: sessionCommitAuthor,
		})
		const headCommit = await this.getHeadCommit()
		// Session branches are ephemeral workspace state; pull/merge can rewrite
		// history, so force-push the session ref (never the source branch).
		await (
			await this.ensureGit()
		).push({
			dir: repoSessionWorkspacePrefix,
			remote: 'origin',
			ref: sessionBranch,
			force: true,
			...buildArtifactsGitAuth({ token: sessionAccess.token }),
		})
		// Resolve the live head exactly once so the persisted base_commit and
		// the returned baseCommit cannot diverge when a push lands in between.
		// Packages stay on D1 published_commit: Artifacts HEAD can include
		// unpublished git-lane pushes that must not become the session base.
		const rebasedBaseCommit =
			source.entity_kind === 'repo'
				? ((await resolveLiveSourceHeadCommit(this.env, source)) ?? '')
				: (source.published_commit ?? '')
		await updateRepoSession(this.env, {
			id: sessionRow.id,
			userId: sessionRow.user_id,
			baseCommit: rebasedBaseCommit,
			lastCheckpointCommit: headCommit,
			lastCheckpointAt: nowIso(),
		})
		this.refreshStoredEstimate(sessionRow.id, sessionRow.user_id)
		return {
			ok: true,
			sessionId: sessionRow.id,
			baseCommit: rebasedBaseCommit,
			headCommit,
			merged: true,
		}
	}

	private async publishPlainRepoSession(input: {
		sessionRow: RepoSessionRow
		source: EntitySourceRow
		sessionAccess: { token: string; remote: string }
		commitMessage?: string
	}): Promise<RepoSessionPublishResult> {
		const sessionBranch = input.sessionRow.session_branch
		const sourceRoot = resolveRepoWorkspacePath(
			input.sessionRow.source_root || repoSessionWorkspacePrefix,
			repoSessionWorkspacePrefix,
		)
		const walk = await runRepoSourceWalkChecks({
			workspace: this.workspace,
			sourceRoot,
		})
		if (!walk.ok) {
			return {
				status: 'checks_outdated',
				sessionId: input.sessionRow.id,
				publishedCommit: null,
				message: walk.message,
			}
		}
		const liveHead = await resolveLiveSourceHeadCommit(this.env, input.source)
		if (liveHead && !input.sessionRow.base_commit) {
			throw new Error(
				buildRepoSessionEmptyBaseMovedMessage(input.sessionRow.id),
			)
		}
		if ((liveHead ?? '') !== input.sessionRow.base_commit) {
			return {
				status: 'base_moved',
				sessionId: input.sessionRow.id,
				publishedCommit: null,
				sessionBaseCommit: input.sessionRow.base_commit,
				currentPublishedCommit: liveHead,
				repairHint: 'repoRebaseSession',
				message:
					'The source repo has moved since this session opened. Rebase the session before publishing.',
			}
		}
		await this.attachHeadToSessionBranch(sessionBranch)
		const sessionHeadCommit =
			(await this.commitIfDirty(
				input.commitMessage?.trim() ||
					`Publish repo session ${input.sessionRow.id}`,
			)) ?? (await this.getHeadCommit())
		if (!sessionHeadCommit) {
			throw new Error(buildRepoSessionEmptyPublishMessage(input.sessionRow.id))
		}
		await (
			await this.ensureGit()
		).push({
			dir: repoSessionWorkspacePrefix,
			remote: 'origin',
			ref: sessionBranch,
			force: true,
			...buildArtifactsGitAuth({ token: input.sessionAccess.token }),
		})
		try {
			await this.pushBranchToRemoteRef({
				branch: sessionBranch,
				remoteRef: input.sessionRow.source_branch,
				remote: input.sessionAccess.remote,
				token: input.sessionAccess.token,
				expectedCommit: sessionHeadCommit,
			})
		} catch (error) {
			if (isGitPushNotFastForwardError(error)) {
				const refreshedHead = await resolveLiveSourceHeadCommit(
					this.env,
					input.source,
				)
				return this.buildPublishBaseMovedResult({
					sessionId: input.sessionRow.id,
					sessionBaseCommit: input.sessionRow.base_commit,
					currentPublishedCommit: refreshedHead ?? liveHead,
				})
			}
			throw error
		}
		const publishedCommit = sessionHeadCommit
		await this.attachSourcePublishGitNote({
			source: input.source,
			commitOid: publishedCommit,
			remote: input.sessionAccess.remote,
			token: input.sessionAccess.token,
			remoteName: 'origin',
			publishedBy: 'repo_session',
			sessionId: input.sessionRow.id,
			conversationId: input.sessionRow.conversation_id,
			baseCommit: input.sessionRow.base_commit,
			previousPublishedCommit: liveHead,
			checks: null,
			scope: 'repo.publishPlainRepoSession.publish-git-note',
		})
		repoSessionState.parse(
			repoSessionState.is(input.sessionRow.status)
				? 'published'
				: input.sessionRow.status,
		)
		await updateRepoSession(this.env, {
			id: input.sessionRow.id,
			userId: input.sessionRow.user_id,
			status: 'published',
			baseCommit: publishedCommit,
			lastCheckpointCommit: publishedCommit,
			lastCheckpointAt: nowIso(),
			expiresAt: buildPublishedSessionExpiresAt(),
		})
		await this.writeCachedSessionState({
			sessionRow: {
				...input.sessionRow,
				status: 'published',
				base_commit: publishedCommit,
				last_checkpoint_commit: publishedCommit,
			},
			source: {
				...input.source,
				published_commit: publishedCommit,
			},
		})
		await this.releasePublishedSessionScratch(
			input.sessionRow.id,
			input.sessionRow.user_id,
		)
		return {
			status: 'ok',
			sessionId: input.sessionRow.id,
			publishedCommit,
			message: `Published plain repo session ${input.sessionRow.id} to ${input.source.repo_id}. ${publishedSessionScratchReleasedNotice}`,
		}
	}

	/**
	 * Publish the session and record the attempt for `repoGetSession`
	 * `last_publish`, so a caller whose request failed (or whose connection
	 * dropped) can see whether anything was published.
	 */
	async publishSession(
		input: RepoSessionPublishInput,
	): Promise<RepoSessionPublishResult> {
		if (
			(input.trackPackageFinalization || this.trackedPublishInFlight) &&
			this.publishesInFlight > 0
		) {
			throw new McpCallerError(
				'This session already has a publish in progress. Check repoGetSession for its outcome.',
			)
		}
		const startedAt = nowIso()
		this.trackedPublishInFlight = input.trackPackageFinalization === true
		this.publishesInFlight += 1
		const attempt = ++this.publishAttempts
		// An older overlapping publish must not overwrite the latest attempt.
		const writeOutcome = async (value: RepoSessionLastPublish) => {
			if (attempt === this.publishAttempts) await this.writeLastPublish(value)
		}
		try {
			if (await this.sessionFinalization().status()) {
				throw new McpCallerError(
					'This session already recorded a package publish. Check repoGetSession for its outcome and open a new session for further edits.',
				)
			}
			await writeOutcome({
				state: 'running',
				started_at: startedAt,
				finished_at: null,
				published_commit: null,
				result_status: null,
				error_name: null,
				error_message: null,
			})
			const result = await this.runPublishSession(input, startedAt)
			await writeOutcome({
				state:
					result.status !== 'ok'
						? 'not_published'
						: input.promotePublished === false
							? 'pushed'
							: 'published',
				started_at: startedAt,
				finished_at: nowIso(),
				published_commit:
					result.status === 'ok' && input.promotePublished !== false
						? result.publishedCommit
						: null,
				result_status: result.status,
				error_name: null,
				error_message: null,
			})
			return result
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : ''
			const publishedCommitMoved =
				isPublishedCommitMovedDuringPublishMessage(errorMessage)
			await writeOutcome({
				state: 'failed',
				started_at: startedAt,
				finished_at: nowIso(),
				published_commit: null,
				result_status: null,
				error_name: error instanceof Error ? error.name : 'Error',
				// Only messages known to be caller-safe; others may carry internals.
				error_message: publishedCommitMoved
					? errorMessage
					: (readRemoteRefNotConfirmedError(error)?.message ?? null),
			})
			throw error
		} finally {
			this.publishesInFlight -= 1
			if (input.trackPackageFinalization) this.trackedPublishInFlight = false
		}
	}

	private publishesInFlight = 0
	private trackedPublishInFlight = false
	private publishAttempts = 0
	private finalization?: SessionPublishFinalization

	private sessionFinalization() {
		return (this.finalization ??= new SessionPublishFinalization(
			this.ctx.storage,
			this.env,
			(record) => this.closeTrackedPackageSession(record),
			this.#writeMeter.bind,
		))
	}

	private async closeTrackedPackageSession(input: {
		sessionId: string
		userId: OwnerId
		commit: string
	}) {
		const row = await getRepoSessionById(this.env, input)
		if (row?.status === 'active') {
			const closed = await updateRepoSession(this.env, {
				id: row.id,
				userId: input.userId,
				status: 'published',
				baseCommit: input.commit,
				lastCheckpointCommit: input.commit,
				lastCheckpointAt: nowIso(),
				expiresAt: buildPublishedSessionExpiresAt(),
			})
			if (!closed)
				throw new Error(
					'The tracked package publish could not close its editing session.',
				)
		}
		if (row?.status === 'active' || row?.status === 'published') {
			await this.releasePublishedSessionScratch(row.id, input.userId)
		}
	}

	async adoptPackageFinalization(input: AdoptPackageFinalizationInput) {
		return await this.sessionFinalization().adopt(input)
	}

	async finishPackagePublish(input: {
		sessionId: string
		userId: OwnerId
		publishedCommit: string
	}) {
		return await this.sessionFinalization().finish(input)
	}

	async alarm() {
		await this.sessionFinalization().alarm()
		const queue = await this.#servingQueue()
		await queue.retryPendingJobSync(this.env)
	}

	private async writeLastPublish(value: RepoSessionLastPublish) {
		try {
			await this.ctx.storage.put(lastPublishStorageKey, value)
		} catch (error) {
			console.warn('repo session last_publish write failed', {
				scope: 'repo.last-publish-write',
				state: value.state,
				error: getErrorMessage(error),
			})
		}
	}

	/** A `running` record this instance is not running was cut off by a reset. */
	private async readLastPublish(): Promise<RepoSessionLastPublish | null> {
		const finalization = await this.sessionFinalization().status()
		if (finalization) return finalization
		const stored =
			(await this.ctx.storage.get<RepoSessionLastPublish>(
				lastPublishStorageKey,
			)) ?? null
		if (stored?.state === 'running' && this.publishesInFlight === 0) {
			return { ...stored, state: 'interrupted' }
		}
		return stored
	}

	private async runPublishSession(
		input: RepoSessionPublishInput,
		startedAt: string,
	): Promise<RepoSessionPublishResult> {
		const { sessionRow, source, sessionAccess } = await this.getSessionState(
			input.sessionId,
			input.userId,
		)
		switch (source.entity_kind) {
			case 'repo':
				return await this.publishPlainRepoSession({
					sessionRow,
					source,
					sessionAccess,
					commitMessage: input.commitMessage,
				})
			case 'package':
				break
			default: {
				const entityKind: never = source.entity_kind
				throw new Error(`Unsupported entity kind: ${String(entityKind)}`)
			}
		}
		await this.assertTransferWriteAllowed(source)
		const sessionBranch = sessionRow.session_branch
		const checkStatus = await this.readCheckStatus()
		const workspaceSnapshot = await this.collectWorkspacePublishWorkTree(source)
		const currentTreeHash = workspaceSnapshot.treeHash
		if (
			(!input.force && !checkStatus.runId) ||
			(!input.force && !checkStatus.ok) ||
			(!input.force && checkStatus.treeHash !== currentTreeHash)
		) {
			return {
				status: 'checks_outdated',
				sessionId: input.sessionId,
				publishedCommit: null,
				message:
					'Run repoRunChecks on the current session state before publishing.',
			}
		}
		// An earlier publish of this session can die (Durable Object reset or
		// CPU limit) after moving published_commit to the session HEAD but before
		// the session row records it. That is not a moved base: retrying must
		// finish the publish of the already-live commit.
		const resumingPublishedHead =
			source.published_commit != null &&
			source.published_commit !== sessionRow.base_commit &&
			source.published_commit === (await this.getHeadCommit())
		// A source that has never published has no pointer to compare: its
		// base is the live head of its repo. The pointer is first written by
		// finalize, after the snapshot, so it never names a commit without one.
		const publishBase =
			source.published_commit ??
			(sessionRow.base_commit
				? await resolveLiveSourceHeadCommit(this.env, source)
				: '')
		if (!resumingPublishedHead && publishBase !== sessionRow.base_commit) {
			return {
				status: 'base_moved',
				sessionId: input.sessionId,
				publishedCommit: null,
				sessionBaseCommit: sessionRow.base_commit,
				currentPublishedCommit: source.published_commit,
				repairHint: 'repoRebaseSession',
				message:
					'The source repo has moved since this session opened. Rebase the session before publishing.',
			}
		}
		const replaceHistory =
			input.force === true &&
			input.destructiveOverwriteConfirmed === true &&
			input.promotePublished !== false &&
			source.entity_kind === 'package'
		if (input.force === true && source.entity_kind === 'package') {
			await assertPackageSourceOverwriteAllowed({
				env: this.env,
				userId: input.userId,
				source,
				operation: 'repo forced publish',
				confirmed: input.destructiveOverwriteConfirmed,
			})
		}
		const manifestContent = workspaceSnapshot.tree.files[source.manifest_path]
		if (typeof manifestContent !== 'string') {
			throw new McpCallerError(
				`Manifest "${source.manifest_path}" was not found.`,
			)
		}
		if (source.entity_kind === 'package') {
			const beforeContent = await loadPriorPackageManifestContent({
				env: this.env,
				userId: input.userId,
				source,
			})
			assertPackagePrivateVisibilityChangeAllowed({
				beforeContent,
				afterContent: manifestContent,
				isNewPackage: false,
				operation: 'repo publish',
				confirmed: input.privateVisibilityChangeConfirmed,
			})
		}
		await this.attachHeadToSessionBranch(sessionBranch)
		const lockedPackage =
			source.entity_kind === 'package' && input.promotePublished !== false
				? await loadLockedSavedPackage({
						db: this.env.APP_DB,
						userId: input.userId,
						packageId: source.entity_id,
					})
				: null
		const sessionCommitMessage =
			input.commitMessage?.trim() || `Publish repo session ${input.sessionId}`
		// A re-run of a paused publish must publish the commit it paused on, so
		// it never mints a new history-replacing commit.
		let sessionHeadCommit =
			(await this.commitIfDirty(
				sessionCommitMessage,
				replaceHistory &&
					!resumingPublishedHead &&
					input.expectedHeadCommit === undefined
					? { replaceHistory: true }
					: undefined,
			)) ?? (await this.getHeadCommit())
		if (lockedPackage && sessionHeadCommit) {
			const sourceHead = await withDeadline(
				{
					label: 'artifacts.source_head',
					timeoutMs: outboundTimeoutMs.artifacts,
				},
				() => resolveArtifactSourceHead(this.env, source.repo_id),
			)
			if (!sourceHead.commit) {
				throw new Error('Protected package default branch has no tip.')
			}
			const { git, http } = await loadIsomorphicGit()
			const auth = buildArtifactsGitAuth({ token: sessionAccess.token })
			const { fetchHead } = await withDeadline(
				{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
				() =>
					git.fetch({
						fs: this.rawGitFileSystem,
						http,
						dir: repoSessionWorkspacePrefix,
						remote: 'origin',
						ref: sourceHead.branch,
						singleBranch: true,
						onAuth() {
							return auth
						},
					}),
			)
			if (!fetchHead) {
				throw new Error(
					`Protected package default branch "${sourceHead.branch}" could not be fetched.`,
				)
			}
			const descendsFromDefaultBranch = await git.isDescendent({
				fs: this.rawGitFileSystem,
				dir: repoSessionWorkspacePrefix,
				oid: sessionHeadCommit,
				ancestor: fetchHead,
			})
			if (!descendsFromDefaultBranch) {
				sessionHeadCommit = await git.commit({
					fs: this.rawGitFileSystem,
					dir: repoSessionWorkspacePrefix,
					message: sessionCommitMessage,
					author: sessionCommitAuthor,
					parent: [sessionRow.base_commit],
					disallowEmpty: false,
				})
			}
		}
		if (
			input.expectedHeadCommit !== undefined &&
			(sessionHeadCommit ?? sessionRow.base_commit) !== input.expectedHeadCommit
		) {
			throw new Error(
				pausedSessionMovedMessage(input.sessionId, input.expectedHeadCommit),
			)
		}
		const sessionManifest = parseAuthoredPackageJson({
			content: manifestContent,
			manifestPath: source.manifest_path,
			expectedPackageScope: input.expectedPackageScope,
		})
		const oidc =
			input.promotePublished === false
				? null
				: await checkOidcWebhookPublish(sessionManifest, {
						env: this.env,
						userId: input.userId,
						sourceId: source.id,
					})
		if (oidc?.failures.length) {
			throw createRepoChecksError([
				{ kind: 'manifest', ok: false, message: oidc.failures.join('\n') },
			])
		}
		await assertProfileCanPublishImports({
			env: this.env,
			request: input.publisherRequest,
			ownerUserId: input.userId,
			packageName: sessionManifest.name,
			dependencies: sessionManifest.kody?.dependencies,
		})
		// Commit/push do not rewrite workspace file bytes, so reuse the
		// snapshot collected once above. It is staged once; the credential
		// scans, approval gate, and finalize each run in their own throwaway
		// isolate over the `.kodyignore`-filtered set that checks ran on, so
		// this Durable Object stays coordination-only (kody-hq/kody#4078).
		const publishedCommit = sessionHeadCommit ?? sessionRow.base_commit
		// Edits made after the interrupted publish (and checked) publish as a
		// normal fast-forward on top of the live commit instead.
		const resumingLiveCommit =
			resumingPublishedHead && publishedCommit === source.published_commit
		const publishWork = this.publishWorkRunner()
		const publishStagingKey = await publishWork.stage({
			userId: input.userId,
			tree: workspaceSnapshot.tree,
		})
		try {
			const work = bindPublishHeavyWork({
				runner: publishWork,
				stagingKey: publishStagingKey,
				userId: input.userId,
			})
			const {
				secretMountCompat,
				allowedPackagesPublishNotice,
				legacyPlaceholderPublish,
			} = await work.loadNotices({
				source,
				nextCommit: publishedCommit,
				baseUrl: getAppBaseUrl({ env: this.env }),
				skipLegacyPlaceholderGate:
					input.promotePublished === false || Boolean(lockedPackage),
			})
			const legacyNotice = legacyPlaceholderPublishNotice(
				legacyPlaceholderPublish ?? null,
			)
			const credentialNotice =
				[
					secretMountCompat,
					allowedPackagesPublishNotice,
					legacyNotice,
					oidc?.notice,
					credentialSupplierAliasPublishNotice(sessionManifest),
				]
					.filter((notice): notice is string => Boolean(notice))
					.join('\n\n') || null
			const withCredentialNotice = (message: string) =>
				credentialNotice ? `${message}\n\n${credentialNotice}` : message
			await (
				await this.ensureGit()
			).push({
				dir: repoSessionWorkspacePrefix,
				remote: 'origin',
				ref: sessionBranch,
				force: true,
				...buildArtifactsGitAuth({ token: sessionAccess.token }),
			})
			// The pause runs before the source branch moves, so the published commit
			// stays at HEAD and new sessions open as usual. The session (and its
			// pushed branch) holds the paused commit until approval re-runs it. A
			// locked package keeps its locked-publish flow; approving that publish
			// runs this gate.
			const approval =
				input.credentialNeedsApproved === true ||
				input.promotePublished === false ||
				lockedPackage
					? null
					: await work.requireApproval({
							source,
							pendingCommit: publishedCommit,
							requestedByUserId: input.requestedByUserId,
							pausedSession: {
								sessionId: sessionRow.id,
								force: input.force === true,
								destructiveOverwriteConfirmed:
									input.destructiveOverwriteConfirmed === true,
								privateVisibilityChangeConfirmed:
									input.privateVisibilityChangeConfirmed === true,
								...(input.expectedPackageScope !== undefined
									? { expectedPackageScope: input.expectedPackageScope }
									: {}),
							},
						})
			if (approval) {
				await updateRepoSession(this.env, {
					id: sessionRow.id,
					userId: sessionRow.user_id,
					lastCheckpointCommit: publishedCommit,
					lastCheckpointAt: nowIso(),
				})
				return {
					status: 'approval_required',
					sessionId: input.sessionId,
					publishedCommit: null,
					currentPublishedCommit: source.published_commit,
					message: approval.message,
					approval,
					credentialNotice,
					...(legacyNotice
						? { legacyPlaceholderPublishNotice: legacyNotice }
						: {}),
				}
			}
			if (lockedPackage) {
				const branch = `changes/${input.sessionId}`
				await this.pushBranchToRemoteRef({
					branch: sessionBranch,
					remoteRef: branch,
					remote: sessionAccess.remote,
					token: sessionAccess.token,
					expectedCommit: publishedCommit,
					force: true,
				})
				await updateRepoSession(this.env, {
					id: sessionRow.id,
					userId: sessionRow.user_id,
					lastCheckpointCommit: publishedCommit,
					lastCheckpointAt: nowIso(),
				})
				return {
					status: 'merge_request_ready',
					sessionId: input.sessionId,
					publishedCommit: null,
					pendingCommit: publishedCommit,
					currentPublishedCommit: source.published_commit,
					packageId: lockedPackage.id,
					packageName: lockedPackage.name,
					branch,
					title:
						sessionCommitMessage.split(/\r?\n/u, 1)[0]?.trim() ||
						'Changes from repo session',
					credentialNotice,
				}
			}
			const forceSourcePush = input.force === true
			try {
				await this.pushBranchToRemoteRef({
					branch: sessionBranch,
					remoteRef: sessionRow.source_branch,
					remote: sessionAccess.remote,
					token: sessionAccess.token,
					expectedCommit: publishedCommit,
					...(forceSourcePush ? { force: true } : {}),
				})
			} catch (error) {
				if (!forceSourcePush && isGitPushNotFastForwardError(error)) {
					const refreshedHead = await resolveLiveSourceHeadCommit(
						this.env,
						source,
					)
					return this.buildPublishBaseMovedResult({
						sessionId: input.sessionId,
						sessionBaseCommit: sessionRow.base_commit,
						currentPublishedCommit: refreshedHead ?? source.published_commit,
					})
				}
				throw error
			}
			if (input.promotePublished === false) {
				return {
					status: 'ok',
					sessionId: input.sessionId,
					publishedCommit,
					message: `Pushed session ${input.sessionId} to ${source.repo_id} without promoting published_commit.`,
				}
			}
			await finalizePublishedEntitySource({
				env: this.env,
				source,
				publishedCommit,
				work,
				baseUrl: getAppBaseUrl({ env: this.env }),
				rebuildPackageArtifacts: input.trackPackageFinalization
					? false
					: (input.rebuildPackageArtifacts ?? true),
				actorUserId: input.requestedByUserId ?? undefined,
				actorProfileId: input.publisherRequest?.credential.profileId ?? null,
				// Omitted: a platform rewrite of code a person already published.
				publisherUnknown: input.requestedByUserId === null,
				...(resumingLiveCommit ? { resumeInterruptedFinalize: true } : {}),
			})
			if (
				replaceHistory &&
				(!resumingLiveCommit || (await this.headCommitReplacedHistory()))
			) {
				await this.deleteAdvertisedSessionBranches({
					sessionBranch,
					remote: sessionAccess.remote,
					token: sessionAccess.token,
				})
			}
			if (
				!resumingLiveCommit ||
				(await this.publishGitNoteMissing(source, publishedCommit))
			) {
				await this.attachSourcePublishGitNote({
					source,
					commitOid: publishedCommit,
					remote: sessionAccess.remote,
					token: sessionAccess.token,
					remoteName: 'origin',
					publishedBy: 'repo_session',
					sessionId: sessionRow.id,
					conversationId: sessionRow.conversation_id,
					baseCommit: sessionRow.base_commit,
					previousPublishedCommit: resumingLiveCommit
						? sessionRow.base_commit
						: source.published_commit,
					checks: this.buildPublishGitNoteChecks(checkStatus),
					scope: 'repo.publishSession.publish-git-note',
				})
			}
			repoSessionState.parse(
				repoSessionState.is(sessionRow.status)
					? 'published'
					: sessionRow.status,
			)
			if (input.trackPackageFinalization) {
				await this.sessionFinalization().schedule({
					sessionId: input.sessionId,
					userId: input.userId,
					sourceId: source.id,
					packageId: source.entity_id,
					commit: publishedCommit,
					startedAt,
					absorbedUpstreamCommit: input.absorbedUpstreamCommit,
				})
				await this.sessionFinalization().closeSession()
			} else {
				await updateRepoSession(this.env, {
					id: sessionRow.id,
					userId: sessionRow.user_id,
					status: 'published',
					baseCommit: sessionHeadCommit ?? sessionRow.base_commit,
					lastCheckpointCommit: sessionHeadCommit,
					lastCheckpointAt: nowIso(),
					expiresAt: buildPublishedSessionExpiresAt(),
				})
				await this.writeCachedSessionState({
					sessionRow: {
						...sessionRow,
						status: 'published',
						base_commit: publishedCommit,
						last_checkpoint_commit: sessionHeadCommit,
					},
					source: {
						...source,
						published_commit: publishedCommit,
					},
				})
				await this.releasePublishedSessionScratch(
					sessionRow.id,
					sessionRow.user_id,
				)
			}
			return {
				status: 'ok',
				sessionId: sessionRow.id,
				publishedCommit: sessionHeadCommit ?? sessionRow.base_commit,
				message: withCredentialNotice(
					`Published session ${sessionRow.id} to ${source.repo_id}. ${publishedSessionScratchReleasedNotice}`,
				),
				...(legacyNotice
					? { legacyPlaceholderPublishNotice: legacyNotice }
					: {}),
			}
		} finally {
			await publishWork.discard(publishStagingKey)
		}
	}

	/** Read the exact requested commit and check the advertised branch tip separately. */
	private async cloneExternalRefForPublish(
		input: ExternalRefCloneRequest,
		phaseTimings: PublishPhaseTimings,
	) {
		const { source } = input
		const sourceRepo = await withDeadline(
			{
				label: 'artifacts.source_repo',
				timeoutMs: outboundTimeoutMs.artifacts,
			},
			() => resolveArtifactSourceRepo(this.env, source.repo_id),
		)
		using objects = sourceRepo.objects
		const previous =
			input.previousCommit !== input.commit ? input.previousCommit : null
		function checkHead(head: string | null) {
			if (input.expectedHead && input.expectedHead !== head) {
				throw new Error(
					buildArtifactsHeadChangedBeforePublishMessage(
						input.expectedHead,
						head ?? 'unknown',
					),
				)
			}
		}
		try {
			const { value } = await timePublishExternalPushPhase(
				{ phase: 'clone', sourceId: source.id, timings: phaseTimings },
				async () => {
					if (objects) {
						const headCommit = await readArtifactBranchHead(
							objects,
							input.branch,
						)
						checkHead(headCommit)
						if (!headCommit)
							throw new Error(
								'The selected Artifacts branch is not advertised.',
							)
						const commit = await readPinnedArtifactCommit(objects, input.commit)
						const isFastForward = previous
							? await isArtifactAncestor(objects, commit, previous)
							: null
						const collected = await collectArtifactPublishFiles({
							objects,
							commit,
							sourceRoot: source.source_root,
						})
						return { headCommit, isFastForward, collected }
					}
					// Git-only test and development remotes cannot serve individual objects.
					const sourceInfo = await sourceRepo.info()
					const sourceAccess = await ensureArtifactRepoRemote({
						repo: sourceRepo,
						scope: 'read',
					})
					const cloned = await cloneExternalPublishWorkspace({
						...sourceAccess,
						branch:
							input.branch ?? sourceInfo?.defaultBranch ?? defaultSessionBranch,
						checkoutCommit: input.commit,
					})
					checkHead(cloned.headCommit)
					const isFastForward = previous
						? await cloned.isAncestorCommit({
								ancestor: previous,
								descendant: input.commit,
							})
						: null
					await cloned.releaseGitObjects()
					const collected = await cloned.collectFiles({
						sourceRoot: source.source_root,
					})
					return { headCommit: cloned.headCommit, isFastForward, collected }
				},
			)
			return value
		} catch (error) {
			if (error instanceof McpCallerError) throw error
			const classified = classifyExternalPublishCloneError(error, input.commit)
			switch (classified.kind) {
				case 'rethrow':
					throw error
				case 'unknown_commit':
					throw classified.error
				case 'storage':
					throw new Error(
						buildWorkspaceSqliteTooBigCallerMessage(
							'packagePublishExternalPush',
						),
						{ cause: error },
					)
				case 'source_recovery':
					throw new Error(
						buildSourceRecoveryProblemMessage({
							source,
							operation: 'packagePublishExternalPush',
							reason: classified.reason,
						}),
						{ cause: error },
					)
				default: {
					const exhaustive: never = classified
					throw new Error(
						`Unhandled external publish clone failure: ${String(exhaustive)}`,
					)
				}
			}
		}
	}

	/**
	 * Run the authoring publish checks on one pushed commit without publishing,
	 * moving HEAD, or touching the session workspace. The approve-publish page
	 * calls this so a failing commit shows its failures before Promote.
	 */
	async checkExternalRef(input: {
		build?: BuildCheckContext
		sourceId: string
		userId: OwnerId
		commit: string
		baseUrl?: string
		expectedPackageScope?: string
	}): Promise<RepoExternalRefCheckResult> {
		const source = await getEntitySourceById(this.env.APP_DB, input.sourceId)
		if (!source || source.user_id !== input.userId) {
			throw new McpCallerError('Repo source was not found for this user.')
		}
		if (source.entity_kind !== 'package') {
			throw new Error('Publish checks run on packages only.')
		}
		// Clone and checks each run on a throwaway isolate, never here.
		const runner = this.publishWorkRunner()
		const cloned = await runner.cloneExternalRef({
			checkOnly: true,
			userId: input.userId,
			source,
			commit: input.commit,
			previousCommit: null,
		})
		try {
			const checks = await bindPublishHeavyWork({
				build: input.build,
				runner,
				stagingKey: cloned.stagingKey,
				userId: input.userId,
			}).runChecks({
				mode: 'authoring',
				manifestPath: source.manifest_path,
				sourceRoot: source.source_root || '/',
				baseUrl: input.baseUrl ?? getAppBaseUrl({ env: this.env }),
				sourceId: source.id,
				...(input.expectedPackageScope !== undefined
					? { expectedPackageScope: input.expectedPackageScope }
					: {}),
			})
			return {
				commit: input.commit,
				ok: checks.ok,
				results: checks.results,
			}
		} finally {
			await runner.discard(cloned.stagingKey)
			if (!runner.isolated) await this.clearCheckStep()
		}
	}

	/** True only when the note is known to be absent; the note write is a force push. */
	private async publishGitNoteMissing(source: EntitySourceRow, commit: string) {
		try {
			const existing = await readPublishGitNoteFromArtifactsRepo({
				env: this.env,
				repoId: source.repo_id,
				commitOid: commit,
			})
			return !existing.found
		} catch (error) {
			console.warn('publish_git_note read failed', {
				scope: 'repo.publish-git-note-read',
				sourceId: source.id,
				commit,
				error: getErrorMessage(error),
			})
			return false
		}
	}

	private async attachExternalPublishGitNote(note: {
		source: EntitySourceRow
		commit: string
		sessionId: string
		previousPublishedCommit: string | null
		checks: KodyPublishGitNoteChecks | null
	}) {
		const { source } = note
		try {
			const sourceRepo = await withDeadline(
				{
					label: 'artifacts.source_repo',
					timeoutMs: outboundTimeoutMs.artifacts,
				},
				() => resolveArtifactSourceRepo(this.env, source.repo_id),
			)
			const sourceWriteAccess = await ensureArtifactRepoRemote({
				repo: sourceRepo,
				scope: 'write',
				pendingReconcile: buildPendingExternalReconcile(
					this.env.APP_DB,
					source,
				),
			})
			// Fresh workspace: the clone lived in a throwaway isolate.
			const noteWorkspace = createEphemeralGitWorkspace()
			await attachPublishGitNoteBestEffort({
				filesystem: noteWorkspace.filesystem,
				dir: noteWorkspace.dir,
				commitOid: note.commit,
				remote: sourceWriteAccess.remote,
				token: sourceWriteAccess.token,
				remoteName: 'origin',
				note: buildPublishGitNote({
					publishedBy: 'external_push',
					source,
					commit: note.commit,
					sessionId: note.sessionId,
					previousPublishedCommit: note.previousPublishedCommit,
					checks: note.checks,
				}),
				scope: 'repo.publishFromExternalRef.publish-git-note',
			})
		} catch (error) {
			Sentry.captureException(error, {
				tags: {
					scope: 'repo.publishFromExternalRef.publish-git-note-setup',
				},
				extra: {
					sourceId: source.id,
					commit: note.commit,
				},
			})
			console.warn('publish_git_note setup failed', {
				scope: 'repo.publishFromExternalRef.publish-git-note-setup',
				sourceId: source.id,
				commit: note.commit,
				error: getErrorMessage(error),
			})
		}
	}

	async publishFromExternalRef(
		input: RepoExternalRefPublishInput,
	): Promise<RepoExternalPublishResult> {
		return await this.withPackageMergeLock(
			async () => await this.publishFromExternalRefUnlocked(input),
		)
	}

	private async assertTransferWriteAllowed(source: EntitySourceRow) {
		const blocked = await hasTransferWriteBlock({
			db: this.env.APP_DB,
			sourceId: source.id,
			repoId: source.repo_id,
			publishedCommit: source.published_commit,
			readHead: () =>
				withDeadline(
					{
						label: 'artifacts.source_head',
						timeoutMs: outboundTimeoutMs.artifacts,
					},
					() => resolveArtifactSourceHead(this.env, source.repo_id),
				),
		})
		if (blocked) throw new Error(transferBranchLagMessage)
	}

	private async publishFromExternalRefUnlocked(
		input: RepoExternalRefPublishInput &
			Pick<Parameters<typeof publishExternalRefSource>[0], 'onChecksStatus'>,
	): Promise<RepoExternalPublishResult> {
		const source = await getEntitySourceById(this.env.APP_DB, input.sourceId)
		if (!source || source.user_id !== input.userId) {
			throw new McpCallerError('Repo source was not found for this user.')
		}
		await this.assertTransferWriteAllowed(source)
		const phaseTimings: PublishPhaseTimings = {}
		// Clone, checks, credential scans, and finalize each run on a fresh
		// throwaway isolate over one staged tree; this Durable Object only
		// coordinates (kody-hq/kody#4078).
		const runner = this.publishWorkRunner(Boolean(input.uploadedBuildId))
		const recordCheckStep = this.checkStepRecorder()
		let stagingKey: string | null = null
		try {
			const cloned = await runner.cloneExternalRef({
				userId: input.userId,
				source,
				commit: input.newCommit,
				...(input.uploadedBuildId
					? { uploadedBuildId: input.uploadedBuildId }
					: {}),
				...(input.branch ? { branch: input.branch } : {}),
				expectedHead: input.expectedHead,
				previousCommit: source.published_commit,
			})
			stagingKey = cloned.stagingKey
			Object.assign(phaseTimings, cloned.phaseTimings)
			const runId = crypto.randomUUID()
			const work = bindPublishHeavyWork({
				build: input.build,
				runner,
				stagingKey: cloned.stagingKey,
				userId: input.userId,
			})
			const publishResult = await publishExternalRefSource({
				env: this.env,
				sourceId: source.id,
				userId: input.userId,
				newCommit: input.newCommit,
				expectedPublishedCommit: input.expectedPublishedCommit,
				runId,
				isFastForward: async ({ previousCommit }) => {
					// Ancestry was settled in the clone isolate against the published
					// commit read before cloning.
					if (
						previousCommit !== source.published_commit ||
						cloned.isFastForward === null
					) {
						throw new Error(buildPublishedCommitMovedDuringPublishMessage())
					}
					return cloned.isFastForward
				},
				allowForce: input.allowForce,
				destructiveOverwriteConfirmed: input.destructiveOverwriteConfirmed,
				work,
				baseUrl: input.baseUrl ?? getAppBaseUrl({ env: this.env }),
				rebuildPackageArtifacts: input.rebuildPackageArtifacts ?? true,
				expectedPackageScope: input.expectedPackageScope,
				protectedMainMerge: input.protectedMainMerge,
				credentialNeedsApproved: input.credentialNeedsApproved,
				refuseCredentialNeedsApproval: input.refuseCredentialNeedsApproval,
				requirePackageDocs: input.requirePackageDocs,

				enforceAppCapabilities: input.enforceAppCapabilities,
				requestedByUserId: input.requestedByUserId,
				publisherRequest: input.publisherRequest ?? null,
				phaseTimings,
				onCheckStep: recordCheckStep,
				onChecksStatus: input.build
					? async (status) => {
							await input.onChecksStatus?.(status)
							if (status === 'passed' && input.build) {
								const { buildCheckReporter } =
									await import('#worker/run-records/build-progress.ts')
								await buildCheckReporter(
									this.env,
									input.userId,
									input.build,
								).publish()
							}
						}
					: input.onChecksStatus,
				...(input.deferBundleCheckToRebuild
					? { deferBundleCheckToRebuild: true }
					: {}),
				assetsDigest: input.assetsDigest,
				publisherAssets: input.publisherAssets,
				reconciledPush: input.reconciledPush,
				...(input.uploadedBuildId
					? { uploadedBuildId: input.uploadedBuildId }
					: {}),
				...(input.resumeFinalize ? { resumeFinalize: true } : {}),
				...(input.beforeFinalize
					? { beforeFinalize: input.beforeFinalize }
					: {}),
			})
			if (publishResult.status === 'already_published') {
				if (publishResult.assets_promoted) return publishResult
				// D1 stays a no-op (overlapping inline + durable escalation). The
				// snapshot is rewritten only when missing or stale for this tip.
				let forceArtifactRebuild = false
				try {
					if (publishResult.published_commit) {
						;({ forceArtifactRebuild } =
							await work.refreshAlreadyPublishedSnapshot({
								source,
								publishedCommit: publishResult.published_commit,
							}))
					}
				} catch (error) {
					Sentry.captureException(error, {
						tags: {
							scope:
								'repo.publishFromExternalRef.refresh-already-published-snapshot',
						},
						extra: {
							sourceId: source.id,
							commit: input.newCommit,
						},
					})
					console.warn('already_published snapshot refresh failed', {
						scope:
							'repo.publishFromExternalRef.refresh-already-published-snapshot',
						sourceId: source.id,
						commit: input.newCommit,
						error: getErrorMessage(error),
					})
					throw error
				}
				// checks_rerun means this request finished the live tip's finalize.
				// An interrupted publish never attached its note; a stale-checker
				// rerun already has one, which must not be overwritten.
				if (
					publishResult.checks_rerun &&
					publishResult.published_commit &&
					(await this.publishGitNoteMissing(
						source,
						publishResult.published_commit,
					))
				) {
					await this.attachExternalPublishGitNote({
						source,
						commit: publishResult.published_commit,
						sessionId: input.sessionId,
						previousPublishedCommit: null,
						checks: {
							runId,
							treeHash: null,
							checkedAt: new Date().toISOString(),
							ok: true,
							results: [],
						},
					})
				}
				return attachPublishPhaseTimings(
					{
						...publishResult,
						force_artifact_rebuild: forceArtifactRebuild,
					},
					phaseTimings,
				)
			} else if (publishResult.status === 'published') {
				await this.attachExternalPublishGitNote({
					source,
					commit: input.newCommit,
					sessionId: input.sessionId,
					previousPublishedCommit: publishResult.previous_commit,
					checks: {
						runId,
						treeHash: null,
						checkedAt: new Date().toISOString(),
						ok: true,
						results: publishResult.checks.map((entry) => ({
							kind: entry.kind,
							ok: entry.ok,
							message: entry.message,
						})),
					},
				})
			}
			return attachPublishPhaseTimings(publishResult, phaseTimings)
		} finally {
			if (stagingKey) await runner.discard(stagingKey)
			await this.clearCheckStep()
		}
	}

	async mergePackageRequest(
		input: PackageMergeEngineInput & { enforceAppCapabilities?: false },
	): Promise<PackageMergeRequestResult> {
		return await this.withPackageMergeLock(async () => {
			const activity = {
				id: input.requestId,
				packageId: input.packageId,
				ownerUserId: input.ownerUserId,
				headCommit: input.expectedHeadCommit,
			}
			const finishMerge = await startMergeRequestActivity(this.env.APP_DB, {
				...activity,
				column: 'merge_activity',
			})
			let finishChecks:
				| Awaited<ReturnType<typeof startMergeRequestActivity>>
				| undefined
			try {
				return await runPackageMergeEngine({
					env: this.env,
					request: input,
					publish: async ({ commit, branch, beforeFinalize }) =>
						await this.publishFromExternalRefUnlocked({
							sessionId: input.sessionId,
							sourceId: input.sourceId,
							userId: input.ownerUserId as OwnerId,
							newCommit: commit,
							branch,
							expectedHead: commit,
							protectedMainMerge: input.protectedMainMerge,
							credentialNeedsApproved: true,
							enforceAppCapabilities: input.enforceAppCapabilities,
							requestedByUserId: input.mergerUserId,
							beforeFinalize,
							onChecksStatus: async (status) => {
								if (status === 'running') {
									finishChecks = await startMergeRequestActivity(
										this.env.APP_DB,
										{
											...activity,
											column: 'merge_check_activity',
											baseCommit: input.expectedBaseCommit,
										},
									)
								} else {
									await finishChecks?.(status)
									finishChecks = undefined
								}
							},
						}),
				})
			} finally {
				await Promise.all([finishMerge(), finishChecks?.()])
			}
		})
	}

	async promotePackagePreview(
		input: PreviewPromotionRequest,
	): Promise<PreviewPromotionReply> {
		const [{ runPreviewPromotion }, { ApiError }] = await Promise.all([
			import('#worker/package-previews/promote.ts'),
			import('#worker/open-api/errors.ts'),
		])
		return await this.withPackageMergeLock(async () => {
			try {
				return await runPreviewPromotion(
					{ ...input, env: this.env },
					async (publication) =>
						await this.publishFromExternalRefUnlocked({
							sessionId: input.sourceId,
							sourceId: input.sourceId,
							userId: input.orgId as OwnerId,
							newCommit: publication.commit,
							branch: publication.resume ? 'main' : publication.branch,
							expectedHead: publication.commit,
							requestedByUserId: input.actorId,
							resumeFinalize: publication.resume,
							refuseCredentialNeedsApproval: true,
							beforeFinalize: publication.beforeFinalize,
						}),
				)
			} catch (error) {
				if (error instanceof ApiError)
					return { status: 'refused', message: error.message }
				throw error
			}
		})
	}

	async deleteMergeRequestBranch(input: {
		sourceId: string
		ownerUserId: string
		branch: string
	}): Promise<void> {
		await this.withPackageMergeLock(
			async () => await deletePackageSourceBranch({ env: this.env, ...input }),
		)
	}
}

export const RepoSession = Sentry.instrumentDurableObjectWithSentry(
	(env: Env) => buildSentryOptions(env),
	RepoSessionBase,
)

function artifactBuildCheckTargetFailure(
	target: IsolatedArtifactRebuildTargetResult['target'],
	error: unknown,
): IsolatedArtifactRebuildTargetResult {
	return {
		ok: false,
		message: artifactBuildFailureMessage(getErrorMessage(error), 'check'),
		...(isUserCodeError(error) ? { callerFailure: true } : {}),
		target,
	}
}
