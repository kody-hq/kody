// effect-edge: Cloudflare Durable Object RPC methods and callbacks must return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Result from 'effect/Result'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import type { createGit } from '@cloudflare/shell/git'
import {
	runIsolatedModuleArtifactRebuild,
	type IsolatedModuleArtifactRebuildOutcome,
	type IsolatedModuleArtifactRebuildRequest,
} from '#worker/package-invocations/module-artifacts.ts'
import { repoSessionState } from './repo-session-state.ts'
import { assertProfileCanPublishImports } from '#worker/profiles/publish-imports.ts'
import {
	runIsolatedLocalExecutePackageGraphBuild,
	type IsolatedLocalExecutePackageGraphOutcome,
	type IsolatedLocalExecutePackageGraphRequest,
} from '#worker/package-runtime/isolated-local-execute-package-graph.ts'
import {
	runIsolatedExecuteBundleBuild,
	type IsolatedExecuteBundleOutcome,
	type IsolatedExecuteBundleRequest,
} from '#worker/package-runtime/isolated-execute-bundle.ts'
import {
	runIsolatedCredentialStampFleetPackage,
	type IsolatedCredentialStampFleetPackageRequest,
	type IsolatedCredentialStampFleetPackageResult,
} from '#worker/credentials/credential-stamp-fleet.ts'
import type { PersistUploadedPublishBuildResult } from '#worker/publish-offload/types.ts'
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
	getEntitySourceById,
	markEntitySourcePendingExternalReconcile,
	updateEntitySource,
} from './entity-sources.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	createPackagePublishLockedError,
	loadLockedSavedPackage,
} from '#worker/package-registry/package-publish-lock.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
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
} from '#worker/package-runtime/published-bundle-artifact-persist.ts'
import {
	deletePublishedSourceSnapshot,
	hasPublishedRuntimeArtifacts,
	loadPublishedSourceManifestSnapshot,
	loadPublishedSourceSnapshot,
	writePublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { planRepoSessionContentEdits } from './plan-repo-session-content-edits.ts'
import { searchRepoWorkspace } from './repo-session-search.ts'
import { repoSessionRpc as createRepoSessionRpc } from './repo-session-rpc.ts'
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
import {
	planCredentialTreeScan,
	scanCredentialTreeChunkModules,
} from './credential-pattern-check.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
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
} from './isolated-artifact-rebuild.ts'
import {
	isolatedCheckStagingKeyBelongsToUser,
	type IsolatedCheckPhaseOutcome,
	type IsolatedCheckPhaseRequest,
} from './isolated-check-phases.ts'
import {
	artifactBuildFailureMessage,
	isRepoCheckStep,
	type LinkedPublishArtifactSizes,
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
import { classifyExternalPublishCloneError } from './requested-commit-error.ts'
import {
	buildArtifactsHeadChangedBeforePublishMessage,
	buildPublishedCommitMovedDuringPublishMessage,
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
	attachPublishGitNoteBestEffort,
	buildPublishGitNote,
	readPublishGitNoteFromArtifactsRepo,
	type KodyPublishGitNoteChecks,
} from './publish-git-notes.ts'
import { createIsomorphicGitFs } from './isomorphic-git-fs.ts'
import { loadIsomorphicGit, type IsomorphicGit } from './isomorphic-git-lazy.ts'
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

const repoSessionWorkspacePrefix = '/session'
const lastCheckStatusStorageKey = 'repo-session:last-check-status'
const lastCheckStepStorageKey = 'repo-session:last-check-step'
const linkedPublishSizesStorageKey = 'repo-session:linked-publish-sizes'
const lastPublishStorageKey = 'repo-session:last-publish'

type RepoSessionPublishInput = {
	sessionId: string
	userId: OwnerId
	force?: boolean
	destructiveOverwriteConfirmed?: boolean
	privateVisibilityChangeConfirmed?: boolean
	rebuildPackageArtifacts?: boolean
	expectedPackageScope?: string
	commitMessage?: string
	allowLockedPublish?: boolean
	credentialNeedsApproved?: boolean
	requestedByUserId?: string | null
	promotePublished?: boolean
	/** Refuse unless the session still holds exactly this commit. */
	expectedHeadCommit?: string
	/** The publishing request; a profile-bound one must reach every import. */
	publisherRequest?: RequestContext | null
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
	'Session scratch no longer counts toward storage; the catalog row is retained for 14 days (repoDiscardSession removes it sooner).'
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
	return Clock.currentTimeMillis.pipe(
		Effect.map((now) => new Date(now).toISOString()),
	)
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

const retryRepoLookup = Effect.fn('repo-session-do.retryRepoLookup')(function* <
	T,
	E,
>(read: () => Effect.Effect<T | null, E>, delaysMs: ReadonlyArray<number>) {
	let result = yield* read()
	if (result != null) return result
	for (const delayMs of delaysMs) {
		yield* Effect.sleep(delayMs)
		result = yield* read()
		if (result != null) return result
	}
	return null
})

export function readWithRetry<T>(
	read: () => Promise<T | null>,
	delaysMs: ReadonlyArray<number> = repoLookupRetryDelaysMs,
) {
	return retryRepoLookup(
		() =>
			outbound('RepoSession.readWithRetry', read, {
				timeout: Number.POSITIVE_INFINITY,
			}).pipe(Effect.mapError(outboundCause)),
		delaysMs,
	)
}

function readRepoSessionWithRetry(
	env: Env,
	input: { userId: OwnerId; sessionId: string },
) {
	return retryRepoLookup(
		() => getRepoSessionById(env, input),
		repoLookupRetryDelaysMs,
	)
}

function readEntitySourceWithRetry(db: D1Database, sourceId: string) {
	return retryRepoLookup(
		() =>
			legacy('getEntitySourceById', () => getEntitySourceById(db, sourceId)),
		repoLookupRetryDelaysMs,
	)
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

function buildPublishedSessionExpiresAt() {
	return Clock.currentTimeMillis.pipe(
		Effect.map((now) =>
			new Date(now + publishedSessionRetentionMs).toISOString(),
		),
	)
}

function buildPendingExternalReconcile(
	db: D1Database,
	source: EntitySourceRow,
) {
	if (source.entity_kind !== 'package') return undefined
	return { db, source }
}

function resolveLiveSourceHeadCommit(env: Env, source: EntitySourceRow) {
	return legacy('resolveArtifactSourceHead', () =>
		resolveArtifactSourceHead(env, source.repo_id),
	).pipe(Effect.map((head) => head.commit))
}

function ensureArtifactRepoRemote(input: {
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
	return Effect.gen(function* () {
		const info = yield* repoSessionIo('ArtifactSourceRepo.info', () =>
			input.repo.info(),
		)
		if (!info?.remote) {
			return yield* Effect.fail(
				new Error('Artifact repo remote URL is unavailable.'),
			)
		}
		const tokenTtlSeconds = 3600
		const scope = input.scope ?? 'write'
		const token = yield* repoSessionIo('ArtifactSourceRepo.createToken', () =>
			input.repo.createToken(scope, tokenTtlSeconds),
		)
		const pendingReconcile = input.pendingReconcile
		if (scope === 'write' && pendingReconcile) {
			const now = yield* Clock.currentTimeMillis
			yield* legacy('markEntitySourcePendingExternalReconcile', () =>
				markEntitySourcePendingExternalReconcile(pendingReconcile.db, {
					id: pendingReconcile.source.id,
					userId: pendingReconcile.source.user_id,
					tokenExpiresAt: new Date(now + tokenTtlSeconds * 1000).toISOString(),
				}),
			)
		}
		return {
			remote: info.remote,
			token: token.plaintext,
		}
	})
}

function buildGitCloneAuth(input: { remote: string; token: string }) {
	return {
		url: input.remote,
		...buildArtifactsGitAuth({ token: input.token }),
	}
}

const repoSessionIo = <A>(operation: string, work: () => PromiseLike<A>) =>
	outbound(operation, work, { timeout: Number.POSITIVE_INFINITY }).pipe(
		Effect.mapError(outboundCause),
	)

class RepoSessionBase extends DurableObject<Env> {
	private packageServingUpdateQueue?: PackageServingUpdateQueue

	updatePackageServing(update: PackageServingUpdate) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const { PackageServingUpdateQueue } = yield* outbound(
					'loadPackageServingUpdateQueue',
					() => import('./package-serving-update.ts'),
					{ timeout: Number.POSITIVE_INFINITY },
				).pipe(Effect.mapError(outboundCause))
				this.packageServingUpdateQueue ??= new PackageServingUpdateQueue()
				return yield* this.packageServingUpdateQueue.run(this.env, update)
			}),
		)
	}

	readonly workspace = new Workspace({
		sql: this.ctx.storage.sql,
		name: () => buildRepoSessionWorkspaceName(this.ctx.id.toString()),
		r2: this.env.REPO_SESSION_BLOBS,
	})

	readonly fileSystem = new WorkspaceFileSystem(this.workspace)

	readonly rawGitFileSystem = createIsomorphicGitFs(this.fileSystem)

	readonly state = createWorkspaceStateBackend(this.workspace)

	private gitApi: ReturnType<CreateGit> | null = null

	private ensureGit() {
		return Effect.gen({ self: this }, function* () {
			if (!this.gitApi) {
				const { createGit: createShellGit } = yield* legacy(
					'loadIsomorphicGit',
					() => loadIsomorphicGit(),
				)
				this.gitApi = createShellGit(
					this.fileSystem,
					repoSessionWorkspacePrefix,
				)
			}
			return this.gitApi
		})
	}

	private initializedSessionId: string | null = null

	/**
	 * Clone an Artifacts remote with brief retries for transient HTTP 5xx /
	 * 429 and isomorphic-git packfile corruption (KODY-CLOUDFLARE-55). Retries
	 * always reset the DO workspace so a partial unpack cannot poison the next
	 * attempt. Callers that already expect a clean tree (openSession / publish)
	 * pass `resetBeforeFirstAttempt`.
	 */
	private cloneArtifactsRepoWithRetry(input: {
		remote: string
		token: string
		branch?: string | null
		resetBeforeFirstAttempt?: boolean
	}) {
		return Effect.suspend(() => {
			let attempt = 0
			return legacy('runArtifactsGitWithRetry', () =>
				runArtifactsGitWithRetry(() =>
					runEdge(
						Effect.gen({ self: this }, function* () {
							if (attempt > 0 || input.resetBeforeFirstAttempt) {
								yield* this.resetWorkspace()
							}
							attempt += 1
							yield* repoSessionIo('Workspace.mkdir', () =>
								this.workspace.mkdir(repoSessionWorkspacePrefix, {
									recursive: true,
								}),
							)
							const git = yield* this.ensureGit()
							yield* repoSessionIo('Git.clone', () =>
								git.clone({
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
								}),
							)
						}),
					),
				),
			).pipe(
				Effect.mapError((error) => {
					// Only wrap Artifacts-transient signatures (HTTP 5xx / packfile
					// corruption). Bare Cloudflare opaque internals must stay unwrapped
					// so repoOpenSession can still match and retry with a fresh
					// session id (KODY-CLOUDFLARE-4H).
					if (isTransientArtifactsGitError(error)) {
						return wrapArtifactsGitHttpError({
							operation: 'git clone',
							remote: input.remote,
							error,
						})
					}
					const message = getErrorMessage(error)
					if (isWorkspaceSqliteTooBigMessage(message)) {
						return new Error(
							buildWorkspaceSqliteTooBigCallerMessage('Repo session clone'),
							{ cause: error },
						)
					}
					return error
				}),
			)
		})
	}

	// In-memory cache for the active DO instance. This serves as the primary
	// fallback for follow-up RPC calls on the same sessionId so that even the
	// shortest replication lag between D1 writes and reads does not surface as
	// a spurious "Repo session was not found" error during scheduled runs.
	private readonly inMemorySessionState = new Map<
		string,
		CachedRepoSessionState
	>()

	getEstimatedBytes(): Promise<{ estimatedBytes: number }> {
		return runEdge(
			this.readEstimatedWorkspaceBytes().pipe(
				Effect.map((estimatedBytes) => ({ estimatedBytes })),
			),
		)
	}

	private readEstimatedWorkspaceBytes() {
		return Effect.gen({ self: this }, function* () {
			const r2Bytes = yield* measureRepoSessionWorkspaceBlobBytes({
				blobs: this.env.REPO_SESSION_BLOBS,
				durableObjectId: this.ctx.id.toString(),
			})
			return this.ctx.storage.sql.databaseSize + r2Bytes
		})
	}

	private refreshStoredEstimate(sessionId: string, userId: OwnerId): void {
		maybeRefreshStorageBucketEstimate({
			env: this.env,
			userId,
			storageId: repoSessionStorageBucketId(sessionId),
			readEstimatedBytes: () => runEdge(this.readEstimatedWorkspaceBytes()),
			waitUntil: (promise) => this.ctx.waitUntil(promise),
		})
	}

	private purgeWorkspaceBlobs() {
		return purgeRepoSessionWorkspaceBlobs({
			blobs: this.env.REPO_SESSION_BLOBS,
			durableObjectId: this.ctx.id.toString(),
		})
	}

	private deleteStorageInventory(sessionId: string, userId: OwnerId) {
		return legacy('deleteStorageBucketInventory', () =>
			deleteStorageBucketInventory({
				db: this.env.APP_DB,
				userId,
				storageId: repoSessionStorageBucketId(sessionId),
			}),
		)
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
	private releasePublishedSessionScratch(sessionId: string, userId: OwnerId) {
		return Effect.gen({ self: this }, function* () {
			yield* this.clearCachedSessionState(sessionId)
			// Best-effort; R2 prefix purge below is the safety net.
			yield* this.resetWorkspace().pipe(Effect.ignore)
			yield* this.purgeWorkspaceBlobs()
			yield* this.deleteStorageInventory(sessionId, userId)
			this.initializedSessionId = null
		}).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.warn(
						JSON.stringify({
							message: 'published session scratch release failed',
							sessionId,
							error: getErrorMessage(error),
						}),
					)
				}),
			),
		)
	}

	private readCachedSessionState(sessionId: string) {
		return Effect.gen({ self: this }, function* () {
			const inMemory = this.inMemorySessionState.get(sessionId)
			if (inMemory) {
				return inMemory
			}
			const persisted =
				(yield* repoSessionIo('RepoSession.storage.get.cachedSession', () =>
					this.ctx.storage.get<CachedRepoSessionState | null>(
						getCachedSessionStateStorageKey(sessionId),
					),
				)) ?? null
			if (persisted) {
				this.inMemorySessionState.set(sessionId, persisted)
			}
			return persisted
		})
	}

	private writeCachedSessionState(state: CachedRepoSessionState) {
		return Effect.gen({ self: this }, function* () {
			this.inMemorySessionState.set(state.sessionRow.id, state)
			yield* repoSessionIo('RepoSession.storage.put.cachedSession', () =>
				this.ctx.storage.put(
					getCachedSessionStateStorageKey(state.sessionRow.id),
					state,
				),
			)
		})
	}

	private clearCachedSessionState(sessionId: string) {
		return Effect.gen({ self: this }, function* () {
			this.inMemorySessionState.delete(sessionId)
			yield* repoSessionIo('RepoSession.storage.clear.cachedSession', () =>
				this.ctx.storage.put(getCachedSessionStateStorageKey(sessionId), null),
			)
		})
	}

	private touchRepoSession(sessionRow: RepoSessionRow) {
		return updateRepoSession(this.env, {
			id: sessionRow.id,
			userId: sessionRow.user_id,
		})
	}

	private getSessionState(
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
		return Effect.gen({ self: this }, function* () {
			const cachedState = yield* this.readCachedSessionState(sessionId)
			// Prefer fresh catalog reads so correctness-sensitive flows like
			// rebaseSession and publishSession always observe the latest
			// base_commit and published_commit. The cache is only a fallback for
			// when a catalog read genuinely cannot see a row immediately after
			// openSession inserted it; this keeps scheduled jobs from throwing
			// "Repo session was not found" while still letting concurrent
			// mutations through updateRepoSession / updateEntitySource drive
			// rebase and publish decisions.
			const sessionRow =
				(yield* readRepoSessionWithRetry(this.env, { userId, sessionId })) ??
				cachedState?.sessionRow ??
				null
			if (!sessionRow) {
				return yield* Effect.fail(
					new Error(buildRepoSessionNotFoundMessage(sessionId)),
				)
			}
			if (sessionRow.user_id !== userId) {
				return yield* Effect.fail(
					new Error(buildRepoSessionNotFoundForUserMessage(sessionId)),
				)
			}
			const allowedStatuses = options.allowedStatuses ?? ['active']
			if (!allowedStatuses.includes(sessionRow.status)) {
				return yield* Effect.fail(
					new Error(
						`Repo session "${sessionId}" is ${sessionRow.status}; open a new session before continuing.`,
					),
				)
			}
			const source =
				(yield* readEntitySourceWithRetry(
					this.env.APP_DB,
					sessionRow.source_id,
				)) ??
				(cachedState?.source?.id === sessionRow.source_id
					? cachedState.source
					: null)
			if (!source) {
				return yield* Effect.fail(
					new Error(`Source "${sessionRow.source_id}" was not found.`),
				)
			}
			yield* this.writeCachedSessionState({ sessionRow, source })
			const sourceRepo = yield* legacy('resolveArtifactSourceRepo', () =>
				resolveArtifactSourceRepo(this.env, source.repo_id),
			)
			const access = yield* ensureArtifactRepoRemote({
				repo: sourceRepo,
				scope: 'write',
				pendingReconcile: buildPendingExternalReconcile(
					this.env.APP_DB,
					source,
				),
			})
			// Catalog-only reads (getSessionInfo) skip clone so inspecting a
			// published session cannot rehydrate scratch publish already released.
			if (options.initialize !== false) {
				yield* this.initializeWorkspace({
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
		})
	}

	private ensureRemote(input: { name: string; url: string }) {
		return Effect.gen({ self: this }, function* () {
			const existing = yield* this.ensureGit().pipe(
				Effect.flatMap((git) =>
					repoSessionIo('Git.remote', () =>
						git.remote({
							dir: repoSessionWorkspacePrefix,
							list: true,
						}),
					),
				),
			)
			const remotes = Array.isArray(existing) ? existing : []
			const current = remotes.find((remote) => remote.remote === input.name)
			if (current?.url === input.url) {
				return
			}
			if (current) {
				yield* this.ensureGit().pipe(
					Effect.flatMap((git) =>
						repoSessionIo('Git.remote', () =>
							git.remote({
								dir: repoSessionWorkspacePrefix,
								remove: input.name,
							}),
						),
					),
				)
			}
			yield* this.ensureGit().pipe(
				Effect.flatMap((git) =>
					repoSessionIo('Git.remote', () =>
						git.remote({
							dir: repoSessionWorkspacePrefix,
							add: {
								name: input.name,
								url: input.url,
							},
						}),
					),
				),
			)
		})
	}

	private resetWorkspace() {
		return Effect.gen({ self: this }, function* () {
			const gitConfigPath = `${repoSessionWorkspacePrefix}/.git/config`
			for (let attempt = 0; attempt < 2; attempt += 1) {
				yield* repoSessionIo('Workspace.rm', () =>
					this.workspace.rm(repoSessionWorkspacePrefix, {
						force: true,
						recursive: true,
					}),
				)
				const [workspaceExists, gitConfigExists] = yield* Effect.all(
					[
						outbound(
							'Workspace.exists',
							() => this.workspace.exists(repoSessionWorkspacePrefix),
							{ timeout: Number.POSITIVE_INFINITY },
						),
						outbound(
							'Workspace.exists',
							() => this.workspace.exists(gitConfigPath),
							{ timeout: Number.POSITIVE_INFINITY },
						),
					],
					{ concurrency: 'unbounded' },
				)
				if (!workspaceExists && !gitConfigExists) {
					this.initializedSessionId = null
					return
				}
			}
			return yield* Effect.fail(
				new Error(
					`Failed to remove repo session workspace "${repoSessionWorkspacePrefix}" cleanly.`,
				),
			)
		})
	}

	private hasExpectedOriginRemote(expectedUrl: string) {
		return Effect.gen({ self: this }, function* () {
			const git = yield* this.ensureGit()
			const remotes = yield* outbound(
				'Git.remote.list',
				() =>
					git.remote({
						dir: repoSessionWorkspacePrefix,
						list: true,
					}),
				{ timeout: Number.POSITIVE_INFINITY },
			)
			if (!Array.isArray(remotes)) {
				return false
			}
			return remotes.some(
				(remote) => remote.remote === 'origin' && remote.url === expectedUrl,
			)
		}).pipe(Effect.orElseSucceed(() => false))
	}

	private readManifestFromWorkspace(
		manifestPath: string,
		expectedPackageScope?: string,
	) {
		return Effect.gen({ self: this }, function* () {
			const manifestContent = yield* repoSessionIo('Workspace.readFile', () =>
				this.workspace.readFile(
					resolveRepoWorkspacePath(manifestPath, repoSessionWorkspacePrefix),
				),
			)
			if (manifestContent == null) {
				return yield* Effect.fail(
					new Error(`Manifest "${manifestPath}" was not found.`),
				)
			}
			return parseAuthoredPackageJson({
				content: manifestContent,
				manifestPath,
				expectedPackageScope,
			})
		})
	}

	/** A history-replacing publish commits with no parents. */
	private headCommitReplacedHistory() {
		return Effect.gen({ self: this }, function* () {
			const [head] = yield* this.ensureGit().pipe(
				Effect.flatMap((git) =>
					repoSessionIo('Git.log', () =>
						git.log({
							dir: repoSessionWorkspacePrefix,
							depth: 1,
						}),
					),
				),
			)
			return Array.isArray(head?.parent) && head.parent.length === 0
		})
	}

	private getHeadCommit() {
		return Effect.gen({ self: this }, function* () {
			const log = yield* this.ensureGit().pipe(
				Effect.flatMap((git) =>
					repoSessionIo('Git.log', () =>
						git.log({
							dir: repoSessionWorkspacePrefix,
							depth: 1,
						}),
					),
				),
			)
			return log[0]?.oid ?? null
		})
	}

	/**
	 * Keep HEAD on the session branch. Publish pushes the session branch, so
	 * commits made while HEAD sat on another branch never reach the remote and
	 * the push confirm fails on every retry. Older rebases left HEAD on the
	 * source branch. HEAD is what checks ran on and what publish publishes, so
	 * the session branch moves to it.
	 */
	private attachHeadToSessionBranch(sessionBranch: string) {
		return Effect.gen({ self: this }, function* () {
			const { current } = yield* this.ensureGit().pipe(
				Effect.flatMap((git) =>
					repoSessionIo('Git.branch', () =>
						git.branch({ dir: repoSessionWorkspacePrefix }),
					),
				),
			)
			if (current === sessionBranch) return
			const { git } = yield* legacy('loadIsomorphicGit', () =>
				loadIsomorphicGit(),
			)
			const fs = this.rawGitFileSystem
			const dir = repoSessionWorkspacePrefix
			const head = yield* repoSessionIo('Git.resolveRef', () =>
				git.resolveRef({ fs, dir, ref: 'HEAD' }),
			)
			yield* repoSessionIo('Git.writeRef', () =>
				git.writeRef({
					fs,
					dir,
					ref: `refs/heads/${sessionBranch}`,
					value: head,
					force: true,
				}),
			)
			yield* repoSessionIo('Git.writeRef', () =>
				git.writeRef({
					fs,
					dir,
					ref: 'HEAD',
					value: `refs/heads/${sessionBranch}`,
					force: true,
					symbolic: true,
				}),
			)
			console.warn('repo session HEAD reattached to session branch', {
				scope: 'repo.session-branch-reattach',
				sessionBranch,
				previousBranch: current ?? null,
				head,
			})
		})
	}

	private commitIfDirty(
		message: string,
		options?: { replaceHistory?: boolean },
	) {
		return Effect.gen({ self: this }, function* () {
			const replaceHistory = options?.replaceHistory === true
			const statusEntries = yield* this.ensureGit().pipe(
				Effect.flatMap((git) =>
					repoSessionIo('Git.status', () =>
						git.status({
							dir: repoSessionWorkspacePrefix,
						}),
					),
				),
			)
			const hasChanges = statusEntries.some(
				(entry) => entry.status !== 'unmodified',
			)
			if (!hasChanges && !replaceHistory) {
				return yield* this.getHeadCommit()
			}
			yield* this.ensureGit().pipe(
				Effect.flatMap((git) =>
					repoSessionIo('Git.add', () =>
						git.add({
							dir: repoSessionWorkspacePrefix,
							filepath: '.',
						}),
					),
				),
			)
			if (replaceHistory) {
				const { git } = yield* legacy('loadIsomorphicGit', () =>
					loadIsomorphicGit(),
				)
				return yield* repoSessionIo('Git.commit', () =>
					git.commit({
						fs: this.rawGitFileSystem,
						dir: repoSessionWorkspacePrefix,
						message,
						author: sessionCommitAuthor,
						parent: [],
					}),
				)
			}
			const commit = yield* this.ensureGit().pipe(
				Effect.flatMap((git) =>
					repoSessionIo('Git.commit', () =>
						git.commit({
							dir: repoSessionWorkspacePrefix,
							message,
							author: sessionCommitAuthor,
						}),
					),
				),
			)
			return commit.oid
		})
	}

	/**
	 * Push the session branch to the source branch, then require the remote
	 * advertisement to show `expectedCommit` at that ref. Publish moves
	 * `published_commit` and releases session scratch right after this, so a
	 * push that "succeeds" without a durable ref update must fail here
	 * ({@link RemoteRefNotConfirmedError}) instead of stranding the commit.
	 */
	private pushBranchToRemoteRef(input: {
		branch: string
		remoteRef: string
		remote: string
		token: string
		expectedCommit: string
		force?: boolean
	}) {
		return Effect.gen({ self: this }, function* () {
			const auth = buildArtifactsGitAuth({ token: input.token })
			const { git, http } = yield* legacy('loadIsomorphicGit', () =>
				loadIsomorphicGit(),
			)
			const result = yield* repoSessionIo('Git.push', () =>
				git.push({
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
				}),
			)
			yield* legacy('confirmRemoteRefAtCommit', () =>
				confirmRemoteRefAtCommit({
					remote: input.remote,
					token: input.token,
					ref: input.remoteRef,
					commit: input.expectedCommit,
				}),
			)
			return result
		})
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

	private deleteRemoteBranch(input: { branch: string; token: string }) {
		return Effect.gen({ self: this }, function* () {
			const auth = buildArtifactsGitAuth({ token: input.token })
			const { git, http } = yield* legacy('loadIsomorphicGit', () =>
				loadIsomorphicGit(),
			)
			return yield* repoSessionIo('Git.push', () =>
				git.push({
					fs: this.rawGitFileSystem as RawGitPushInput['fs'],
					http,
					dir: repoSessionWorkspacePrefix,
					remote: 'origin',
					ref: input.branch,
					delete: true,
					onAuth() {
						return auth
					},
				}),
			)
		})
	}

	/**
	 * After a confirmed history-replace promote, drop every advertised
	 * `sessions/*` ref on this source repo so leftover source-sync (and other
	 * session) branches cannot keep prior objects reachable. Concurrent
	 * sessions are already stranded across the orphan root. Restorable KV
	 * backups are untouched.
	 */
	private deleteAdvertisedSessionBranches(input: {
		sessionBranch: string
		remote: string
		token: string
	}) {
		return Effect.gen({ self: this }, function* () {
			const branches = new Set<string>([input.sessionBranch])
			const refs = yield* legacy('listArtifactServerRefs', () =>
				listArtifactServerRefs({
					remote: input.remote,
					token: input.token,
					prefix: 'refs/heads/sessions/',
				}),
			).pipe(
				Effect.catch((error) =>
					Effect.sync(() => {
						console.warn(
							JSON.stringify({
								message: 'history-replace session ref list failed',
								sessionBranch: input.sessionBranch,
								error: getErrorMessage(error),
							}),
						)
						return []
					}),
				),
			)
			for (const entry of refs) {
				if (!isSessionBranchRef(entry.ref)) continue
				const branch = entry.ref.startsWith('refs/heads/')
					? entry.ref.slice('refs/heads/'.length)
					: entry.ref
				branches.add(branch)
			}
			for (const branch of branches) {
				yield* this.deleteRemoteBranch({
					branch,
					token: input.token,
				}).pipe(
					Effect.catch((error) =>
						Effect.sync(() => {
							console.warn(
								JSON.stringify({
									message: 'history-replace session branch delete failed',
									branch,
									error: getErrorMessage(error),
								}),
							)
						}),
					),
				)
			}
		})
	}

	private listWorkspaceFileEntries(
		root = repoSessionWorkspacePrefix,
	): Effect.Effect<Array<{ path: string }>, unknown> {
		return Effect.gen({ self: this }, function* (): Effect.fn.Return<
			Array<{ path: string }>,
			unknown
		> {
			const normalizedRoot = root.replace(/\/+$/, '')
			const entries = yield* repoSessionIo('Workspace.glob', () =>
				this.workspace.glob(`${normalizedRoot}/**/*`),
			)
			return entries
				.filter((entry) => entry.type === 'file')
				.filter((entry) => !entry.path.includes('/.git/'))
				.sort((left, right) => left.path.localeCompare(right.path))
				.map((entry) => ({ path: entry.path }))
		})
	}

	private collectWorkspaceFiles(
		root = repoSessionWorkspacePrefix,
	): Effect.Effect<Record<string, string>, unknown> {
		return Effect.gen({ self: this }, function* (): Effect.fn.Return<
			Record<string, string>,
			unknown
		> {
			const snapshot = yield* this.collectWorkspacePublishSnapshot(root)
			return snapshot.files
		})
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
	private collectWorkspacePublishSnapshot(
		root = repoSessionWorkspacePrefix,
		options: { kodyIgnoreSourceRoot?: string } = {},
	): Effect.Effect<
		{
			files: Record<string, string>
			kodyIgnoredPaths: Array<string>
			treeHash: string
		},
		unknown
	> {
		return Effect.gen({ self: this }, function* (): Effect.fn.Return<
			{
				files: Record<string, string>
				kodyIgnoredPaths: Array<string>
				treeHash: string
			},
			unknown
		> {
			const entries = yield* this.listWorkspaceFileEntries(root)
			const rootPrefix = `${root.replace(/\/+$/, '')}/`
			const ignoredPath =
				options.kodyIgnoreSourceRoot === undefined
					? null
					: createSourceRootKodyIgnoreMatcher({
							ignoreFileContent: yield* repoSessionIo(
								'Workspace.readFile',
								() =>
									this.workspace.readFile(
										`${rootPrefix}${kodyIgnoreFilePath(options.kodyIgnoreSourceRoot)}`,
									),
							),
							sourceRoot: options.kodyIgnoreSourceRoot,
						})
			const files: Record<string, string> = {}
			const kodyIgnoredPaths: Array<string> = []
			const chunks: Array<string> = []
			for (const entry of entries) {
				// Raw bytes — UTF-8 `readFile` replaces invalid sequences with
				// U+FFFD (PNG `0x89` → `0xFD`), which then poisons `/_assets`.
				const bytes = yield* repoSessionIo('Workspace.readFileBytes', () =>
					this.workspace.readFileBytes(entry.path),
				)
				// Treat an unreadable file as a hard failure so the caller aborts
				// and triggers rollback instead of persisting a KV snapshot that
				// is silently missing files. A null read here usually means the
				// file was unlinked between glob and read, which means the tree
				// we are about to publish is not the tree we scanned.
				if (bytes == null) {
					return yield* Effect.fail(
						new Error(
							`Failed to read repo session file "${entry.path}" while collecting workspace snapshot.`,
						),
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
			const digest = yield* repoSessionIo('crypto.subtle.digest', () =>
				crypto.subtle.digest('SHA-256', data),
			)
			const treeHash = [...new Uint8Array(digest)]
				.map((byte) => byte.toString(16).padStart(2, '0'))
				.join('')
			return { files, kodyIgnoredPaths, treeHash }
		})
	}

	/**
	 * Session snapshot for the publish work runner: the full-tree hash plus
	 * the `.kodyignore`-filtered tree every staged step reads. Checks apply
	 * `.kodyignore` to package and plain-repo sources alike.
	 */
	private collectWorkspacePublishWorkTree(source: EntitySourceRow) {
		return Effect.gen({ self: this }, function* () {
			const snapshot = yield* this.collectWorkspacePublishSnapshot(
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
		})
	}

	private computeTreeHash(root = repoSessionWorkspacePrefix) {
		return Effect.gen({ self: this }, function* () {
			const entries = yield* this.listWorkspaceFileEntries(root)
			const rootPrefix = `${root.replace(/\/+$/, '')}/`
			const chunks: Array<string> = []
			for (const entry of entries) {
				const bytes = yield* repoSessionIo('Workspace.readFileBytes', () =>
					this.workspace.readFileBytes(entry.path),
				)
				const relativePath = entry.path.startsWith(rootPrefix)
					? entry.path.slice(rootPrefix.length)
					: entry.path
				const content =
					bytes == null ? '' : bytesToSnapshotString(bytes, relativePath)
				chunks.push(`${entry.path}\n${content}\n`)
			}
			const data = new TextEncoder().encode(chunks.join(''))
			const digest = yield* repoSessionIo('crypto.subtle.digest', () =>
				crypto.subtle.digest('SHA-256', data),
			)
			return [...new Uint8Array(digest)]
				.map((byte) => byte.toString(16).padStart(2, '0'))
				.join('')
		})
	}

	private writeCheckStatus(status: RepoSessionCheckStatus) {
		return repoSessionIo('RepoSession.storage.put.checkStatus', () =>
			this.ctx.storage.put(lastCheckStatusStorageKey, status),
		)
	}

	private readCheckStatus() {
		return repoSessionIo('RepoSession.storage.get.checkStatus', () =>
			this.ctx.storage.get<RepoSessionCheckStatus>(lastCheckStatusStorageKey),
		).pipe(
			Effect.map(
				(status) =>
					status ?? {
						runId: null,
						treeHash: null,
						checkedAt: null,
						ok: null,
						results: null,
					},
			),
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

	private attachSourcePublishGitNote(input: {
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
		return Effect.suspend(() =>
			attachPublishGitNoteBestEffort({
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
			}),
		)
	}

	private resolvePublishSource(input: {
		sessionId?: string
		sourceId?: string
		userId: OwnerId
	}) {
		return Effect.gen({ self: this }, function* () {
			if (input.sessionId) {
				// Catalog first without clone. Published sessions must not
				// rehydrate scratch after publish released storage inventory;
				// active sessions still need the workspace for pre-publish
				// manifest / rebuild fallbacks when no published snapshot exists.
				const { source, sessionRow } = yield* this.getSessionState(
					input.sessionId,
					input.userId,
					{
						allowedStatuses: ['active', 'published'],
						initialize: false,
					},
				)
				if (sessionRow.status === 'active') {
					yield* this.getSessionState(input.sessionId, input.userId, {
						allowedStatuses: ['active'],
					})
				}
				return source
			}
			const { sourceId } = input
			if (!sourceId) {
				return yield* Effect.fail(
					new Error('A sessionId or sourceId is required.'),
				)
			}
			const source = yield* legacy('getEntitySourceById', () =>
				getEntitySourceById(this.env.APP_DB, sourceId),
			)
			if (!source || source.user_id !== input.userId) {
				return yield* Effect.fail(
					new Error('Repo source was not found for this user.'),
				)
			}
			return source
		})
	}

	private listPackageArtifactTargetsForSource(source: EntitySourceRow) {
		return Effect.gen({ self: this }, function* () {
			if (source.entity_kind !== 'package') return []
			const manifest =
				yield* this.readPackageManifestForPublishedArtifacts(source)
			return collectPublishedPackageArtifactTargets(
				manifest as Parameters<
					typeof collectPublishedPackageArtifactTargets
				>[0],
			)
		})
	}

	/**
	 * External publish (KODY-CLOUDFLARE-57) clones into ephemeral FS and never
	 * populates the session Durable Object workspace. The long-lived
	 * `external-publish-${sourceId}` DO can still hold a leftover workspace
	 * from an older clone or initialize(), so listing and staging must prefer
	 * the published source snapshot written from that in-memory clone.
	 */
	private readPackageManifestForPublishedArtifacts(source: EntitySourceRow) {
		return Effect.gen({ self: this }, function* () {
			const manifestSnapshot = yield* legacy(
				'loadPublishedSourceManifestSnapshot',
				() =>
					loadPublishedSourceManifestSnapshot({
						env: this.env,
						userId: source.user_id,
						source,
					}),
			)
			if (typeof manifestSnapshot?.manifestContent === 'string') {
				return parseAuthoredPackageJson({
					content: manifestSnapshot.manifestContent,
					manifestPath: source.manifest_path,
				})
			}
			const snapshot = yield* legacy('loadPublishedSourceSnapshot', () =>
				loadPublishedSourceSnapshot({
					env: this.env,
					userId: source.user_id,
					source,
				}),
			)
			const snapshotContent = snapshot?.files[source.manifest_path]
			if (typeof snapshotContent === 'string') {
				return parseAuthoredPackageJson({
					content: snapshotContent,
					manifestPath: source.manifest_path,
				})
			}
			const workspaceContent = yield* repoSessionIo('Workspace.readFile', () =>
				this.workspace.readFile(
					resolveRepoWorkspacePath(
						source.manifest_path,
						repoSessionWorkspacePrefix,
					),
				),
			)
			if (typeof workspaceContent === 'string') {
				return parseAuthoredPackageJson({
					content: workspaceContent,
					manifestPath: source.manifest_path,
				})
			}
			return yield* Effect.fail(
				new Error(`Manifest "${source.manifest_path}" was not found.`),
			)
		})
	}

	private assertPublishedCommitUnchanged(input: {
		source: EntitySourceRow
		publishedCommit: string
	}) {
		const currentCommit = input.source.published_commit?.trim() || null
		if (currentCommit === input.publishedCommit) return Effect.void
		return Effect.fail(
			new Error(
				`Published commit changed from "${input.publishedCommit}" to "${currentCommit ?? 'unpublished'}" during package artifact rebuild; retry this package.`,
			),
		)
	}

	/**
	 * Load source files for the requested published commit's immutable snapshot.
	 * Never stages the current source row's commit when the caller asked for a
	 * different one — that mislabels newer files under an older commit.
	 * Workspace fallback is only allowed when the source is still at that
	 * commit (re-checked after a snapshot miss).
	 */
	private collectSourceFilesForPublishedArtifactRebuild(
		source: EntitySourceRow,
		publishedCommit: string,
	) {
		return Effect.gen({ self: this }, function* () {
			const sourceAtPublishedCommit = {
				...source,
				published_commit: publishedCommit,
			}
			const snapshot = yield* legacy('loadPublishedSourceSnapshot', () =>
				loadPublishedSourceSnapshot({
					env: this.env,
					userId: source.user_id,
					source: sourceAtPublishedCommit,
				}),
			)
			if (
				snapshot &&
				typeof snapshot.files[source.manifest_path] === 'string'
			) {
				return snapshot.files
			}
			// Snapshot miss: only fall back to the session workspace when the
			// source is still published at the requested commit.
			const freshSource = yield* this.resolvePublishSource({
				sourceId: source.id,
				userId: source.user_id,
			})
			yield* this.assertPublishedCommitUnchanged({
				source: freshSource,
				publishedCommit,
			})
			const workspaceFiles = yield* this.collectWorkspaceFiles()
			if (typeof workspaceFiles[source.manifest_path] === 'string') {
				return workspaceFiles
			}
			return yield* Effect.fail(
				new Error(`Manifest "${source.manifest_path}" was not found.`),
			)
		})
	}

	initialize(input: {
		sessionId: string
		repoRemote: string
		repoToken: string
		sessionBranch?: string | null
	}): Promise<void> {
		return runEdge(this.initializeWorkspace(input))
	}

	private initializeWorkspace(
		input: Parameters<RepoSessionBase['initialize']>[0],
	) {
		return Effect.gen({ self: this }, function* () {
			if (this.initializedSessionId === input.sessionId) return
			const gitConfigPath = `${repoSessionWorkspacePrefix}/.git/config`
			const hasGitDir = yield* repoSessionIo('Workspace.exists', () =>
				this.workspace.exists(gitConfigPath),
			)
			if (hasGitDir) {
				const hasExpectedOrigin = yield* this.hasExpectedOriginRemote(
					input.repoRemote,
				)
				if (!hasExpectedOrigin) {
					yield* this.resetWorkspace()
				}
			}
			const hasCleanGitDir = yield* repoSessionIo('Workspace.exists', () =>
				this.workspace.exists(gitConfigPath),
			)
			if (!hasCleanGitDir) {
				yield* this.cloneArtifactsRepoWithRetry({
					remote: input.repoRemote,
					token: input.repoToken,
					branch: input.sessionBranch,
				})
			}
			this.initializedSessionId = input.sessionId
		})
	}

	/**
	 * Reject write-like targets that are existing directories before the shell
	 * throws raw `EISDIR`. Agents often pass a folder from `repoTree`
	 * (`src` instead of `src/index.ts`). KODY-A6.
	 */
	private assertWorkspaceEditTargetIsFile(input: {
		path: string
		kind: RepoSessionDirectoryTargetKind
	}) {
		return Effect.gen({ self: this }, function* () {
			const workspacePath = resolveRepoWorkspacePath(
				input.path,
				repoSessionWorkspacePrefix,
			)
			const stat = yield* repoSessionIo('Workspace.stat', () =>
				this.workspace.stat(workspacePath),
			)
			if (stat?.type === 'directory') {
				return yield* Effect.fail(
					new Error(
						buildRepoSessionDirectoryTargetMessage(input.kind, input.path),
					),
				)
			}
		})
	}

	private remapWorkspaceEisdirError(
		error: unknown,
		kind: RepoSessionDirectoryTargetKind,
		fallbackPath?: string,
	): unknown {
		const message = error instanceof Error ? error.message : String(error)
		if (!isRawWorkspaceEisdirMessage(message)) {
			return error
		}
		const extracted = externalPathFromRawWorkspaceEisdirMessage(
			message,
			repoSessionWorkspacePrefix,
		)
		const path = extracted ?? fallbackPath ?? 'file'
		return new Error(buildRepoSessionDirectoryTargetMessage(kind, path), {
			cause: error,
		})
	}

	private applyWorkspaceEdits(input: {
		edits: Array<RepoSessionEdit>
		dryRun?: boolean
		rollbackOnError?: boolean
	}): Effect.Effect<RepoSessionApplyEditsResult, unknown> {
		return Effect.gen({ self: this }, function* (): Effect.fn.Return<
			RepoSessionApplyEditsResult,
			unknown
		> {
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
				return contentEditConflictKeys.has(editConflictKey(path))
					? Effect.fail(
							new Error(
								`repo session edits cannot combine a delete/move touching "${path}" with a write/replace/writeJson edit for the same path in one call. Split them into separate repoEditFiles calls.`,
							),
						)
					: Effect.void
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
						return yield* Effect.fail(
							new Error('repo session delete edits require path.'),
						)
					}
					const workspacePath = resolveRepoWorkspacePath(
						path,
						repoSessionWorkspacePrefix,
					)
					yield* assertNoContentConflict(path)
					const exists = yield* repoSessionIo('Workspace.exists', () =>
						this.workspace.exists(workspacePath),
					)
					if (!exists) {
						return yield* Effect.fail(
							new Error(
								`repo session delete edit target "${path}" was not found.`,
							),
						)
					}
					yield* this.assertWorkspaceEditTargetIsFile({ path, kind: 'delete' })
					const currentContent =
						(yield* repoSessionIo('Workspace.readFile', () =>
							this.workspace.readFile(workspacePath),
						)) ?? ''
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
					return yield* Effect.fail(
						new Error('repo session move edits require path and to.'),
					)
				}
				if (fromPath === toPath) {
					return yield* Effect.fail(
						new Error(
							`repo session move edit source and destination are the same: "${fromPath}".`,
						),
					)
				}
				if (moveTargets.has(editConflictKey(toPath))) {
					return yield* Effect.fail(
						new Error(
							`repo session move edits cannot target the same destination twice: "${toPath}".`,
						),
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
				yield* assertNoContentConflict(fromPath)
				yield* assertNoContentConflict(toPath)
				const sourceExists = yield* repoSessionIo('Workspace.exists', () =>
					this.workspace.exists(sourceWorkspacePath),
				)
				if (!sourceExists) {
					return yield* Effect.fail(
						new Error(
							`repo session move edit source "${fromPath}" was not found.`,
						),
					)
				}
				yield* this.assertWorkspaceEditTargetIsFile({
					path: fromPath,
					kind: 'move',
				})
				const targetExists = yield* repoSessionIo('Workspace.exists', () =>
					this.workspace.exists(targetWorkspacePath),
				)
				if (targetExists) {
					return yield* Effect.fail(
						new Error(
							`repo session move edit destination "${toPath}" already exists.`,
						),
					)
				}
				const currentContent =
					(yield* repoSessionIo('Workspace.readFile', () =>
						this.workspace.readFile(sourceWorkspacePath),
					)) ?? ''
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
					yield* this.assertWorkspaceEditTargetIsFile({
						path,
						kind: edit.kind,
					})
				}
				// @cloudflare/shell planEdits reads every instruction against the
				// file at batch start, so same-path writes overwrite one another.
				// Plan through a staged overlay so sequential edits observe prior
				// results, matching applyUnifiedDiff and the batch contract.
				const instructions = yield* Effect.forEach(
					contentEdits,
					(edit) =>
						Effect.gen(function* () {
							const path = resolveRepoWorkspacePath(
								edit.path,
								repoSessionWorkspacePrefix,
							)
							switch (edit.kind) {
								case 'write':
									if (typeof edit.content !== 'string') {
										return yield* Effect.fail(
											new Error('repo session write edits require content.'),
										)
									}
									return {
										kind: 'write' as const,
										path,
										content: edit.content,
									}
								case 'replace':
									if (typeof edit.search !== 'string') {
										return yield* Effect.fail(
											new Error('repo session replace edits require search.'),
										)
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
										return yield* Effect.fail(
											new Error(
												'repo session writeJson edits require a value.',
											),
										)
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
					{ concurrency: 1 },
				)
				const plan = yield* planRepoSessionContentEdits(instructions, (path) =>
					runEdge(
						repoSessionIo('Workspace.readFile', () =>
							this.workspace.readFile(path),
						),
					),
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
						: ((yield* repoSessionIo('Workspace.readFile', () =>
								this.workspace.readFile(plannedEdit.path),
							)) ?? '')
					if (plannedEdit.changed) {
						const previousLineCount =
							measureRepoSourceFileLines(previousContent)
						const nextLineCount = measureRepoSourceFileLines(
							plannedEdit.content,
						)
						if (
							previousLineCount > maxRepoSourceFileDiffLines ||
							nextLineCount > maxRepoSourceFileDiffLines
						) {
							return yield* Effect.fail(
								new Error(
									buildRepoDiffTooLargeMessage({
										path: externalPath,
										lineCount: Math.max(previousLineCount, nextLineCount),
									}),
								),
							)
						}
						const byteLength = measureRepoSourceFileBytes(plannedEdit.content)
						if (byteLength > maxRepoSourceFileBytes) {
							return yield* Effect.fail(
								new Error(
									buildRepoLargeFileMessage({
										path: externalPath,
										byteLength,
									}),
								),
							)
						}
					}
					previousContentByPath.set(plannedEdit.path, plannedEdit.content)
				}
				const appliedPlan = yield* repoSessionIo(
					'WorkspaceState.applyEditPlan',
					() =>
						this.state.applyEditPlan(plan, {
							dryRun: input.dryRun,
							rollbackOnError: input.rollbackOnError,
						}),
				).pipe(
					Effect.mapError((error) => {
						// Defense in depth: remap any shell EFBIG that slipped past
						// preflight (or arrived wrapped in StateBatchOperationError).
						const message =
							error instanceof Error ? error.message : String(error)
						if (
							isRepoDiffTooLargeMessage(message) &&
							message.includes('EFBIG')
						) {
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
							return new Error(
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
											toExternalRepoPath(
												edit.path,
												repoSessionWorkspacePrefix,
											) === extractedPath,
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
							return this.remapWorkspaceEisdirError(error, kind, fallbackPath)
						}
						return error
					}),
				)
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
						yield* repoSessionIo('Workspace.rm', () =>
							this.workspace.rm(planned.workspacePath, { force: true }),
						)
						continue
					}
					yield* repoSessionIo('Workspace.writeFile', () =>
						this.workspace.writeFile(
							planned.targetWorkspacePath ?? planned.workspacePath,
							planned.content,
						),
					)
					yield* repoSessionIo('Workspace.rm', () =>
						this.workspace.rm(planned.workspacePath, { force: true }),
					)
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
		})
	}

	openSession(input: {
		sessionId: string
		sourceId: string
		userId: OwnerId
		baseUrl: string
		conversationId?: string | null
		sourceRoot?: string | null
		defaultBranch?: string | null
	}) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				let sessionRow = yield* getRepoSessionById(this.env, {
					userId: input.userId,
					sessionId: input.sessionId,
				})
				if (!sessionRow) {
					const source = yield* legacy('getEntitySourceById', () =>
						getEntitySourceById(this.env.APP_DB, input.sourceId),
					)
					if (!source) {
						return yield* Effect.fail(
							new Error(`Source "${input.sourceId}" was not found.`),
						)
					}
					if (source.user_id !== input.userId) {
						return yield* Effect.fail(
							new Error(
								`Source "${input.sourceId}" was not found for this user.`,
							),
						)
					}
					const baseCommit =
						source.entity_kind === 'repo'
							? yield* resolveLiveSourceHeadCommit(this.env, source)
							: source.published_commit
					if (!baseCommit) {
						return yield* Effect.fail(
							new Error(
								source.entity_kind === 'repo'
									? `Plain repo "${source.repo_id}" has no commits yet. Push an initial commit through the git lane before opening a session.`
									: `Source "${source.id}" has no published commit yet. Bootstrap the source repo before opening a repo session.`,
							),
						)
					}
					const sourceHead =
						source.entity_kind === 'package'
							? yield* assertPublishedPackageSourceRepoHead({
									env: this.env,
									source,
									operation: 'repoOpenSession',
									requirePublishedCommitHead: true,
								})
							: null
					const sourceRepo =
						sourceHead?.repo ??
						(yield* legacy('resolveArtifactSourceRepo', () =>
							resolveArtifactSourceRepo(this.env, source.repo_id),
						))
					const sourceAccess = yield* ensureArtifactRepoRemote({
						repo: sourceRepo,
						scope: 'write',
						pendingReconcile: buildPendingExternalReconcile(
							this.env.APP_DB,
							source,
						),
					})
					const sourceBranch =
						sourceHead?.defaultBranch ??
						input.defaultBranch ??
						(yield* repoSessionIo('sourceRepo.info', () => sourceRepo.info()))
							?.defaultBranch ??
						defaultSessionBranch
					if (
						sourceHead &&
						input.defaultBranch &&
						input.defaultBranch !== sourceBranch
					) {
						return yield* Effect.fail(
							new Error(
								`Source "${source.id}" is published from "${sourceBranch}", not "${input.defaultBranch}".`,
							),
						)
					}
					const sessionBranch = buildSessionBranchName(input.sessionId)
					yield* this.cloneArtifactsRepoWithRetry({
						remote: sourceAccess.remote,
						token: sourceAccess.token,
						branch: sourceBranch,
						resetBeforeFirstAttempt: true,
					})
					yield* this.ensureGit().pipe(
						Effect.flatMap((git) =>
							repoSessionIo('Git.checkout', () =>
								git.checkout({
									dir: repoSessionWorkspacePrefix,
									ref: baseCommit,
									force: true,
								}),
							),
						),
					)
					yield* this.ensureGit().pipe(
						Effect.flatMap((git) =>
							repoSessionIo('Git.checkout', () =>
								git.checkout({
									dir: repoSessionWorkspacePrefix,
									branch: sessionBranch,
								}),
							),
						),
					)
					yield* this.ensureGit().pipe(
						Effect.flatMap((git) =>
							repoSessionIo('Git.push', () =>
								git.push({
									dir: repoSessionWorkspacePrefix,
									remote: 'origin',
									ref: sessionBranch,
									...buildArtifactsGitAuth({ token: sourceAccess.token }),
								}),
							),
						),
					)
					const now = yield* nowIso()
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
					yield* insertRepoSession(this.env, newSessionRow).pipe(
						Effect.tapError(() =>
							this.deleteRemoteBranch({
								branch: sessionBranch,
								token: sourceAccess.token,
							}).pipe(Effect.ignore),
						),
					)
					sessionRow = newSessionRow
				} else {
					if (sessionRow.user_id !== input.userId) {
						return yield* Effect.fail(
							new Error(
								buildRepoSessionNotFoundForUserMessage(input.sessionId),
							),
						)
					}
					if (sessionRow.status !== 'active') {
						return yield* Effect.fail(
							new Error(
								`Repo session "${input.sessionId}" is ${sessionRow.status}; open a new session before continuing.`,
							),
						)
					}
					const existingSession = sessionRow
					const source = yield* legacy('getEntitySourceById', () =>
						getEntitySourceById(this.env.APP_DB, existingSession.source_id),
					)
					if (!source) {
						return yield* Effect.fail(
							new Error(`Source "${sessionRow.source_id}" was not found.`),
						)
					}
					const sourceRepo = yield* legacy('resolveArtifactSourceRepo', () =>
						resolveArtifactSourceRepo(this.env, source.repo_id),
					)
					const access = yield* ensureArtifactRepoRemote({
						repo: sourceRepo,
						scope: 'write',
						pendingReconcile: buildPendingExternalReconcile(
							this.env.APP_DB,
							source,
						),
					})
					yield* this.initializeWorkspace({
						sessionId: existingSession.id,
						repoRemote: access.remote,
						repoToken: access.token,
						sessionBranch: existingSession.session_branch,
					})
				}
				const source = yield* legacy('getEntitySourceById', () =>
					getEntitySourceById(this.env.APP_DB, sessionRow.source_id),
				)
				if (!source) {
					return yield* Effect.fail(
						new Error(`Source "${sessionRow.source_id}" was not found.`),
					)
				}
				yield* this.writeCachedSessionState({ sessionRow, source })
				yield* legacy('registerStorageBucketAndWait', () =>
					registerStorageBucketAndWait({
						env: this.env,
						userId: sessionRow.user_id,
						storageId: repoSessionStorageBucketId(sessionRow.id),
						kind: 'repo_session',
					}),
				)
				this.refreshStoredEstimate(sessionRow.id, sessionRow.user_id)
				return toRepoSessionInfoResult(sessionRow, source)
			}),
		)
	}

	bootstrapSource(input: {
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
		 * Forwarded to `runRepoChecks`. Platform codemods pass false so
		 * legacy credential patterns stay migratable (#3836 phase 1).
		 * Remove when: issue #3836 phase 3 enforces credential stamps on every package.
		 */
		enforceCredentialStamp?: boolean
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
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				RepoSourceBootstrapResult,
				unknown
			> {
				const serverTiming: Array<ServerTimingEntry> = []
				const source = yield* legacy('getEntitySourceById', () =>
					getEntitySourceById(this.env.APP_DB, input.sourceId),
				)
				if (!source) {
					return yield* Effect.fail(
						new Error(`Source "${input.sourceId}" was not found.`),
					)
				}
				if (source.user_id !== input.userId) {
					return yield* Effect.fail(
						new Error(
							`Source "${input.sourceId}" was not found for this user.`,
						),
					)
				}
				if (source.published_commit) {
					return yield* Effect.fail(
						new Error(
							`Source "${source.id}" already has a published commit. Use repo sessions for later edits.`,
						),
					)
				}
				const remoteSetup = yield* legacy('pushServerTiming', () =>
					pushServerTiming(serverTiming, 'bootstrap-artifact-remote', () =>
						runEdge(
							Effect.gen({ self: this }, function* () {
								if (input.bootstrapAccess) {
									return {
										remote: input.bootstrapAccess.remote,
										token: input.bootstrapAccess.token,
										sourceInfo: null,
									}
								}
								const sourceRepo = yield* legacy(
									'resolveArtifactSourceRepo',
									() => resolveArtifactSourceRepo(this.env, source.repo_id),
								)
								const sourceInfo = yield* repoSessionIo(
									'ArtifactSourceRepo.info',
									() => sourceRepo.info(),
								)
								const access = yield* ensureArtifactRepoRemote({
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
							}),
						),
					),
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
					yield* legacy('pushServerTiming', () =>
						pushServerTiming(serverTiming, 'bootstrap-git-clone', () =>
							runEdge(
								Effect.gen({ self: this }, function* () {
									yield* this.cloneArtifactsRepoWithRetry({
										remote: remoteSetup.remote,
										token: remoteSetup.token,
										branch: targetBranch,
										resetBeforeFirstAttempt: true,
									})
									const head = yield* this.getHeadCommit()
									if (head !== input.existingHeadCommit) {
										return yield* Effect.fail(
											new Error(
												`Forked dest HEAD "${head ?? 'none'}" does not match expected "${input.existingHeadCommit}".`,
											),
										)
									}
									yield* this.ensureRemote({
										name: 'source',
										url: sourceRemoteUrl,
									})
								}),
							),
						),
					)
				} else {
					yield* legacy('pushServerTiming', () =>
						pushServerTiming(serverTiming, 'bootstrap-git-init', () =>
							runEdge(
								Effect.gen({ self: this }, function* () {
									yield* this.resetWorkspace()
									yield* repoSessionIo('Workspace.mkdir', () =>
										this.workspace.mkdir(repoSessionWorkspacePrefix, {
											recursive: true,
										}),
									)
									yield* this.ensureGit().pipe(
										Effect.flatMap((git) =>
											repoSessionIo('Git.init', () =>
												git.init({
													dir: repoSessionWorkspacePrefix,
													defaultBranch: targetBranch,
												}),
											),
										),
									)
									yield* this.ensureRemote({
										name: 'source',
										url: sourceRemoteUrl,
									})
								}),
							),
						),
					)
				}
				yield* legacy('pushServerTiming', () =>
					pushServerTiming(serverTiming, 'bootstrap-write-files', () =>
						runEdge(
							this.applyWorkspaceEdits({
								edits: input.edits as Array<RepoSessionEdit>,
								dryRun: false,
								rollbackOnError: true,
							}),
						),
					),
				)
				const publishedCommit = yield* legacy('pushServerTiming', () =>
					pushServerTiming(serverTiming, 'bootstrap-commit', () =>
						runEdge(
							Effect.gen({ self: this }, function* () {
								const commit = yield* this.commitIfDirty(
									`Bootstrap source repo ${source.id}`,
								)
								if (!commit) {
									return yield* Effect.fail(
										new Error(
											`Source "${source.id}" bootstrap produced no commit.`,
										),
									)
								}
								switch (source.entity_kind) {
									case 'package':
										yield* this.readManifestFromWorkspace(source.manifest_path)
										break
									case 'repo':
										break
									default: {
										const entityKind: never = source.entity_kind
										return yield* Effect.fail(
											new Error(
												`Unsupported entity kind: ${String(entityKind)}`,
											),
										)
									}
								}
								return commit
							}),
						),
					),
				)
				if (
					source.entity_kind === 'package' &&
					input.runPublishChecks !== false
				) {
					yield* legacy('pushServerTiming', () =>
						pushServerTiming(serverTiming, 'bootstrap-repo-checks', () =>
							runEdge(
								Effect.gen({ self: this }, function* () {
									const checks = yield* this.runSessionTreeChecks({
										tree: (yield* this.collectWorkspacePublishWorkTree(source))
											.tree,
										userId: input.userId,
										checks: {
											mode: 'session',
											manifestPath: source.manifest_path,
											sourceRoot: source.source_root || '/',
											baseUrl: source.source_root,
											sourceId: source.id,
											...(input.expectedPackageScope !== undefined
												? { expectedPackageScope: input.expectedPackageScope }
												: {}),
											...(input.requirePackageDocs === false
												? { requirePackageDocs: false }
												: {}),
											...(input.enforceCredentialStamp === false
												? { enforceCredentialStamp: false }
												: {}),
										},
									})
									if (!checks.ok) {
										return yield* Effect.fail(
											createRepoChecksError(checks.results),
										)
									}
								}),
							),
						),
					)
				}
				const snapshotFiles = yield* legacy('pushServerTiming', () =>
					pushServerTiming(serverTiming, 'bootstrap-workspace-snapshot', () =>
						runEdge(this.collectWorkspaceFiles()),
					),
				)
				if (
					input.existingHeadCommit &&
					Object.keys(snapshotFiles).length === 0
				) {
					return yield* Effect.fail(
						new Error(
							`Source "${source.id}" first-publish from dest HEAD produced an empty workspace snapshot.`,
						),
					)
				}
				yield* legacy('pushServerTiming', () =>
					pushServerTiming(serverTiming, 'bootstrap-git-push', () =>
						runEdge(
							Effect.gen({ self: this }, function* () {
								yield* this.ensureGit().pipe(
									Effect.flatMap((git) =>
										repoSessionIo('Git.push', () =>
											git.push({
												dir: repoSessionWorkspacePrefix,
												remote: 'source',
												ref: targetBranch,
												...buildArtifactsGitAuth({ token: remoteSetup.token }),
											}),
										),
									),
								)
								// published_commit is set below; require the ref to hold it first.
								yield* legacy('confirmRemoteRefAtCommit', () =>
									confirmRemoteRefAtCommit({
										remote: remoteSetup.remote,
										token: remoteSetup.token,
										ref: targetBranch,
										commit: publishedCommit,
									}),
								)
							}),
						),
					),
				)
				yield* legacy('pushServerTiming', () =>
					pushServerTiming(serverTiming, 'bootstrap-git-note', () =>
						runEdge(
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
						),
					),
				)
				// The snapshot is stored before `published_commit` names the commit. A
				// caller that dies after this call returns then leaves a source whose
				// published commit can be read, never a pointer to a missing snapshot.
				yield* legacy('pushServerTiming', () =>
					pushServerTiming(serverTiming, 'bootstrap-published-snapshot', () =>
						writePublishedSourceSnapshot({
							env: this.env,
							source: { ...source, published_commit: publishedCommit },
							files: snapshotFiles,
						}),
					),
				)
				yield* legacy('pushServerTiming', () =>
					pushServerTiming(serverTiming, 'bootstrap-published-commit', () =>
						runEdge(
							legacy('updateEntitySource', () =>
								updateEntitySource(this.env.APP_DB, {
									id: source.id,
									userId: source.user_id,
									publishedCommit,
									manifestPath: source.manifest_path,
									sourceRoot: source.source_root,
								}),
							).pipe(
								Effect.tapError(() =>
									legacy('deletePublishedSourceSnapshot', () =>
										deletePublishedSourceSnapshot({
											env: this.env,
											sourceId: source.id,
											publishedCommit,
										}),
									).pipe(
										Effect.catch((cleanupError) =>
											Effect.sync(() => {
												console.error(
													'repo-bootstrap-source-snapshot-cleanup-failed',
													source.id,
													publishedCommit,
													cleanupError,
												)
											}),
										),
									),
								),
							),
						),
					),
				)
				return {
					sessionId: input.sessionId,
					publishedCommit,
					message: `Bootstrapped source ${source.id} in ${source.repo_id}.`,
					files: snapshotFiles,
					serverTiming,
				}
			}),
		)
	}

	getSessionInfo(input: { sessionId: string; userId: OwnerId }) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const { sessionRow, source } = yield* this.getSessionState(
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
					(yield* legacy('storageBucketInventoryExists', () =>
						storageBucketInventoryExists({
							db: this.env.APP_DB,
							userId: sessionRow.user_id,
							storageId: repoSessionStorageBucketId(sessionRow.id),
						}),
					))
				) {
					yield* this.releasePublishedSessionScratch(
						sessionRow.id,
						sessionRow.user_id,
					)
				}
				yield* this.touchRepoSession(sessionRow)
				return {
					...toRepoSessionInfoResult(sessionRow, source),
					last_publish: yield* this.readLastPublish(),
				}
			}),
		)
	}

	discardSession(input: {
		sessionId: string
		userId: OwnerId
	}): Promise<RepoSessionDiscardResult> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				RepoSessionDiscardResult,
				unknown
			> {
				const sessionRow = yield* getRepoSessionById(this.env, {
					userId: input.userId,
					sessionId: input.sessionId,
				})
				if (!sessionRow) {
					yield* this.clearCachedSessionState(input.sessionId)
					yield* this.deleteStorageInventory(input.sessionId, input.userId)
					return {
						ok: true,
						sessionId: input.sessionId,
						deleted: false,
					}
				}
				if (sessionRow.user_id !== input.userId) {
					return yield* Effect.fail(
						new Error(buildRepoSessionNotFoundForUserMessage(input.sessionId)),
					)
				}
				repoSessionState.parse(
					repoSessionState.is(sessionRow.status)
						? 'discarded'
						: sessionRow.status,
				)
				yield* updateRepoSession(this.env, {
					id: sessionRow.id,
					userId: sessionRow.user_id,
					status: 'discarded',
					expiresAt: yield* buildPublishedSessionExpiresAt(),
					lastCheckpointAt: yield* nowIso(),
				})
				yield* this.clearCachedSessionState(input.sessionId)
				yield* this.resetWorkspace()
				yield* this.purgeWorkspaceBlobs()
				yield* this.deleteStorageInventory(input.sessionId, sessionRow.user_id)
				return {
					ok: true,
					sessionId: input.sessionId,
					deleted: true,
				}
			}),
		)
	}

	purgeSession(input: { sessionId: string; userId: OwnerId }) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const sessionRow = yield* getRepoSessionById(this.env, {
					userId: input.userId,
					sessionId: input.sessionId,
				})
				if (sessionRow && sessionRow.user_id !== input.userId) {
					return yield* Effect.fail(
						new Error(buildRepoSessionNotFoundForUserMessage(input.sessionId)),
					)
				}
				yield* this.clearCachedSessionState(input.sessionId)
				yield* this.resetWorkspace().pipe(Effect.ignore)
				this.inMemorySessionState.delete(input.sessionId)
				this.initializedSessionId = null
				yield* repoSessionIo('RepoSession.storage.deleteAll', () =>
					this.ctx.storage.deleteAll(),
				)
				yield* this.purgeWorkspaceBlobs()
				yield* this.deleteStorageInventory(input.sessionId, input.userId)
				return {
					ok: true as const,
					sessionId: input.sessionId,
				}
			}),
		)
	}

	cleanupSessionBranch(input: {
		sessionId: string
		userId: OwnerId
		reason: 'expired' | 'abandoned' | 'source_deleted'
	}) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const sessionRow = yield* getRepoSessionById(this.env, {
					userId: input.userId,
					sessionId: input.sessionId,
				})
				if (!sessionRow) {
					yield* this.deleteStorageInventory(input.sessionId, input.userId)
					return {
						ok: true as const,
						sessionId: input.sessionId,
						branch: '',
						branchDeleted: true,
					}
				}
				if (sessionRow.user_id !== input.userId) {
					return yield* Effect.fail(
						new Error(buildRepoSessionNotFoundForUserMessage(input.sessionId)),
					)
				}
				const sessionBranch = sessionRow.session_branch
				// Remote branch delete is best-effort. Cron selects the same expired
				// rows every tick until the catalog row is removed; a sticky remote
				// failure (for example a broken raw-git fs adapter) must not pin those
				// rows forever and burn ~50 DO wakes each scheduled run.
				const branchDeleted = yield* this.deleteSessionRemoteBranch({
					sessionRow,
				}).pipe(
					Effect.catch((error) =>
						Effect.sync(() => {
							console.warn(
								JSON.stringify({
									message: 'repo session remote branch delete failed',
									reason: input.reason,
									sessionId: input.sessionId,
									branch: sessionBranch,
									error: getErrorMessage(error),
								}),
							)
							return false
						}),
					),
				)
				yield* this.clearCachedSessionState(input.sessionId)
				yield* this.resetWorkspace().pipe(Effect.ignore)
				// Purge before dropping the catalog row so a failed R2 delete keeps the
				// row for cron retry. A missing row is not ownership proof — do not wipe.
				yield* this.purgeWorkspaceBlobs()
				yield* deleteRepoSession(this.env, {
					userId: input.userId,
					sessionId: input.sessionId,
				})
				yield* this.deleteStorageInventory(input.sessionId, sessionRow.user_id)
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
			}),
		)
	}

	private deleteSessionRemoteBranch(input: {
		sessionRow: RepoSessionRow
	}): Effect.Effect<boolean, unknown> {
		return Effect.gen({ self: this }, function* (): Effect.fn.Return<
			boolean,
			unknown
		> {
			const sessionBranch = input.sessionRow.session_branch
			const source = yield* legacy('getEntitySourceById', () =>
				getEntitySourceById(this.env.APP_DB, input.sessionRow.source_id),
			)
			if (!source) {
				const sourceRepo = yield* legacy(
					'resolveExistingArtifactSourceRepo',
					() =>
						resolveExistingArtifactSourceRepo(
							this.env,
							input.sessionRow.source_repo_id,
						),
				)
				if (!sourceRepo) {
					return true
				}
				const access = yield* ensureArtifactRepoRemote({
					repo: sourceRepo,
					scope: 'write',
				})
				yield* this.initializeWorkspace({
					sessionId: input.sessionRow.id,
					repoRemote: access.remote,
					repoToken: access.token,
					sessionBranch,
				})
				yield* this.deleteRemoteBranch({
					branch: sessionBranch,
					token: access.token,
				})
				return true
			}
			const sourceRepo = yield* legacy('resolveArtifactSourceRepo', () =>
				resolveArtifactSourceRepo(this.env, source.repo_id),
			)
			const access = yield* ensureArtifactRepoRemote({
				repo: sourceRepo,
				scope: 'write',
				pendingReconcile: buildPendingExternalReconcile(
					this.env.APP_DB,
					source,
				),
			})
			yield* this.initializeWorkspace({
				sessionId: input.sessionRow.id,
				repoRemote: access.remote,
				repoToken: access.token,
				sessionBranch,
			})
			yield* this.deleteRemoteBranch({
				branch: sessionBranch,
				token: access.token,
			})
			return true
		})
	}

	readFile(input: {
		sessionId: string
		userId: OwnerId
		path: string
	}): Promise<{ path: string; content: string | null }> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				{ path: string; content: string | null },
				unknown
			> {
				const { sessionRow } = yield* this.getSessionState(
					input.sessionId,
					input.userId,
				)
				yield* this.touchRepoSession(sessionRow)
				const workspacePath = resolveRepoWorkspacePath(
					input.path,
					repoSessionWorkspacePrefix,
				)
				// Agents pass a folder from repoTree (`src`); the shell throws raw
				// EISDIR. KODY-CA.
				const content = yield* outbound(
					'Workspace.readFile',
					() => this.workspace.readFile(workspacePath),
					{ timeout: Number.POSITIVE_INFINITY },
				).pipe(
					Effect.mapError((error) =>
						this.remapWorkspaceEisdirError(
							outboundCause(error),
							'read',
							input.path,
						),
					),
				)
				return { path: input.path, content }
			}),
		)
	}

	writeFile(input: {
		sessionId: string
		userId: OwnerId
		path: string
		content: string
	}): Promise<{ ok: true; path: string }> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				{ ok: true; path: string },
				unknown
			> {
				const { sessionRow } = yield* this.getSessionState(
					input.sessionId,
					input.userId,
				)
				const byteLength = measureRepoSourceFileBytes(input.content)
				if (byteLength > maxRepoSourceFileBytes) {
					return yield* Effect.fail(
						new Error(
							buildRepoLargeFileMessage({ path: input.path, byteLength }),
						),
					)
				}
				yield* this.assertWorkspaceEditTargetIsFile({
					path: input.path,
					kind: 'write',
				})
				yield* outbound(
					'Workspace.writeFile',
					() =>
						this.workspace.writeFile(
							resolveRepoWorkspacePath(input.path, repoSessionWorkspacePrefix),
							input.content,
						),
					{ timeout: Number.POSITIVE_INFINITY },
				).pipe(
					Effect.mapError((error) =>
						this.remapWorkspaceEisdirError(
							outboundCause(error),
							'write',
							input.path,
						),
					),
				)
				yield* updateRepoSession(this.env, {
					id: input.sessionId,
					userId: sessionRow.user_id,
					lastCheckpointAt: yield* nowIso(),
				})
				this.refreshStoredEstimate(input.sessionId, sessionRow.user_id)
				return { ok: true, path: input.path }
			}),
		)
	}

	search(input: {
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
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				RepoSessionSearchResult,
				unknown
			> {
				const { sessionRow } = yield* this.getSessionState(
					input.sessionId,
					input.userId,
				)
				yield* this.touchRepoSession(sessionRow)
				const root = resolveRepoWorkspacePath(
					input.path?.trim() ||
						sessionRow.source_root ||
						repoSessionWorkspacePrefix,
					repoSessionWorkspacePrefix,
				)
				return yield* searchRepoWorkspace({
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
			}),
		)
	}

	private applyUnifiedDiff(input: { patch: string; dryRun?: boolean }) {
		return Effect.gen({ self: this }, function* () {
			const parsedSections = yield* Effect.try({
				try: () =>
					splitUnifiedDiffSections(input.patch).flatMap((section) =>
						parsePatch(section.text).map((patch) => ({
							patch,
							header: section.header,
						})),
					),
				// `diff` parsePatch throws plain Errors (malformed hunks, line-count
				// mismatches). Remap so DO RPC still classifies them as caller
				// failures while preserving the actionable parse detail and a
				// hunk-header hint agents can act on. KODY-A3 / KODY-A4.
				catch: (error) =>
					new Error(
						buildRepoApplyPatchParseCallerMessage(getErrorMessage(error)),
						{ cause: error },
					),
			})
			if (parsedSections.length === 0) {
				return yield* Effect.fail(
					new Error('git apply patch did not contain any file changes.'),
				)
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
					return yield* Effect.fail(
						new Error('git apply patch is missing a target file path.'),
					)
				}
				const workspacePath = resolveRepoWorkspacePath(
					targetPath,
					repoSessionWorkspacePrefix,
				)
				const sourceWorkspacePath = resolveRepoWorkspacePath(
					sourcePath,
					repoSessionWorkspacePrefix,
				)
				yield* this.assertWorkspaceEditTargetIsFile({
					path: targetPath,
					kind: 'applyPatch',
				})
				if (sourcePath !== targetPath) {
					yield* this.assertWorkspaceEditTargetIsFile({
						path: sourcePath,
						kind: 'applyPatch',
					})
				}
				const stagedContent = stagedContents.get(sourceWorkspacePath)
				const currentContent =
					stagedContent !== undefined
						? (stagedContent ?? '')
						: ((yield* outbound(
								'Workspace.readFile',
								() => this.workspace.readFile(sourceWorkspacePath),
								{ timeout: Number.POSITIVE_INFINITY },
							).pipe(
								Effect.mapError((error) =>
									this.remapWorkspaceEisdirError(
										outboundCause(error),
										'applyPatch',
										sourcePath,
									),
								),
							)) ?? '')
				const nextContent = applyPatch(currentContent, patch)
				if (nextContent === false) {
					return yield* Effect.fail(
						new Error(
							`git apply patch did not apply cleanly to ${targetPath}.`,
						),
					)
				}
				const patchedByteLength = measureRepoSourceFileBytes(nextContent)
				if (patchedByteLength > maxRepoSourceFileBytes) {
					return yield* Effect.fail(
						new Error(
							buildRepoLargeFileMessage({
								path: targetPath,
								byteLength: patchedByteLength,
							}),
						),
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
						yield* repoSessionIo('Workspace.rm', () =>
							this.workspace.rm(op.workspacePath, { force: true }),
						)
					} else {
						yield* outbound(
							'Workspace.writeFile',
							() => this.workspace.writeFile(op.workspacePath, op.nextContent),
							{
								timeout: Number.POSITIVE_INFINITY,
							},
						).pipe(
							Effect.mapError((error) =>
								this.remapWorkspaceEisdirError(
									outboundCause(error),
									'applyPatch',
									toExternalRepoPath(
										op.workspacePath,
										repoSessionWorkspacePrefix,
									),
								),
							),
						)
						if (op.isRename) {
							yield* repoSessionIo('Workspace.rm', () =>
								this.workspace.rm(op.sourceWorkspacePath, { force: true }),
							)
						}
					}
				}
			}
			return {
				dryRun: input.dryRun ?? false,
				totalChanged: edits.filter((edit) => edit.changed).length,
				edits,
			}
		})
	}

	applyPatch(input: {
		sessionId: string
		userId: OwnerId
		patch: string
		dryRun?: boolean
	}): Promise<RepoSessionApplyEditsResult> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				RepoSessionApplyEditsResult,
				unknown
			> {
				const { sessionRow } = yield* this.getSessionState(
					input.sessionId,
					input.userId,
				)
				const result = yield* this.applyUnifiedDiff({
					patch: input.patch,
					dryRun: input.dryRun,
				})
				if (!input.dryRun) {
					yield* updateRepoSession(this.env, {
						id: input.sessionId,
						userId: sessionRow.user_id,
						lastCheckpointAt: yield* nowIso(),
					})
					this.refreshStoredEstimate(input.sessionId, sessionRow.user_id)
				}
				return result
			}),
		)
	}

	sessionStatus(input: { sessionId: string; userId: OwnerId }) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				yield* this.getSessionState(input.sessionId, input.userId)
				return yield* this.ensureGit().pipe(
					Effect.flatMap((git) =>
						repoSessionIo('Git.status', () =>
							git.status({ dir: repoSessionWorkspacePrefix }),
						),
					),
				)
			}),
		)
	}

	sessionDiff(input: { sessionId: string; userId: OwnerId }) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				yield* this.getSessionState(input.sessionId, input.userId)
				return yield* this.ensureGit().pipe(
					Effect.flatMap((git) =>
						repoSessionIo('Git.diff', () =>
							git.diff({ dir: repoSessionWorkspacePrefix }),
						),
					),
				)
			}),
		)
	}

	sessionLog(input: { sessionId: string; userId: OwnerId; depth?: number }) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				yield* this.getSessionState(input.sessionId, input.userId)
				return yield* this.ensureGit().pipe(
					Effect.flatMap((git) =>
						repoSessionIo('Git.log', () =>
							git.log({
								dir: repoSessionWorkspacePrefix,
								depth: input.depth,
							}),
						),
					),
				)
			}),
		)
	}

	sessionCommit(input: {
		sessionId: string
		userId: OwnerId
		message: string
	}) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const { sessionRow } = yield* this.getSessionState(
					input.sessionId,
					input.userId,
				)
				if (!input.message.trim()) {
					return yield* Effect.fail(
						new Error('Commit message cannot be empty.'),
					)
				}
				yield* this.ensureGit().pipe(
					Effect.flatMap((git) =>
						repoSessionIo('Git.add', () =>
							git.add({
								dir: repoSessionWorkspacePrefix,
								filepath: '.',
							}),
						),
					),
				)
				const commit = yield* this.ensureGit().pipe(
					Effect.flatMap((git) =>
						repoSessionIo('Git.commit', () =>
							git.commit({
								dir: repoSessionWorkspacePrefix,
								message: input.message,
								author: sessionCommitAuthor,
							}),
						),
					),
				)
				yield* updateRepoSession(this.env, {
					id: input.sessionId,
					userId: sessionRow.user_id,
					lastCheckpointAt: yield* nowIso(),
					lastCheckpointCommit: commit.oid,
				})
				this.refreshStoredEstimate(input.sessionId, sessionRow.user_id)
				return {
					oid: commit.oid,
					message: input.message,
				}
			}),
		)
	}

	restorePublishedSkill(input: {
		sessionId: string
		userId: OwnerId
		commit: string
		name: string
	}) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const { sessionRow } = yield* this.getSessionState(
					input.sessionId,
					input.userId,
				)
				const { readPublishedSourceSnapshot } = yield* repoSessionIo(
					'import.#worker/package-runtime/published-runtime-artifacts.ts',
					() =>
						import('#worker/package-runtime/published-runtime-artifacts.ts'),
				)
				const { planSkillRestore } = yield* repoSessionIo(
					'import.#worker/package-registry/skill-history.ts',
					() => import('#worker/package-registry/skill-history.ts'),
				)
				const { snapshotStringToBytes } = yield* repoSessionIo(
					'import.#universal/package-file-media.ts',
					() => import('#universal/package-file-media.ts'),
				)
				const snapshot = yield* legacy('readPublishedSourceSnapshot', () =>
					readPublishedSourceSnapshot({
						env: this.env,
						sourceId: sessionRow.source_id,
						publishedCommit: input.commit,
					}),
				)
				if (!snapshot)
					return yield* Effect.fail(
						new Error('This published snapshot is unavailable.'),
					)
				const plan = planSkillRestore({
					name: input.name,
					current: yield* this.collectWorkspaceFiles(),
					previous: snapshot.files,
				})
				for (const [path, content] of plan.writes) {
					yield* repoSessionIo('Workspace.writeFileBytes', () =>
						this.workspace.writeFileBytes(
							resolveRepoWorkspacePath(path, repoSessionWorkspacePrefix),
							snapshotStringToBytes(content, path),
						),
					)
				}
				for (const path of plan.deletes)
					yield* repoSessionIo('Workspace.rm', () =>
						this.workspace.rm(
							resolveRepoWorkspacePath(path, repoSessionWorkspacePrefix),
							{ force: true },
						),
					)
				yield* updateRepoSession(this.env, {
					id: input.sessionId,
					userId: sessionRow.user_id,
					lastCheckpointAt: yield* nowIso(),
				})
				this.refreshStoredEstimate(input.sessionId, sessionRow.user_id)
				return { changed: plan.writes.length > 0 || plan.deletes.length > 0 }
			}),
		)
	}

	restoreFiles(input: {
		sessionId: string
		userId: OwnerId
		paths: Array<string>
		commit?: string
	}) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const { sessionRow } = yield* this.getSessionState(
					input.sessionId,
					input.userId,
				)
				if (input.paths.length === 0) {
					return yield* Effect.fail(
						new Error('Provide at least one path to restore.'),
					)
				}
				const commit = input.commit ?? sessionRow.base_commit
				const { git } = yield* legacy('loadIsomorphicGit', () =>
					loadIsomorphicGit(),
				)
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
						return yield* Effect.fail(
							new Error('Restore paths cannot be empty.'),
						)
					}
					const restore = yield* repoSessionIo('Git.readBlob', () =>
						git.readBlob({
							fs: this.rawGitFileSystem,
							dir: repoSessionWorkspacePrefix,
							oid: commit,
							filepath: trimmedPath,
						}),
					).pipe(
						Effect.flatMap((result) =>
							Effect.try({
								try: () => ({
									path: trimmedPath,
									workspacePath: resolveRepoWorkspacePath(
										trimmedPath,
										repoSessionWorkspacePrefix,
									),
									bytes: result.blob,
								}),
								catch: (error) => error,
							}),
						),
						Effect.mapError(
							(error) =>
								new Error(
									`Path "${trimmedPath}" was not found at commit ${commit}.`,
									{ cause: error },
								),
						),
					)
					plannedRestores.push(restore)
				}
				for (const restore of plannedRestores) {
					yield* repoSessionIo('Workspace.writeFileBytes', () =>
						this.workspace.writeFileBytes(restore.workspacePath, restore.bytes),
					)
				}
				yield* updateRepoSession(this.env, {
					id: input.sessionId,
					userId: sessionRow.user_id,
					lastCheckpointAt: yield* nowIso(),
				})
				this.refreshStoredEstimate(input.sessionId, sessionRow.user_id)
				return {
					commit,
					restored: plannedRestores.map((restore) => restore.path),
				}
			}),
		)
	}

	tree(input: {
		sessionId: string
		userId: OwnerId
		path?: string | null
		maxDepth?: number
	}): Promise<RepoSessionTreeResult> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				RepoSessionTreeResult,
				unknown
			> {
				const { sessionRow } = yield* this.getSessionState(
					input.sessionId,
					input.userId,
				)
				yield* this.touchRepoSession(sessionRow)
				const root = resolveRepoWorkspacePath(
					input.path?.trim() ||
						sessionRow.source_root ||
						repoSessionWorkspacePrefix,
					repoSessionWorkspacePrefix,
				)
				const tree = yield* repoSessionIo('RepoSession.state.walkTree', () =>
					this.state.walkTree(root, {
						maxDepth: input.maxDepth,
					}),
				)
				return toRepoSessionTreeResult({
					node: tree,
					workspacePrefix: repoSessionWorkspacePrefix,
				})
			}),
		)
	}

	applyEdits(input: {
		sessionId: string
		userId: OwnerId
		edits: Array<RepoSessionEdit>
		dryRun?: boolean
		rollbackOnError?: boolean
	}): Promise<RepoSessionApplyEditsResult> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				RepoSessionApplyEditsResult,
				unknown
			> {
				const { sessionRow } = yield* this.getSessionState(
					input.sessionId,
					input.userId,
				)
				const result = yield* this.applyWorkspaceEdits(input)
				if (!input.dryRun) {
					yield* updateRepoSession(this.env, {
						id: input.sessionId,
						userId: sessionRow.user_id,
						lastCheckpointAt: yield* nowIso(),
					})
					this.refreshStoredEstimate(input.sessionId, sessionRow.user_id)
				}
				return result
			}),
		)
	}

	runChecks(input: {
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
		enforceCredentialStamp?: boolean
	}): Promise<RepoSessionCheckRun> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				RepoSessionCheckRun,
				unknown
			> {
				const { sessionRow, source } = yield* this.getSessionState(
					input.sessionId,
					input.userId,
				)
				// One workspace walk yields both the checked tree and its hash; the
				// checks themselves run off this Durable Object.
				const snapshot = yield* this.collectWorkspacePublishWorkTree(source)
				const result = yield* this.runSessionTreeChecks({
					tree: snapshot.tree,
					userId: input.userId,
					checks: {
						mode: 'session',
						manifestPath: source.manifest_path,
						sourceRoot: source.source_root || '/',
						baseUrl: source.source_root,
						sourceId: source.id,
						// Honor an explicit scope even on a still-plain repo: promote
						// runs package checks before flipping entity_kind.
						...(input.expectedPackageScope !== undefined
							? { expectedPackageScope: input.expectedPackageScope }
							: {}),
						...(input.requirePackageDocs === false
							? { requirePackageDocs: false }
							: {}),
						...(input.enforceCredentialStamp === false
							? { enforceCredentialStamp: false }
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
				const checkedAt = yield* nowIso()
				yield* updateRepoSession(this.env, {
					id: input.sessionId,
					userId: sessionRow.user_id,
					lastCheckRunId: runId,
					lastCheckTreeHash: treeHash,
					lastCheckpointAt: checkedAt,
				})
				yield* this.writeCheckStatus({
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
			}),
		)
	}

	getCheckStatus(input: { sessionId: string; userId: OwnerId }) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const { sessionRow } = yield* this.getSessionState(
					input.sessionId,
					input.userId,
				)
				yield* this.touchRepoSession(sessionRow)
				return yield* this.readCheckStatus()
			}),
		)
	}

	/**
	 * Stamp an ok check-status for the current workspace tree without running
	 * validators. Trusted opt-out for community inert-fork persist
	 * (`runPublishChecks: false`): publishSession can then proceed without
	 * `force`, so the destructive-overwrite gate stays intact. Do not use this
	 * to weaken `publishFromExternalRef` / packageSave (those keep real checks).
	 */
	acceptCurrentTreeForPublish(input: {
		sessionId: string
		userId: OwnerId
	}): Promise<RepoSessionCheckStatus> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				RepoSessionCheckStatus,
				unknown
			> {
				const { sessionRow } = yield* this.getSessionState(
					input.sessionId,
					input.userId,
				)
				const runId = crypto.randomUUID()
				const treeHash = yield* this.computeTreeHash()
				const checkedAt = yield* nowIso()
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
				yield* updateRepoSession(this.env, {
					id: input.sessionId,
					userId: sessionRow.user_id,
					lastCheckRunId: runId,
					lastCheckTreeHash: treeHash,
					lastCheckpointAt: checkedAt,
				})
				yield* this.writeCheckStatus(status)
				this.refreshStoredEstimate(input.sessionId, sessionRow.user_id)
				return status
			}),
		)
	}

	/**
	 * Pure-compute entrypoint for one heavy repo-check phase, invoked on a
	 * throwaway Durable Object id so the phase's peak memory lives in its own
	 * isolate (see isolated-check-phases.ts and kody-hq/kody#987). It has
	 * no session and never touches this instance's storage; the staged source
	 * files come from a short-TTL KV entry written by the orchestrating
	 * checks run.
	 */
	runIsolatedCheckPhase(
		input: IsolatedCheckPhaseRequest,
	): Promise<IsolatedCheckPhaseOutcome> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				IsolatedCheckPhaseOutcome,
				unknown
			> {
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
				const staged = yield* repoSessionIo('KV.get', () =>
					this.env.BUNDLE_ARTIFACTS_KV.get<{
						sourceFiles?: Record<string, string>
					}>(input.stagingKey, 'json'),
				)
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
					return yield* legacy('validatePackageBundles', () =>
						validatePackageBundles({
							env: this.env,
							baseUrl: input.baseUrl,
							userId: input.userId,
							sourceFiles,
							entryPoints: input.bundleTargets,
						}),
					)
				}
				if (input.phase === 'typecheck') {
					return yield* legacy('runPackageTypecheckLanguageService', () =>
						runPackageTypecheckLanguageService({
							sourceFiles,
							targets: input.typecheckTargets,
						}),
					)
				}
				if (input.phase === 'credentials-plan') {
					return {
						ok: true,
						message: '',
						credentialPlan: yield* legacy('planCredentialTreeScan', () =>
							planCredentialTreeScan(sourceFiles, input.maxChunkAstNodes),
						),
					}
				}
				if (input.phase === 'credentials-chunk') {
					return {
						ok: true,
						message: '',
						credentialChunkModules: yield* legacy(
							'scanCredentialTreeChunkModules',
							() => scanCredentialTreeChunkModules(sourceFiles, input.chunk),
						),
					}
				}
				const exhaustive: never = input
				return yield* Effect.fail(
					new Error(
						`Unsupported isolated check phase: ${JSON.stringify(exhaustive)}`,
					),
				)
			}),
		)
	}

	/**
	 * Durably records the authoring-check step about to run, so a memory or
	 * CPU reset of this isolate can still be reported against that step.
	 */
	private checkStepRecorder() {
		return (step: RepoCheckStep) =>
			runEdge(
				Effect.gen({ self: this }, function* () {
					yield* repoSessionIo('RepoSession.storage.put.checkStep', () =>
						this.ctx.storage.put(lastCheckStepStorageKey, step),
					)
					yield* repoSessionIo('RepoSession.storage.sync', () =>
						this.ctx.storage.sync(),
					)
				}),
			)
	}

	private clearCheckStep() {
		return repoSessionIo('RepoSession.storage.delete.checkStep', () =>
			this.ctx.storage.delete(lastCheckStepStorageKey),
		).pipe(Effect.asVoid)
	}

	/**
	 * Publish work runner for this instance: each heavy step on a fresh
	 * throwaway isolate (see `publish-work.ts`), or inline when the env lacks
	 * the isolate bindings.
	 */
	private publishWorkRunner(offloadedBuild = false): PublishWorkRunner {
		return (
			createIsolatedPublishWorkRunner(this.env, offloadedBuild) ??
			createInlinePublishWorkRunner({
				env: this.env,
				cloneExternalRefFiles: (request) => this.cloneExternalRefFiles(request),
				onStep: this.checkStepRecorder(),
			})
		)
	}

	/** Checks over a collected session tree, run through the publish runner. */
	private runSessionTreeChecks(input: {
		tree: PublishWorkTree
		userId: OwnerId
		checks: PublishWorkChecksInput
	}) {
		return Effect.gen({ self: this }, function* () {
			const runner = this.publishWorkRunner()
			const stagingKey = yield* runner.stage({
				userId: input.userId,
				tree: input.tree,
			})
			const work = bindPublishHeavyWork({
				runner,
				stagingKey,
				userId: input.userId,
			})
			const result = yield* Effect.exit(
				outbound(
					'PublishHeavyWork.runChecks',
					() => work.runChecks(input.checks),
					{
						timeout: Number.POSITIVE_INFINITY,
					},
				).pipe(Effect.mapError(outboundCause)),
			)
			yield* runner.discard(stagingKey)
			if (!runner.isolated) yield* this.clearCheckStep()
			return Exit.isSuccess(result)
				? result.value
				: yield* Effect.failCause(result.cause)
		})
	}

	/**
	 * In-memory clone of one source commit, flattened to a snapshot file map.
	 * Ancestry against the published commit is settled before the clone's git
	 * objects are dropped.
	 */
	private cloneExternalRefFiles(request: ExternalRefCloneRequest) {
		return Effect.gen({ self: this }, function* () {
			if (request.source.user_id !== request.userId) {
				return yield* Effect.fail(
					new Error('Repo source was not found for this user.'),
				)
			}
			const phaseTimings: PublishPhaseTimings = {}
			const { publishClone } = yield* this.cloneExternalRefForPublish({
				source: request.source,
				commit: request.commit,
				...(request.branch ? { branch: request.branch } : {}),
				expectedHead: request.expectedHead,
				phaseTimings,
			})
			const { previousCommit } = request
			const isFastForward =
				previousCommit && previousCommit !== request.commit
					? yield* repoSessionIo('publishClone.isAncestorCommit', () =>
							publishClone.isAncestorCommit({
								ancestor: previousCommit,
								descendant: request.commit,
							}),
						)
					: null
			// Drop the pack before flattening the tree so both are never resident.
			yield* repoSessionIo('publishClone.releaseGitObjects', () =>
				publishClone.releaseGitObjects(),
			)
			// Always collect a binary-safe snapshot. Do not skip this based on the
			// pre-clone D1 row: a concurrent snapshot-failure revert can clear
			// published_commit so publish still finalizes, and UTF-8 check source
			// files would corrupt PNG magic.
			const collected = yield* repoSessionIo('publishClone.collectFiles', () =>
				publishClone.collectFiles({
					sourceRoot: request.source.source_root,
				}),
			)
			const tree: PublishWorkTree = {
				files: collected.files,
				kodyIgnoredDeclarationFiles: publishWorkIgnoredDeclarationFiles(
					collected.ignoredPaths,
				),
			}
			return {
				tree,
				headCommit: publishClone.headCommit,
				isFastForward,
				phaseTimings,
			}
		})
	}

	/**
	 * Throwaway-isolate half of `publishWorkRunner().cloneExternalRef`: clone,
	 * collect, settle ancestry, and stage the tree for the publish steps.
	 */
	runIsolatedExternalRefClone(
		request: ExternalRefCloneRequest,
	): Promise<ExternalRefCloneResult> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const recordCheckStep = this.checkStepRecorder()
				yield* repoSessionIo('RepoSession.recordCheckStep', () =>
					recordCheckStep('clone'),
				)
				// A memory or CPU reset kills this isolate before `finally`, leaving the
				// step for `takeLastCheckStep`.
				const result = yield* Effect.exit(
					Effect.gen({ self: this }, function* () {
						const cloned = yield* this.cloneExternalRefFiles(request)
						const stagingKey = yield* stagePublishWorkFiles({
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
					}),
				)
				yield* this.clearCheckStep()
				return Exit.isSuccess(result)
					? result.value
					: yield* Effect.failCause(result.cause)
			}),
		)
	}

	/**
	 * Throwaway-isolate half of `publishWorkRunner().run`: one heavy publish
	 * step over a staged tree (checks, credential scans, stamps, finalize).
	 */
	/**
	 * First phase of a durable `packageCheck` run, in a throwaway isolate:
	 * turn the staged upload into the tree the later phases read.
	 */
	runIsolatedPackageCheckPrepare(
		request: PackageCheckPrepareRequest,
	): Promise<PackageCheckPrepareResult> {
		return runEdge(prepareStagedPackageCheckUpload({ env: this.env, request }))
	}

	runIsolatedPublishWork(request: PublishWorkRequest): Promise<unknown> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const result = yield* Effect.exit(
					runStagedPublishWorkStep({
						env: this.env,
						request,
						onStep: this.checkStepRecorder(),
					}),
				)
				yield* this.clearCheckStep()
				return Exit.isSuccess(result)
					? result.value
					: yield* Effect.failCause(result.cause)
			}),
		)
	}

	/** Reads and clears the step recorded by `checkStepRecorder`. */
	takeLastCheckStep(): Promise<RepoCheckStep | null> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const step = yield* repoSessionIo(
					'RepoSession.storage.get.checkStep',
					() => this.ctx.storage.get(lastCheckStepStorageKey),
				)
				yield* this.clearCheckStep()
				return isRepoCheckStep(step) ? step : null
			}),
		)
	}

	listPublishedPackageArtifactTargets(input: {
		sessionId?: string
		sourceId?: string
		userId: OwnerId
	}): Promise<Array<PublishedPackageArtifactBuildTarget>> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				Array<PublishedPackageArtifactBuildTarget>,
				unknown
			> {
				const source = yield* this.resolvePublishSource(input)
				return yield* this.listPackageArtifactTargetsForSource(source)
			}),
		)
	}

	/**
	 * Collect the requested published commit's immutable snapshot once on the
	 * long-lived publish session and stage it in KV for throwaway rebuild
	 * isolates (see isolated-artifact-rebuild.ts). Callers list and filter
	 * targets before staging so already-built resumes skip this work.
	 * Rejects when the source's current published commit differs so a
	 * concurrent publish cannot stage newer files under an older label.
	 */
	stagePublishedPackageArtifactRebuild(input: {
		sessionId?: string
		sourceId?: string
		userId: OwnerId
		publishedCommit: string
	}): Promise<{
		stagingKey: string
	}> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				{
					stagingKey: string
				},
				unknown
			> {
				const source = yield* this.resolvePublishSource(input)
				if (source.entity_kind !== 'package') {
					return yield* Effect.fail(
						new Error(
							'Published bundle artifacts can only be rebuilt for packages.',
						),
					)
				}
				yield* this.assertPublishedCommitUnchanged({
					source,
					publishedCommit: input.publishedCommit,
				})
				const stagingKv = (
					this.env as Env & { BUNDLE_ARTIFACTS_KV?: KVNamespace }
				).BUNDLE_ARTIFACTS_KV
				if (!stagingKv) {
					return yield* Effect.fail(
						new Error(
							'BUNDLE_ARTIFACTS_KV binding is required to stage published package artifact rebuilds.',
						),
					)
				}
				const sourceFiles =
					yield* this.collectSourceFilesForPublishedArtifactRebuild(
						source,
						input.publishedCommit,
					)
				const stagingKey = isolatedArtifactRebuildStagingKeyForUser(
					input.userId,
				)
				yield* repoSessionIo('stagingKv.put', () =>
					stagingKv.put(
						stagingKey,
						JSON.stringify({
							sourceFiles,
							publishedCommit: input.publishedCommit,
						}),
						{
							expirationTtl: isolatedArtifactRebuildStagingTtlSeconds,
						},
					),
				)
				return { stagingKey }
			}),
		)
	}

	/**
	 * Pure-compute entrypoint for a chunk of published-package artifact
	 * rebuilds, invoked on a throwaway Durable Object id so the rebuild's
	 * peak memory lives in its own isolate (see isolated-artifact-rebuild.ts).
	 * It has no session and never touches this instance's storage; the staged
	 * source files come from a short-TTL KV entry written by
	 * `stagePublishedPackageArtifactRebuild`.
	 */
	runIsolatedArtifactRebuild(
		input: IsolatedArtifactRebuildRequest,
	): Promise<IsolatedArtifactRebuildOutcome> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				IsolatedArtifactRebuildOutcome,
				unknown
			> {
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
				const results: Array<IsolatedArtifactRebuildTargetResult> = []
				const remaining: Array<PublishedPackageArtifactBuildTarget> = []
				const snapshotCache = new Map()
				const loadedByIdentity =
					!input.force && hasPublishedRuntimeArtifacts(this.env)
						? yield* legacy(
								'loadPublishedBundleArtifactsForPackageTargets',
								() =>
									loadPublishedBundleArtifactsForPackageTargets({
										env: this.env,
										userId: input.userId,
										sourceId: input.sourceId,
										targets: input.targets,
									}),
							)
						: null
				for (const target of input.targets) {
					const alreadyBuilt =
						!input.force &&
						loadedByIdentity != null &&
						(yield* legacy('isPublishedPackageArtifactBuiltForCommit', () =>
							isPublishedPackageArtifactBuiltForCommit({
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
							}),
						))
					if (alreadyBuilt) {
						results.push({
							ok: true,
							message:
								'Published package artifact already built for this commit.',
							skipped: true,
							kvKey: null,
							target,
						})
						continue
					}
					remaining.push(target)
				}
				if (remaining.length === 0) {
					return {
						ok: true,
						message:
							'Published package artifacts already built for this commit.',
						results,
					}
				}
				const staged = yield* repoSessionIo('KV.get', () =>
					this.env.BUNDLE_ARTIFACTS_KV.get<{
						sourceFiles?: Record<string, string>
						publishedCommit?: string
					}>(input.stagingKey, 'json'),
				)
				const sourceFiles = staged?.sourceFiles
				if (!sourceFiles) {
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
				const rebuilt = yield* Effect.gen({ self: this }, function* () {
					const source = yield* this.resolvePublishSource({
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
					yield* this.assertPublishedCommitUnchanged({
						source,
						publishedCommit: input.publishedCommit,
					})
					const savedPackage = yield* legacy('getSavedPackageById', () =>
						getSavedPackageById(this.env.APP_DB, {
							userId: input.userId,
							packageId: source.entity_id,
						}),
					)
					if (!savedPackage) {
						const message = `Saved package "${source.entity_id}" was not found.`
						results.push(...failTargets(remaining, message))
						return { ok: false, message, results }
					}
					const prepareCache: PreparedKodyGraphCache = new Map()
					const persisted =
						yield* this.persistPublishedPackageArtifactTargetsFromFiles({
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
							...(isUserCodeError(outcome.error)
								? { callerFailure: true }
								: {}),
							target: outcome.target,
						})
					}
				}).pipe(
					Effect.catchCause((cause) =>
						Effect.sync(() => {
							const message = getErrorMessage(Cause.squash(cause))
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
						}),
					),
				)
				if (rebuilt) return rebuilt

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
			}),
		)
	}

	/**
	 * Publish offload commit step: verify a sealed upload against this
	 * published commit and write its targets like a rebuild would. See
	 * `#worker/publish-offload/persist-uploaded.ts`.
	 */
	persistUploadedPublishBuild(input: {
		sessionId?: string
		sourceId: string
		userId: OwnerId
		publishedCommit: string
		buildId: string
		diagnosticsId?: string
		baseUrl?: string
	}): Promise<PersistUploadedPublishBuildResult> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				PersistUploadedPublishBuildResult,
				unknown
			> {
				const source = yield* this.resolvePublishSource(input)
				if (source.entity_kind !== 'package') {
					return yield* Effect.fail(
						new Error('Only packages can publish a build.'),
					)
				}
				yield* this.assertPublishedCommitUnchanged({
					source,
					publishedCommit: input.publishedCommit,
				})
				const savedPackage = yield* legacy('getSavedPackageById', () =>
					getSavedPackageById(this.env.APP_DB, {
						userId: input.userId,
						packageId: source.entity_id,
					}),
				)
				if (!savedPackage) {
					return yield* Effect.fail(
						new Error(`Saved package "${source.entity_id}" was not found.`),
					)
				}
				const sourceAtCommit = {
					...source,
					published_commit: input.publishedCommit,
				}
				// The snapshot is already `.kodyignore`-filtered; the workspace
				// fallback is not, and the builder's manifest never has ignored files.
				const sourceFiles = omitKodyIgnoredFiles(
					yield* this.collectSourceFilesForPublishedArtifactRebuild(
						source,
						input.publishedCommit,
					),
					source.source_root,
				)
				const targets =
					yield* this.listPackageArtifactTargetsForSource(sourceAtCommit)
				const baseUrl = input.baseUrl ?? source.source_root
				const { persistUploadedPublishBuild } = yield* repoSessionIo(
					'import.#worker/publish-offload/persist-uploaded.ts',
					() => import('#worker/publish-offload/persist-uploaded.ts'),
				)
				const { diagnosticsId } = input
				const largest: LinkedPublishArtifactSizes['largest'] = []
				let count = 0
				return yield* legacy('persistUploadedPublishBuild', () =>
					persistUploadedPublishBuild({
						env: this.env,
						buildId: input.buildId,
						baseUrl,
						userId: input.userId,
						source: sourceAtCommit,
						savedPackage,
						publishedCommit: input.publishedCommit,
						sourceFiles,
						targets,
						onLinkedArtifact: diagnosticsId
							? (artifact) =>
									runEdge(
										Effect.gen({ self: this }, function* () {
											count++
											largest.push(artifact)
											largest.sort((a, b) => b.bytes - a.bytes)
											largest.splice(6)
											// Keep one bounded checkpoint. The caller reads it after an
											// isolate reset, and only for its own attempt.
											yield* repoSessionIo('RepoSession.storage.put', () =>
												this.ctx.storage.put(linkedPublishSizesStorageKey, {
													diagnosticsId,
													sizes: { count, largest },
												}),
											).pipe(Effect.ignore)
										}),
									)
							: undefined,
					}),
				)
			}),
		)
	}

	getLinkedPublishArtifactSizes(
		diagnosticsId: string,
	): Promise<LinkedPublishArtifactSizes | null> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				LinkedPublishArtifactSizes | null,
				unknown
			> {
				const checkpoint = yield* repoSessionIo('RepoSession.storage.get', () =>
					this.ctx.storage.get<{
						diagnosticsId: string
						sizes: LinkedPublishArtifactSizes
					}>(linkedPublishSizesStorageKey),
				)
				return checkpoint?.diagnosticsId === diagnosticsId
					? checkpoint.sizes
					: null
			}),
		)
	}

	rebuildPublishedPackageArtifact(input: {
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
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				{
					ok: true
					target: PublishedPackageArtifactBuildTarget
					kvKey: string | null
				},
				unknown
			> {
				const source = yield* this.resolvePublishSource(input)
				if (source.entity_kind !== 'package') {
					return yield* Effect.fail(
						new Error(
							'Published bundle artifacts can only be rebuilt for packages.',
						),
					)
				}
				yield* this.assertPublishedCommitUnchanged({
					source,
					publishedCommit: input.publishedCommit,
				})
				const savedPackage = yield* legacy('getSavedPackageById', () =>
					getSavedPackageById(this.env.APP_DB, {
						userId: input.userId,
						packageId: source.entity_id,
					}),
				)
				if (!savedPackage) {
					return yield* Effect.fail(
						new Error(`Saved package "${source.entity_id}" was not found.`),
					)
				}
				const sourceFiles =
					yield* this.collectSourceFilesForPublishedArtifactRebuild(
						source,
						input.publishedCommit,
					)
				// Re-check immediately before persist: staging/collection is not
				// atomic with a concurrent publish updating the source row.
				const freshSource = yield* this.resolvePublishSource(input)
				yield* this.assertPublishedCommitUnchanged({
					source: freshSource,
					publishedCommit: input.publishedCommit,
				})
				const kvKey =
					yield* this.persistPublishedPackageArtifactTargetFromFiles({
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
			}),
		)
	}

	private persistPublishedPackageArtifactTargetFromFiles(input: {
		source: EntitySourceRow
		savedPackage: SavedPackageRecord
		userId: OwnerId
		publishedCommit: string
		target: PublishedPackageArtifactBuildTarget
		baseUrl?: string
		sourceFiles: Record<string, string>
		prepareCache?: PreparedKodyGraphCache
	}) {
		return Effect.gen({ self: this }, function* () {
			const sourceAtPublishedCommit = {
				...input.source,
				published_commit: input.publishedCommit,
			}
			const {
				buildKodyAppBundle,
				buildKodyAppClientBundle,
				buildKodyModuleBundle,
				buildKodyImportableModuleBundle,
			} = yield* repoSessionIo(
				'import.#worker/package-runtime/module-graph.ts',
				() => import('#worker/package-runtime/module-graph.ts'),
			)
			const prepareCache = input.prepareCache ?? new Map()
			return yield* legacy('persistPublishedPackageArtifactTarget', () =>
				persistPublishedPackageArtifactTarget({
					env: this.env,
					userId: input.userId,
					source: sourceAtPublishedCommit,
					savedPackage: input.savedPackage,
					target: input.target,
					buildAppBundle: ({ entryPoint }) =>
						runEdge(
							legacy('buildKodyAppBundle', () =>
								buildKodyAppBundle({
									env: this.env,
									baseUrl: input.baseUrl ?? input.source.source_root,
									userId: input.userId,
									sourceFiles: input.sourceFiles,
									entryPoint,
									rootPackageId: input.savedPackage.id,
									cacheKey: null,
									prepareCache,
								}),
							),
						),
					buildAppClientBundle: ({ entryPoint }) =>
						runEdge(
							legacy('buildKodyAppClientBundle', () =>
								buildKodyAppClientBundle({
									env: this.env,
									sourceFiles: input.sourceFiles,
									entryPoint,
								}),
							),
						),
					buildModuleBundle: ({ entryPoint }) =>
						runEdge(
							legacy('buildKodyModuleBundle', () =>
								buildKodyModuleBundle({
									env: this.env,
									baseUrl: input.baseUrl ?? input.source.source_root,
									userId: input.userId,
									sourceFiles: input.sourceFiles,
									entryPoint,
									rootPackageId: input.savedPackage.id,
									prepareCache,
								}),
							),
						),
					buildImportableModuleBundle: ({ entryPoint }) =>
						runEdge(
							legacy('buildKodyImportableModuleBundle', () =>
								buildKodyImportableModuleBundle({
									env: this.env,
									baseUrl: input.baseUrl ?? input.source.source_root,
									userId: input.userId,
									sourceFiles: input.sourceFiles,
									entryPoint,
									rootPackageId: input.savedPackage.id,
									prepareCache,
								}),
							),
						),
				}),
			)
		})
	}

	/**
	 * The bundle builders the published artifact rebuild uses. `packageCheck`
	 * builds through the same ones (without a package id for a package that
	 * was never published) so a dev check hits the rebuild's bundling.
	 */
	private publishedPackageArtifactBuilders(input: {
		userId: OwnerId
		baseUrl: string
		sourceFiles: Record<string, string>
		rootPackageId?: string
		prepareCache: PreparedKodyGraphCache
	}): Effect.Effect<PublishedPackageArtifactBuilders, unknown> {
		return Effect.gen({ self: this }, function* (): Effect.fn.Return<
			PublishedPackageArtifactBuilders,
			unknown
		> {
			const {
				buildKodyAppBundle,
				buildKodyAppClientBundle,
				buildKodyModuleBundle,
				buildKodyImportableModuleBundle,
			} = yield* repoSessionIo(
				'import.#worker/package-runtime/module-graph.ts',
				() => import('#worker/package-runtime/module-graph.ts'),
			)
			const shared = {
				env: this.env,
				baseUrl: input.baseUrl,
				userId: input.userId,
				sourceFiles: input.sourceFiles,
				...(input.rootPackageId ? { rootPackageId: input.rootPackageId } : {}),
				prepareCache: input.prepareCache,
			}
			return memoizePublishedPackageArtifactBuilders({
				buildAppBundle: ({ entryPoint }) =>
					runEdge(
						legacy('buildKodyAppBundle', () =>
							buildKodyAppBundle({ ...shared, entryPoint, cacheKey: null }),
						),
					),
				buildAppClientBundle: ({ entryPoint }) =>
					runEdge(
						legacy('buildKodyAppClientBundle', () =>
							buildKodyAppClientBundle({
								env: this.env,
								sourceFiles: input.sourceFiles,
								entryPoint,
							}),
						),
					),
				buildModuleBundle: ({ entryPoint }) =>
					runEdge(
						legacy('buildKodyModuleBundle', () =>
							buildKodyModuleBundle({ ...shared, entryPoint }),
						),
					),
				buildImportableModuleBundle: ({ entryPoint }) =>
					runEdge(
						legacy('buildKodyImportableModuleBundle', () =>
							buildKodyImportableModuleBundle({ ...shared, entryPoint }),
						),
					),
			})
		})
	}

	/**
	 * `POST /v1/local-execute/package-graph` build in this throwaway isolate,
	 * so a large package can exceed the isolate limits without resetting the
	 * API isolate (`#worker/package-runtime/isolated-local-execute-package-graph.ts`).
	 */
	buildIsolatedLocalExecutePackageGraph(
		input: IsolatedLocalExecutePackageGraphRequest,
	): Promise<IsolatedLocalExecutePackageGraphOutcome> {
		return runEdge(
			legacy('runIsolatedLocalExecutePackageGraphBuild', () =>
				runIsolatedLocalExecutePackageGraphBuild(this.env, input),
			),
		)
	}

	/**
	 * An invocation's missing module artifact, rebuilt in this throwaway
	 * isolate so a large package cannot reset the isolate that jobs, webhooks,
	 * and requests share (`#worker/package-invocations/module-artifacts.ts`).
	 */
	rebuildIsolatedModuleArtifact(
		input: IsolatedModuleArtifactRebuildRequest,
	): Promise<IsolatedModuleArtifactRebuildOutcome> {
		return runEdge(
			legacy('runIsolatedModuleArtifactRebuild', () =>
				runIsolatedModuleArtifactRebuild(this.env, input),
			),
		)
	}

	/**
	 * One package of the credential stamp fleet scan in this throwaway
	 * isolate, so a large package source cannot reset the caller's isolate
	 * (`#worker/credentials/credential-stamp-fleet.ts`).
	 */
	scanIsolatedCredentialStampFleetPackage(
		input: IsolatedCredentialStampFleetPackageRequest,
	): Promise<IsolatedCredentialStampFleetPackageResult> {
		return runEdge(
			legacy('runIsolatedCredentialStampFleetPackage', () =>
				runIsolatedCredentialStampFleetPackage(this.env, input),
			),
		)
	}

	/**
	 * Hosted execute's module bundle in this throwaway isolate, so a large
	 * import can exceed the isolate limits without resetting the caller's
	 * isolate (`#worker/package-runtime/isolated-execute-bundle.ts`).
	 */
	buildIsolatedExecuteBundle(
		input: IsolatedExecuteBundleRequest,
	): Promise<IsolatedExecuteBundleOutcome> {
		return runEdge(
			legacy('runIsolatedExecuteBundleBuild', () =>
				runIsolatedExecuteBundleBuild(this.env, input),
			),
		)
	}

	/**
	 * `packageCheck`'s stand-in for {@link runIsolatedArtifactRebuild}: builds
	 * one chunk of artifact targets from the staged files in this throwaway
	 * isolate with the rebuild's builders, and saves nothing.
	 */
	runIsolatedArtifactBuildCheck(
		input: IsolatedArtifactBuildCheckRequest,
	): Promise<IsolatedArtifactRebuildOutcome> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const failAll = (message: string): IsolatedArtifactRebuildOutcome => ({
					ok: false,
					message,
					results: input.targets.map((target) => ({
						ok: false,
						message,
						target,
					})),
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
				const staged = yield* repoSessionIo(
					'KV.get.isolatedArtifactBuildCheck',
					() =>
						this.env.BUNDLE_ARTIFACTS_KV.get<{
							sourceFiles?: Record<string, string>
						}>(input.stagingKey, 'json'),
				)
				const sourceFiles = staged?.sourceFiles
				if (!sourceFiles) {
					return failAll(
						'Isolated artifact build check staging data expired or is missing; run the check again.',
					)
				}
				const builders = yield* this.publishedPackageArtifactBuilders({
					userId: input.userId,
					baseUrl: input.baseUrl,
					sourceFiles,
					...(input.rootPackageId
						? { rootPackageId: input.rootPackageId }
						: {}),
					prepareCache: new Map(),
				})
				const results: Array<IsolatedArtifactRebuildTargetResult> = []
				for (const target of input.targets) {
					const outcome = yield* Effect.result(
						legacy('buildPublishedPackageArtifactTargetBundle', () =>
							buildPublishedPackageArtifactTargetBundle({
								...builders,
								target,
							}),
						),
					)
					if (Result.isFailure(outcome)) {
						const error = outcome.failure
						results.push({
							ok: false,
							message: artifactBuildFailureMessage(
								getErrorMessage(error),
								'check',
							),
							...(isUserCodeError(error) ? { callerFailure: true } : {}),
							target,
						})
					} else {
						results.push({ ok: true, message: 'Built.', target })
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
			}),
		)
	}

	/**
	 * `packageCheck`'s unchanged-artifact scan for the staged files, in this
	 * throwaway isolate: it holds every current artifact, the published
	 * snapshot, and the parsed imports of both trees at once.
	 */
	runIsolatedArtifactReuseScan(
		input: IsolatedArtifactReuseScanRequest,
	): Promise<IsolatedArtifactReuseScanOutcome> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				IsolatedArtifactReuseScanOutcome,
				unknown
			> {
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
				const staged = yield* repoSessionIo('KV.get', () =>
					this.env.BUNDLE_ARTIFACTS_KV.get<{
						sourceFiles?: Record<string, string>
					}>(input.stagingKey, 'json'),
				)
				const sourceFiles = staged?.sourceFiles
				if (!sourceFiles) {
					return {
						ok: false,
						message:
							'Isolated artifact reuse scan staging data expired or is missing; run the check again.',
					}
				}
				const reusable = yield* legacy(
					'publishedPackageArtifactTargetsReusableForFiles',
					() =>
						publishedPackageArtifactTargetsReusableForFiles({
							env: this.env,
							userId: input.userId,
							source: input.source,
							targets: input.targets,
							files: sourceFiles,
						}),
				)
				return {
					ok: true,
					reusableIndexes: input.targets.flatMap((target, index) =>
						reusable.has(target) ? [index] : [],
					),
				}
			}),
		)
	}

	private persistPublishedPackageArtifactTargetsFromFiles(input: {
		source: EntitySourceRow
		savedPackage: SavedPackageRecord
		userId: OwnerId
		publishedCommit: string
		targets: ReadonlyArray<PublishedPackageArtifactBuildTarget>
		baseUrl?: string
		sourceFiles: Record<string, string>
		prepareCache?: PreparedKodyGraphCache
	}) {
		return Effect.gen({ self: this }, function* () {
			if (input.targets.length === 0) return []
			const sourceAtPublishedCommit = {
				...input.source,
				published_commit: input.publishedCommit,
			}
			const builders = yield* this.publishedPackageArtifactBuilders({
				userId: input.userId,
				baseUrl: input.baseUrl ?? input.source.source_root,
				sourceFiles: input.sourceFiles,
				rootPackageId: input.savedPackage.id,
				prepareCache: input.prepareCache ?? new Map(),
			})
			if (input.targets.length === 1) {
				const target = input.targets[0]!
				return yield* legacy('persistPublishedPackageArtifactTarget', () =>
					persistPublishedPackageArtifactTarget({
						env: this.env,
						userId: input.userId,
						source: sourceAtPublishedCommit,
						savedPackage: input.savedPackage,
						target,
						...builders,
					}),
				).pipe(
					Effect.match({
						onSuccess: (kvKey) => [{ ok: true as const, target, kvKey }],
						onFailure: (error) => [{ ok: false as const, target, error }],
					}),
				)
			}
			return yield* legacy('persistPublishedPackageArtifactTargets', () =>
				persistPublishedPackageArtifactTargets({
					env: this.env,
					userId: input.userId,
					source: sourceAtPublishedCommit,
					savedPackage: input.savedPackage,
					targets: input.targets,
					...builders,
				}),
			)
		})
	}

	rebaseSession(input: {
		sessionId: string
		userId: OwnerId
	}): Promise<RepoSessionRebaseResult> {
		return runEdge(
			Effect.gen({ self: this }, function* (): Effect.fn.Return<
				RepoSessionRebaseResult,
				unknown
			> {
				const { sessionRow, source, sessionAccess } =
					yield* this.getSessionState(input.sessionId, input.userId)
				const sessionBranch = sessionRow.session_branch
				yield* this.attachHeadToSessionBranch(sessionBranch)
				// Uncommitted edits are the agent's in-progress work (publish commits
				// them too). Commit them first so the merge carries them onto the
				// latest source instead of a checkout refusing to overwrite them.
				yield* this.commitIfDirty(
					`Save repo session ${sessionRow.id} changes before rebase`,
				)
				const { git, http } = yield* legacy('loadIsomorphicGit', () =>
					loadIsomorphicGit(),
				)
				const fetchAuth = buildArtifactsGitAuth({ token: sessionAccess.token })
				const { fetchHead } = yield* repoSessionIo('Git.fetch', () =>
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
					return yield* Effect.fail(
						new Error(
							`Source branch "${sessionRow.source_branch}" was not found on the session remote.`,
						),
					)
				}
				// Merge into the session branch, never the local source branch, so
				// later commits stay on the branch publish pushes.
				yield* mergeSourceIntoSessionBranch({
					git,
					fs: this.rawGitFileSystem,
					dir: repoSessionWorkspacePrefix,
					sessionBranch,
					sourceBranch: sessionRow.source_branch,
					sourceCommit: fetchHead,
					author: sessionCommitAuthor,
				})
				const headCommit = yield* this.getHeadCommit()
				// Session branches are ephemeral workspace state; pull/merge can rewrite
				// history, so force-push the session ref (never the source branch).
				yield* this.ensureGit().pipe(
					Effect.flatMap((git) =>
						repoSessionIo('Git.push', () =>
							git.push({
								dir: repoSessionWorkspacePrefix,
								remote: 'origin',
								ref: sessionBranch,
								force: true,
								...buildArtifactsGitAuth({ token: sessionAccess.token }),
							}),
						),
					),
				)
				// Resolve the live head exactly once so the persisted base_commit and
				// the returned baseCommit cannot diverge when a push lands in between.
				// Packages stay on D1 published_commit: Artifacts HEAD can include
				// unpublished git-lane pushes that must not become the session base.
				const rebasedBaseCommit =
					source.entity_kind === 'repo'
						? ((yield* resolveLiveSourceHeadCommit(this.env, source)) ?? '')
						: (source.published_commit ?? '')
				yield* updateRepoSession(this.env, {
					id: sessionRow.id,
					userId: sessionRow.user_id,
					baseCommit: rebasedBaseCommit,
					lastCheckpointCommit: headCommit,
					lastCheckpointAt: yield* nowIso(),
				})
				this.refreshStoredEstimate(sessionRow.id, sessionRow.user_id)
				return {
					ok: true,
					sessionId: sessionRow.id,
					baseCommit: rebasedBaseCommit,
					headCommit,
					merged: true,
				}
			}),
		)
	}

	private publishPlainRepoSession(input: {
		sessionRow: RepoSessionRow
		source: EntitySourceRow
		sessionAccess: { token: string; remote: string }
		commitMessage?: string
	}): Effect.Effect<RepoSessionPublishResult, unknown> {
		return Effect.gen({ self: this }, function* (): Effect.fn.Return<
			RepoSessionPublishResult,
			unknown
		> {
			const sessionBranch = input.sessionRow.session_branch
			const sourceRoot = resolveRepoWorkspacePath(
				input.sessionRow.source_root || repoSessionWorkspacePrefix,
				repoSessionWorkspacePrefix,
			)
			const walk = yield* legacy('runRepoSourceWalkChecks', () =>
				runRepoSourceWalkChecks({
					workspace: this.workspace,
					sourceRoot,
				}),
			)
			if (!walk.ok) {
				return {
					status: 'checks_outdated',
					sessionId: input.sessionRow.id,
					publishedCommit: null,
					message: walk.message,
				}
			}
			const liveHead = yield* resolveLiveSourceHeadCommit(
				this.env,
				input.source,
			)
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
			yield* this.attachHeadToSessionBranch(sessionBranch)
			const sessionHeadCommit =
				(yield* this.commitIfDirty(
					input.commitMessage?.trim() ||
						`Publish repo session ${input.sessionRow.id}`,
				)) ?? (yield* this.getHeadCommit())
			yield* this.ensureGit().pipe(
				Effect.flatMap((git) =>
					repoSessionIo('Git.push', () =>
						git.push({
							dir: repoSessionWorkspacePrefix,
							remote: 'origin',
							ref: sessionBranch,
							force: true,
							...buildArtifactsGitAuth({ token: input.sessionAccess.token }),
						}),
					),
				),
			)
			const push = yield* Effect.result(
				this.pushBranchToRemoteRef({
					branch: sessionBranch,
					remoteRef: input.sessionRow.source_branch,
					remote: input.sessionAccess.remote,
					token: input.sessionAccess.token,
					expectedCommit: sessionHeadCommit ?? input.sessionRow.base_commit,
				}),
			)
			if (Result.isFailure(push)) {
				const error = push.failure
				if (isGitPushNotFastForwardError(error)) {
					const refreshedHead = yield* resolveLiveSourceHeadCommit(
						this.env,
						input.source,
					)
					return this.buildPublishBaseMovedResult({
						sessionId: input.sessionRow.id,
						sessionBaseCommit: input.sessionRow.base_commit,
						currentPublishedCommit: refreshedHead ?? liveHead,
					})
				}
				return yield* Effect.fail(error)
			}
			const publishedCommit = sessionHeadCommit ?? input.sessionRow.base_commit
			yield* this.attachSourcePublishGitNote({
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
			yield* updateRepoSession(this.env, {
				id: input.sessionRow.id,
				userId: input.sessionRow.user_id,
				status: 'published',
				baseCommit: publishedCommit,
				lastCheckpointCommit: publishedCommit,
				lastCheckpointAt: yield* nowIso(),
				expiresAt: yield* buildPublishedSessionExpiresAt(),
			})
			yield* this.writeCachedSessionState({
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
			yield* this.releasePublishedSessionScratch(
				input.sessionRow.id,
				input.sessionRow.user_id,
			)
			return {
				status: 'ok',
				sessionId: input.sessionRow.id,
				publishedCommit,
				message: `Published plain repo session ${input.sessionRow.id} to ${input.source.repo_id}. ${publishedSessionScratchReleasedNotice}`,
			}
		})
	}

	/**
	 * Publish the session and record the attempt for `repoGetSession`
	 * `last_publish`, so a caller whose request failed (or whose connection
	 * dropped) can see whether anything was published.
	 */
	publishSession(
		input: RepoSessionPublishInput,
	): Promise<RepoSessionPublishResult> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const startedAt = yield* nowIso()
				this.publishesInFlight += 1
				const attempt = ++this.publishAttempts
				// An older overlapping publish must not overwrite the latest attempt.
				const writeOutcome = (value: RepoSessionLastPublish) =>
					Effect.suspend(() =>
						attempt === this.publishAttempts
							? this.writeLastPublish(value)
							: Effect.void,
					)
				yield* writeOutcome({
					state: 'running',
					started_at: startedAt,
					finished_at: null,
					published_commit: null,
					result_status: null,
					error_name: null,
					error_message: null,
				})
				const program = Effect.gen({ self: this }, function* () {
					const outcome = yield* Effect.exit(this.runPublishSession(input))
					if (Exit.isFailure(outcome)) {
						const error = Cause.squash(outcome.cause)
						yield* writeOutcome({
							state: 'failed',
							started_at: startedAt,
							finished_at: yield* nowIso(),
							published_commit: null,
							result_status: null,
							error_name: error instanceof Error ? error.name : 'Error',
							// Only messages known to be caller-safe; others may carry internals.
							error_message:
								readRemoteRefNotConfirmedError(error)?.message ?? null,
						})
						return yield* Effect.failCause(outcome.cause)
					}
					const result = outcome.value
					yield* writeOutcome({
						state:
							result.status !== 'ok'
								? 'not_published'
								: input.promotePublished === false
									? 'pushed'
									: 'published',
						started_at: startedAt,
						finished_at: yield* nowIso(),
						published_commit:
							result.status === 'ok' && input.promotePublished !== false
								? result.publishedCommit
								: null,
						result_status: result.status,
						error_name: null,
						error_message: null,
					})
					return result
				})
				return yield* program.pipe(
					Effect.ensuring(
						Effect.sync(() => {
							this.publishesInFlight -= 1
						}),
					),
				)
			}),
		)
	}

	private publishesInFlight = 0
	private publishAttempts = 0

	private writeLastPublish(value: RepoSessionLastPublish) {
		return repoSessionIo('RepoSession.storage.put.lastPublish', () =>
			this.ctx.storage.put(lastPublishStorageKey, value),
		).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.warn('repo session last_publish write failed', {
						scope: 'repo.last-publish-write',
						state: value.state,
						error: getErrorMessage(error),
					})
				}),
			),
		)
	}

	/** A `running` record this instance is not running was cut off by a reset. */
	private readLastPublish() {
		return Effect.gen({ self: this }, function* () {
			const stored =
				(yield* repoSessionIo('RepoSession.storage.get.lastPublish', () =>
					this.ctx.storage.get<RepoSessionLastPublish>(lastPublishStorageKey),
				)) ?? null
			if (stored?.state === 'running' && this.publishesInFlight === 0) {
				return { ...stored, state: 'interrupted' as const }
			}
			return stored
		})
	}

	private runPublishSession(
		input: RepoSessionPublishInput,
	): Effect.Effect<RepoSessionPublishResult, unknown> {
		return Effect.gen({ self: this }, function* (): Effect.fn.Return<
			RepoSessionPublishResult,
			unknown
		> {
			const { sessionRow, source, sessionAccess } = yield* this.getSessionState(
				input.sessionId,
				input.userId,
			)
			switch (source.entity_kind) {
				case 'repo':
					return yield* this.publishPlainRepoSession({
						sessionRow,
						source,
						sessionAccess,
						commitMessage: input.commitMessage,
					})
				case 'package':
					break
				default: {
					const entityKind: never = source.entity_kind
					return yield* Effect.fail(
						new Error(`Unsupported entity kind: ${String(entityKind)}`),
					)
				}
			}
			const sessionBranch = sessionRow.session_branch
			const checkStatus = yield* this.readCheckStatus()
			const workspaceSnapshot =
				yield* this.collectWorkspacePublishWorkTree(source)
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
				source.published_commit === (yield* this.getHeadCommit())
			// A source that has never published has no pointer to compare: its
			// base is the live head of its repo. The pointer is first written by
			// finalize, after the snapshot, so it never names a commit without one.
			const publishBase =
				source.published_commit ??
				(sessionRow.base_commit
					? yield* resolveLiveSourceHeadCommit(this.env, source)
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
				yield* assertPackageSourceOverwriteAllowed({
					env: this.env,
					userId: input.userId,
					source,
					operation: 'repo forced publish',
					confirmed: input.destructiveOverwriteConfirmed,
				})
			}
			if (source.entity_kind === 'package') {
				const afterContent = workspaceSnapshot.tree.files[source.manifest_path]
				if (typeof afterContent !== 'string') {
					return yield* Effect.fail(
						new Error(`Manifest "${source.manifest_path}" was not found.`),
					)
				}
				const beforeContent = yield* loadPriorPackageManifestContent({
					env: this.env,
					userId: input.userId,
					source,
				})
				assertPackagePrivateVisibilityChangeAllowed({
					beforeContent,
					afterContent,
					isNewPackage: false,
					operation: 'repo publish',
					confirmed: input.privateVisibilityChangeConfirmed,
				})
			}
			yield* this.attachHeadToSessionBranch(sessionBranch)
			// A re-run of a paused publish must publish the commit it paused on, so
			// it never mints a new history-replacing commit.
			const sessionHeadCommit =
				(yield* this.commitIfDirty(
					input.commitMessage?.trim() ||
						`Publish repo session ${input.sessionId}`,
					replaceHistory &&
						!resumingPublishedHead &&
						input.expectedHeadCommit === undefined
						? { replaceHistory: true }
						: undefined,
				)) ?? (yield* this.getHeadCommit())
			if (
				input.expectedHeadCommit !== undefined &&
				(sessionHeadCommit ?? sessionRow.base_commit) !==
					input.expectedHeadCommit
			) {
				return yield* Effect.fail(
					new Error(
						pausedSessionMovedMessage(
							input.sessionId,
							input.expectedHeadCommit,
						),
					),
				)
			}
			const sessionManifest = yield* this.readManifestFromWorkspace(
				source.manifest_path,
				input.expectedPackageScope,
			)
			yield* legacy('assertProfileCanPublishImports', () =>
				assertProfileCanPublishImports({
					env: this.env,
					request: input.publisherRequest,
					ownerUserId: input.userId,
					packageName: sessionManifest.name,
					dependencies: sessionManifest.kody?.dependencies,
				}),
			)
			yield* this.ensureGit().pipe(
				Effect.flatMap((git) =>
					repoSessionIo('Git.push', () =>
						git.push({
							dir: repoSessionWorkspacePrefix,
							remote: 'origin',
							ref: sessionBranch,
							force: true,
							...buildArtifactsGitAuth({ token: sessionAccess.token }),
						}),
					),
				),
			)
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
			const publishStagingKey = yield* publishWork.stage({
				userId: input.userId,
				tree: workspaceSnapshot.tree,
			})
			return yield* Effect.gen({ self: this }, function* () {
				const outcome = yield* Effect.exit(
					Effect.gen({ self: this }, function* (): Effect.fn.Return<
						RepoSessionPublishResult,
						unknown
					> {
						const work = bindPublishHeavyWork({
							runner: publishWork,
							stagingKey: publishStagingKey,
							userId: input.userId,
						})
						const {
							patternNotice,
							secretMountCompat,
							allowedPackagesPublishNotice,
						} = yield* repoSessionIo('PublishHeavyWork.loadNotices', () =>
							work.loadNotices({
								source,
								nextCommit: publishedCommit,
								baseUrl: getAppBaseUrl({ env: this.env }),
								includePatternNotice: true,
							}),
						)
						const credentialNotice =
							[patternNotice, secretMountCompat, allowedPackagesPublishNotice]
								.filter((notice): notice is string => Boolean(notice))
								.join('\n\n') || null
						const withCredentialNotice = (message: string) =>
							credentialNotice ? `${message}\n\n${credentialNotice}` : message
						const lockedPackage =
							source.entity_kind === 'package' &&
							input.allowLockedPublish !== true &&
							input.promotePublished !== false
								? yield* legacy('loadLockedSavedPackage', () =>
										loadLockedSavedPackage({
											db: this.env.APP_DB,
											userId: input.userId,
											packageId: source.entity_id,
										}),
									)
								: null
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
								: yield* repoSessionIo('PublishHeavyWork.requireApproval', () =>
										work.requireApproval({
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
													? {
															expectedPackageScope: input.expectedPackageScope,
														}
													: {}),
											},
										}),
									)
						if (approval) {
							yield* updateRepoSession(this.env, {
								id: sessionRow.id,
								userId: sessionRow.user_id,
								lastCheckpointCommit: publishedCommit,
								lastCheckpointAt: yield* nowIso(),
							})
							return {
								status: 'approval_required',
								sessionId: input.sessionId,
								publishedCommit: null,
								currentPublishedCommit: source.published_commit,
								message: approval.message,
								approval,
								credentialNotice,
							}
						}
						const forceSourcePush = input.force === true
						const push = yield* Effect.result(
							this.pushBranchToRemoteRef({
								branch: sessionBranch,
								remoteRef: sessionRow.source_branch,
								remote: sessionAccess.remote,
								token: sessionAccess.token,
								expectedCommit: publishedCommit,
								...(forceSourcePush ? { force: true } : {}),
							}),
						)
						if (Result.isFailure(push)) {
							const error = push.failure
							if (!forceSourcePush && isGitPushNotFastForwardError(error)) {
								const refreshedHead = yield* resolveLiveSourceHeadCommit(
									this.env,
									source,
								)
								return this.buildPublishBaseMovedResult({
									sessionId: input.sessionId,
									sessionBaseCommit: sessionRow.base_commit,
									currentPublishedCommit:
										refreshedHead ?? source.published_commit,
								})
							}
							return yield* Effect.fail(error)
						}
						if (input.promotePublished === false) {
							return {
								status: 'ok',
								sessionId: input.sessionId,
								publishedCommit,
								message: `Pushed session ${input.sessionId} to ${source.repo_id} without promoting published_commit.`,
							}
						}
						if (lockedPackage) {
							const error = createPackagePublishLockedError({
								savedPackage: lockedPackage,
								pendingCommit: publishedCommit,
								currentPublishedCommit: source.published_commit,
							})
							return {
								status: 'locked',
								sessionId: input.sessionId,
								publishedCommit: null,
								pendingCommit: publishedCommit,
								currentPublishedCommit: source.published_commit,
								packageId: lockedPackage.id,
								packageName: lockedPackage.name,
								message: error.message,
								credentialNotice,
							}
						}
						yield* legacy('finalizePublishedEntitySource', () =>
							finalizePublishedEntitySource({
								env: this.env,
								source,
								publishedCommit,
								work,
								baseUrl: source.source_root,
								rebuildPackageArtifacts: input.rebuildPackageArtifacts ?? true,
								allowLockedPublish: input.allowLockedPublish,
								actorUserId: input.requestedByUserId ?? undefined,
								actorProfileId:
									input.publisherRequest?.credential.profileId ?? null,
								// Omitted: a platform rewrite of code a person already published.
								publisherUnknown: input.requestedByUserId === null,
								...(resumingLiveCommit
									? { resumeInterruptedFinalize: true }
									: {}),
							}),
						)
						if (
							replaceHistory &&
							(!resumingLiveCommit || (yield* this.headCommitReplacedHistory()))
						) {
							yield* this.deleteAdvertisedSessionBranches({
								sessionBranch,
								remote: sessionAccess.remote,
								token: sessionAccess.token,
							})
						}
						if (
							!resumingLiveCommit ||
							(yield* this.publishGitNoteMissing(source, publishedCommit))
						) {
							yield* this.attachSourcePublishGitNote({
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
						yield* updateRepoSession(this.env, {
							id: sessionRow.id,
							userId: sessionRow.user_id,
							status: 'published',
							baseCommit: sessionHeadCommit ?? sessionRow.base_commit,
							lastCheckpointCommit: sessionHeadCommit,
							lastCheckpointAt: yield* nowIso(),
							expiresAt: yield* buildPublishedSessionExpiresAt(),
						})
						yield* this.writeCachedSessionState({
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
						yield* this.releasePublishedSessionScratch(
							sessionRow.id,
							sessionRow.user_id,
						)
						return {
							status: 'ok',
							sessionId: sessionRow.id,
							publishedCommit: sessionHeadCommit ?? sessionRow.base_commit,
							message: withCredentialNotice(
								`Published session ${sessionRow.id} to ${source.repo_id}. ${publishedSessionScratchReleasedNotice}`,
							),
						}
					}),
				)
				yield* publishWork.discard(publishStagingKey)
				return Exit.isSuccess(outcome)
					? outcome.value
					: yield* Effect.failCause(outcome.cause)
			})
		})
	}

	/**
	 * In-memory clone of one source commit, the workspace publish checks read.
	 * Shared by {@link publishFromExternalRef} and {@link checkExternalRef} so
	 * the approve-publish preview checks exactly what Promote will check.
	 */
	private cloneExternalRefForPublish(input: {
		source: EntitySourceRow
		commit: string
		branch?: string
		expectedHead?: string | null
		phaseTimings: PublishPhaseTimings
	}) {
		return Effect.gen({ self: this }, function* () {
			const { source } = input
			const sourceRepo = yield* legacy('resolveArtifactSourceRepo', () =>
				resolveArtifactSourceRepo(this.env, source.repo_id),
			)
			const sourceInfo = yield* repoSessionIo('ArtifactSourceRepo.info', () =>
				sourceRepo.info(),
			)
			const sourceAccess = yield* ensureArtifactRepoRemote({
				repo: sourceRepo,
				scope: 'read',
			})
			const targetBranch =
				input.branch ?? sourceInfo?.defaultBranch ?? defaultSessionBranch
			// In-memory clone: publish verification does not need the session
			// Durable Object workspace (KODY-CLOUDFLARE-57).
			const { value: publishClone } = yield* timePublishExternalPushPhase(
				{ phase: 'clone', sourceId: source.id, timings: input.phaseTimings },
				() =>
					runEdge(
						Effect.gen(function* () {
							const cloned = yield* legacy(
								'cloneExternalPublishWorkspace',
								() =>
									cloneExternalPublishWorkspace({
										remote: sourceAccess.remote,
										token: sourceAccess.token,
										branch: targetBranch,
										checkoutCommit: input.commit,
									}),
							)
							// Race protection without a second Artifacts REST HEAD resolve:
							// the single-branch clone tip is the remote branch tip (default
							// branch unless `branch` is set) at clone time. Compare it to the worker-resolved expectedHead
							// before publish.
							if (input.expectedHead) {
								const clonedHead = cloned.headCommit
								if (clonedHead !== input.expectedHead) {
									return yield* Effect.fail(
										new Error(
											buildArtifactsHeadChangedBeforePublishMessage(
												input.expectedHead,
												clonedHead ?? 'unknown',
											),
										),
									)
								}
							}
							return cloned
						}),
					),
			).pipe(
				Effect.mapError((error) => {
					const classified = classifyExternalPublishCloneError(
						error,
						input.commit,
					)
					switch (classified.kind) {
						case 'rethrow':
							return error
						case 'unknown_commit':
							return classified.error
						case 'storage':
							return new Error(
								buildWorkspaceSqliteTooBigCallerMessage(
									'packagePublishExternalPush',
								),
								{ cause: error },
							)
						case 'source_recovery':
							return new Error(
								buildSourceRecoveryProblemMessage({
									source,
									operation: 'packagePublishExternalPush',
									reason: classified.reason,
								}),
								{ cause: error },
							)
						default: {
							const exhaustive: never = classified
							return new Error(
								`Unhandled external publish clone failure: ${String(exhaustive)}`,
							)
						}
					}
				}),
			)
			return { sourceRepo, publishClone }
		})
	}

	/**
	 * Run the authoring publish checks on one pushed commit without publishing,
	 * moving HEAD, or touching the session workspace. The approve-publish page
	 * calls this so a failing commit shows its failures before Promote.
	 */
	checkExternalRef(input: {
		sourceId: string
		userId: OwnerId
		commit: string
		baseUrl?: string
		expectedPackageScope?: string
	}): Promise<RepoExternalRefCheckResult> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const source = yield* legacy('getEntitySourceById', () =>
					getEntitySourceById(this.env.APP_DB, input.sourceId),
				)
				if (!source || source.user_id !== input.userId) {
					return yield* Effect.fail(
						new Error('Repo source was not found for this user.'),
					)
				}
				if (source.entity_kind !== 'package') {
					return yield* Effect.fail(
						new Error('Publish checks run on packages only.'),
					)
				}
				// Clone and checks each run on a throwaway isolate, never here.
				const runner = this.publishWorkRunner()
				const cloned = yield* runner.cloneExternalRef({
					userId: input.userId,
					source,
					commit: input.commit,
					previousCommit: null,
				})
				const work = bindPublishHeavyWork({
					runner,
					stagingKey: cloned.stagingKey,
					userId: input.userId,
				})
				const result = yield* Effect.exit(
					repoSessionIo('PublishHeavyWork.runChecks', () =>
						work.runChecks({
							mode: 'authoring',
							manifestPath: source.manifest_path,
							sourceRoot: source.source_root || '/',
							baseUrl: input.baseUrl ?? source.source_root,
							sourceId: source.id,
							...(input.expectedPackageScope !== undefined
								? { expectedPackageScope: input.expectedPackageScope }
								: {}),
						}),
					),
				)
				yield* runner.discard(cloned.stagingKey)
				if (!runner.isolated) yield* this.clearCheckStep()
				const checks = Exit.isSuccess(result)
					? result.value
					: yield* Effect.failCause(result.cause)
				return {
					commit: input.commit,
					ok: checks.ok,
					results: checks.results,
				}
			}),
		)
	}

	/** True only when the note is known to be absent; the note write is a force push. */
	private publishGitNoteMissing(source: EntitySourceRow, commit: string) {
		return readPublishGitNoteFromArtifactsRepo({
			env: this.env,
			repoId: source.repo_id,
			commitOid: commit,
		}).pipe(
			Effect.map((existing) => !existing.found),
			Effect.catch((error) =>
				Effect.sync(() => {
					console.warn('publish_git_note read failed', {
						scope: 'repo.publish-git-note-read',
						sourceId: source.id,
						commit,
						error: getErrorMessage(error),
					})
					return false
				}),
			),
		)
	}

	private attachExternalPublishGitNote(note: {
		source: EntitySourceRow
		commit: string
		sessionId: string
		previousPublishedCommit: string | null
		checks: KodyPublishGitNoteChecks | null
	}) {
		const { source } = note
		return Effect.gen({ self: this }, function* () {
			const sourceRepo = yield* legacy('resolveArtifactSourceRepo', () =>
				resolveArtifactSourceRepo(this.env, source.repo_id),
			)
			const sourceWriteAccess = yield* ensureArtifactRepoRemote({
				repo: sourceRepo,
				scope: 'write',
				pendingReconcile: buildPendingExternalReconcile(
					this.env.APP_DB,
					source,
				),
			})
			// Fresh workspace: the clone lived in a throwaway isolate.
			const noteWorkspace = createEphemeralGitWorkspace()
			yield* attachPublishGitNoteBestEffort({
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
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(() => {
					const error = Cause.squash(cause)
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
				}),
			),
		)
	}

	publishFromExternalRef(input: {
		sessionId: string
		sourceId: string
		userId: OwnerId
		newCommit: string
		/** Branch holding `newCommit` when it is not on the default branch. */
		branch?: string
		expectedHead?: string | null
		allowForce?: boolean
		destructiveOverwriteConfirmed?: boolean
		baseUrl?: string
		rebuildPackageArtifacts?: boolean
		expectedPackageScope?: string
		allowLockedPublish?: boolean
		credentialNeedsApproved?: boolean
		requestedByUserId?: string | null
		publisherRequest?: RequestContext | null
		deferBundleCheckToRebuild?: boolean
		uploadedBuildId?: string
		resumeFinalize?: boolean
	}): Promise<RepoExternalPublishResult> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const source = yield* legacy('getEntitySourceById', () =>
					getEntitySourceById(this.env.APP_DB, input.sourceId),
				)
				if (!source || source.user_id !== input.userId) {
					return yield* Effect.fail(
						new Error('Repo source was not found for this user.'),
					)
				}
				const phaseTimings: PublishPhaseTimings = {}
				// Clone, checks, credential scans, and finalize each run on a fresh
				// throwaway isolate over one staged tree; this Durable Object only
				// coordinates (kody-hq/kody#4078).
				const runner = this.publishWorkRunner(Boolean(input.uploadedBuildId))
				const recordCheckStep = runner.isolated
					? null
					: this.checkStepRecorder()
				const cloned = yield* runner.cloneExternalRef({
					userId: input.userId,
					source,
					commit: input.newCommit,
					...(input.branch ? { branch: input.branch } : {}),
					expectedHead: input.expectedHead,
					previousCommit: source.published_commit,
				})
				Object.assign(phaseTimings, cloned.phaseTimings)
				const runId = crypto.randomUUID()
				const work = bindPublishHeavyWork({
					runner,
					stagingKey: cloned.stagingKey,
					userId: input.userId,
				})
				const outcome = yield* Effect.exit(
					Effect.gen({ self: this }, function* () {
						const published = yield* Effect.exit(
							legacy('publishExternalRefSource', () =>
								publishExternalRefSource({
									env: this.env,
									sourceId: source.id,
									userId: input.userId,
									newCommit: input.newCommit,
									runId,
									isFastForward: ({ previousCommit }) =>
										runEdge(
											Effect.suspend(() => {
												// Ancestry was settled in the clone isolate against the published
												// commit read before cloning.
												if (
													previousCommit !== source.published_commit ||
													cloned.isFastForward === null
												) {
													return Effect.fail(
														new Error(
															buildPublishedCommitMovedDuringPublishMessage(),
														),
													)
												}
												return Effect.succeed(cloned.isFastForward)
											}),
										),
									allowForce: input.allowForce,
									destructiveOverwriteConfirmed:
										input.destructiveOverwriteConfirmed,
									work,
									baseUrl: input.baseUrl ?? source.source_root,
									rebuildPackageArtifacts:
										input.rebuildPackageArtifacts ?? true,
									expectedPackageScope: input.expectedPackageScope,
									allowLockedPublish: input.allowLockedPublish,
									credentialNeedsApproved: input.credentialNeedsApproved,
									requestedByUserId: input.requestedByUserId,
									publisherRequest: input.publisherRequest ?? null,
									phaseTimings,
									...(recordCheckStep ? { onCheckStep: recordCheckStep } : {}),
									...(input.deferBundleCheckToRebuild
										? { deferBundleCheckToRebuild: true }
										: {}),
									...(input.uploadedBuildId
										? { uploadedBuildId: input.uploadedBuildId }
										: {}),
									...(input.resumeFinalize ? { resumeFinalize: true } : {}),
								}),
							),
						)
						yield* this.clearCheckStep()
						const publishResult = Exit.isSuccess(published)
							? published.value
							: yield* Effect.failCause(published.cause)
						if (publishResult.status === 'already_published') {
							// D1 stays a no-op (overlapping inline + durable escalation). The
							// snapshot is rewritten only when missing or stale for this tip.
							const publishedCommit = publishResult.published_commit
							const { forceArtifactRebuild } = publishedCommit
								? yield* repoSessionIo(
										'PublishHeavyWork.refreshAlreadyPublishedSnapshot',
										() =>
											work.refreshAlreadyPublishedSnapshot({
												source,
												publishedCommit,
											}),
									).pipe(
										Effect.tapError((error) =>
											Effect.sync(() => {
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
												console.warn(
													'already_published snapshot refresh failed',
													{
														scope:
															'repo.publishFromExternalRef.refresh-already-published-snapshot',
														sourceId: source.id,
														commit: input.newCommit,
														error: getErrorMessage(error),
													},
												)
											}),
										),
									)
								: { forceArtifactRebuild: false }
							// checks_rerun means this request finished the live tip's finalize.
							// An interrupted publish never attached its note; a stale-checker
							// rerun already has one, which must not be overwritten.
							if (
								publishResult.checks_rerun &&
								publishResult.published_commit &&
								(yield* this.publishGitNoteMissing(
									source,
									publishResult.published_commit,
								))
							) {
								yield* this.attachExternalPublishGitNote({
									source,
									commit: publishResult.published_commit,
									sessionId: input.sessionId,
									previousPublishedCommit: null,
									checks: {
										runId,
										treeHash: null,
										checkedAt: yield* nowIso(),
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
							yield* this.attachExternalPublishGitNote({
								source,
								commit: input.newCommit,
								sessionId: input.sessionId,
								previousPublishedCommit: publishResult.previous_commit,
								checks: {
									runId,
									treeHash: null,
									checkedAt: yield* nowIso(),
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
					}),
				)
				yield* runner.discard(cloned.stagingKey)
				return Exit.isSuccess(outcome)
					? outcome.value
					: yield* Effect.failCause(outcome.cause)
			}),
		)
	}
}

export const RepoSession = Sentry.instrumentDurableObjectWithSentry(
	(env: Env) => buildSentryOptions(env),
	RepoSessionBase,
)

export function repoSessionRpc(env: Env, sessionId: string) {
	return createRepoSessionRpc(env, sessionId)
}
