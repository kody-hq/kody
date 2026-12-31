import type { BuildCheckContext } from '#worker/run-records/build-progress.ts'
import type { PublisherAssets } from '#worker/publish-offload/asset-upload.ts'
import type {
	PackageCheckPrepareRequest,
	PackageCheckPrepareResult,
} from './package-check-upload.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { StageUploadedPublishBuildResult } from '#worker/publish-offload/types.ts'
import type { ArtifactBootstrapAccess } from './artifacts.ts'
import type { PublishedPackageArtifactBuildTarget } from '#worker/package-runtime/published-bundle-artifacts.ts'
import { repoSessionDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import type {
	IsolatedArtifactRebuildOutcome,
	IsolatedArtifactRebuildRequest,
} from './isolated-artifact-rebuild.ts'
import type {
	IsolatedCheckPhaseOutcome,
	IsolatedCheckPhaseRequest,
} from './isolated-check-phases.ts'
import type {
	RepoSourceBootstrapResult,
	RepoSearchMode,
	RepoSearchOutputMode,
	RepoSessionApplyEditsResult,
	RepoSessionCheckRun,
	RepoSessionCheckStatus,
	RepoSessionDiscardResult,
	RepoSessionEdit,
	RepoExternalPublishResult,
	RepoExternalRefCheckResult,
	RepoSessionInfoResult,
	RepoSessionLastPublish,
	RepoSessionPublishResult,
	RepoSessionRebaseResult,
	RepoSessionSearchResult,
	RepoSessionTreeResult,
} from './types.ts'
import type { RepoCheckStep } from './isolated-runner-limit-message.ts'
import type { PackageServingUpdate } from './package-serving-update.ts'
import type { PackageMergeRequestResult } from './package-merge-result.ts'
import type {
	PreviewPromotionRequest,
	PreviewPromotionReply,
} from '#worker/package-previews/promote.ts'
import type {
	AdoptPackageFinalizationInput,
	SessionPublishFinalization,
} from './session-publish-finalization.ts'
// Type-only: an inline `type` specifier keeps a runtime import of
// publish-work.ts and creates an import cycle through checks.ts.
import type {
	ExternalRefCloneRequest,
	ExternalRefCloneResult,
	PublishWorkRequest,
} from './publish-work.ts'

export type RepoSessionRpc = {
	promotePackagePreview: (
		input: PreviewPromotionRequest,
	) => Promise<PreviewPromotionReply>
	updatePackageServing: (update: PackageServingUpdate) => Promise<{
		advanced: boolean
		packageId?: string
		heldPackageId?: string
	}>
	restorePublishedSkill: (payload: {
		sessionId: string
		userId: string
		commit: string
		name: string
	}) => Promise<{ changed: boolean }>
	getEstimatedBytes: () => Promise<{ estimatedBytes: number }>
	openSession: (payload: {
		sessionId: string
		sourceId: string
		userId: string
		baseUrl: string
		conversationId?: string | null
		sourceRoot?: string | null
		defaultBranch?: string | null
	}) => Promise<RepoSessionInfoResult>
	getSessionInfo: (payload: {
		sessionId: string
		userId: string
	}) => Promise<RepoSessionInfoResult>
	discardSession: (payload: {
		sessionId: string
		userId: string
	}) => Promise<RepoSessionDiscardResult>
	purgeSession: (payload: {
		sessionId: string
		userId: string
	}) => Promise<{ ok: true; sessionId: string }>
	cleanupSessionBranch: (payload: {
		sessionId: string
		userId: string
		reason: 'expired' | 'abandoned' | 'source_deleted'
	}) => Promise<{
		ok: true
		sessionId: string
		branch: string
		branchDeleted: boolean
	}>
	readFile: (payload: {
		sessionId: string
		userId: string
		path: string
	}) => Promise<{ path: string; content: string | null }>
	writeFile: (payload: {
		sessionId: string
		userId: string
		path: string
		content: string
	}) => Promise<{ ok: true; path: string }>
	search: (payload: {
		sessionId: string
		userId: string
		pattern: string
		mode?: RepoSearchMode
		glob?: string | null
		path?: string | null
		caseSensitive?: boolean
		before?: number
		after?: number
		limit?: number
		outputMode?: RepoSearchOutputMode
	}) => Promise<RepoSessionSearchResult>
	tree: (payload: {
		sessionId: string
		userId: string
		path?: string | null
		maxDepth?: number
	}) => Promise<RepoSessionTreeResult>
	applyEdits: (payload: {
		sessionId: string
		userId: string
		edits: Array<RepoSessionEdit>
		dryRun?: boolean
		rollbackOnError?: boolean
	}) => Promise<RepoSessionApplyEditsResult>
	applyPatch: (payload: {
		sessionId: string
		userId: string
		patch: string
		dryRun?: boolean
	}) => Promise<RepoSessionApplyEditsResult>
	sessionStatus: (payload: {
		sessionId: string
		userId: string
	}) => Promise<unknown>
	sessionDiff: (payload: {
		sessionId: string
		userId: string
	}) => Promise<unknown>
	sessionLog: (payload: {
		sessionId: string
		userId: string
		depth?: number
	}) => Promise<unknown>
	sessionCommit: (payload: {
		sessionId: string
		userId: string
		message: string
	}) => Promise<{ oid: string; message: string }>
	restoreFiles: (payload: {
		sessionId: string
		userId: string
		paths: Array<string>
		commit?: string
	}) => Promise<{ commit: string; restored: Array<string> }>
	bootstrapSource: (payload: {
		sessionId: string
		sourceId: string
		userId: string
		edits: Array<Exclude<RepoSessionEdit, { kind: 'delete' | 'move' }>>
		bootstrapAccess?: ArtifactBootstrapAccess | null
		existingHeadCommit?: string
		requirePackageDocs?: boolean
		runPublishChecks?: boolean
		expectedPackageScope?: string
	}) => Promise<RepoSourceBootstrapResult>
	runChecks: (payload: {
		sessionId: string
		userId: string
		expectedPackageScope?: string
		requirePackageDocs?: boolean
	}) => Promise<RepoSessionCheckRun>
	runIsolatedCheckPhase: (
		payload: IsolatedCheckPhaseRequest,
	) => Promise<IsolatedCheckPhaseOutcome>
	/** Read and stage a `packageCheck` upload on a throwaway isolate. */
	runIsolatedPackageCheckPrepare: (
		payload: PackageCheckPrepareRequest,
	) => Promise<PackageCheckPrepareResult>
	/** One heavy publish step on a throwaway isolate (`publish-work.ts`). */
	runIsolatedPublishWork: (payload: PublishWorkRequest) => Promise<unknown>
	/** Clone + stage one external ref on a throwaway isolate. */
	runIsolatedExternalRefClone: (
		payload: ExternalRefCloneRequest,
	) => Promise<ExternalRefCloneResult>
	/** Step that was running when this instance last hit a resource reset. */
	takeLastCheckStep: () => Promise<RepoCheckStep | null>
	getCheckStatus: (payload: {
		sessionId: string
		userId: string
	}) => Promise<RepoSessionCheckStatus>
	/**
	 * Trusted opt-out: stamp ok check-status for the current tree without
	 * running validators so publishSession can proceed without force.
	 */
	acceptCurrentTreeForPublish: (payload: {
		sessionId: string
		userId: string
	}) => Promise<RepoSessionCheckStatus>
	listPublishedPackageArtifactTargets: (payload: {
		sessionId?: string
		sourceId?: string
		userId: string
	}) => Promise<Array<PublishedPackageArtifactBuildTarget>>
	stagePublishedPackageArtifactRebuild: (payload: {
		sessionId?: string
		sourceId?: string
		userId: string
		publishedCommit: string
	}) => Promise<{
		stagingKey: string
	}>
	runIsolatedArtifactRebuild: (
		payload: IsolatedArtifactRebuildRequest,
	) => Promise<IsolatedArtifactRebuildOutcome>
	stageUploadedPublishBuild: (payload: {
		sessionId?: string
		sourceId: string
		userId: string
		publishedCommit: string
		buildId: string
	}) => Promise<StageUploadedPublishBuildResult>
	rebuildPublishedPackageArtifact: (payload: {
		sessionId?: string
		sourceId?: string
		userId: string
		publishedCommit: string
		target: PublishedPackageArtifactBuildTarget
		baseUrl?: string
	}) => Promise<{
		ok: true
		target: PublishedPackageArtifactBuildTarget
		kvKey: string | null
	}>
	rebaseSession: (payload: {
		sessionId: string
		userId: string
	}) => Promise<RepoSessionRebaseResult>
	publishSession: (payload: {
		sessionId: string
		userId: string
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
		publisherRequest?: RequestContext | null
		expectedHeadCommit?: string
	}) => Promise<RepoSessionPublishResult>
	adoptPackageFinalization: (
		input: AdoptPackageFinalizationInput,
	) => ReturnType<SessionPublishFinalization['adopt']>
	finishPackagePublish: (payload: {
		sessionId: string
		userId: OwnerId
		publishedCommit: string
	}) => Promise<RepoSessionLastPublish & { notice?: string }>
	publishFromExternalRef: (payload: {
		build?: BuildCheckContext
		sessionId: string
		sourceId: string
		userId: string
		newCommit: string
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
		deferBundleCheckToRebuild?: boolean
		reconciledPush?: boolean
		assetsDigest?: string
		publisherAssets?: PublisherAssets
		uploadedBuildId?: string
		resumeFinalize?: boolean
		publisherRequest?: RequestContext | null
	}) => Promise<RepoExternalPublishResult>
	mergePackageRequest: (payload: {
		sessionId: string
		requestId: string
		packageId: string
		ownerUserId: string
		sourceId: string
		branch: string
		title: string
		defaultBranch: string
		expectedHeadCommit: string
		expectedBaseCommit: string
		mergerUserId: string
		mergerName: string
		mergerEmail: string
		via: 'website' | 'agent'
		protectedMainMerge: boolean
		credentialNeedsApproved: boolean
		enforceAppCapabilities?: false
		requestUrl: string
	}) => Promise<PackageMergeRequestResult>
	deleteMergeRequestBranch: (payload: {
		sourceId: string
		ownerUserId: string
		branch: string
	}) => Promise<void>
	checkExternalRef: (payload: {
		build?: BuildCheckContext
		sourceId: string
		userId: string
		commit: string
		baseUrl?: string
		expectedPackageScope?: string
	}) => Promise<RepoExternalRefCheckResult>
}

export function repoSessionRpc(env: Env, sessionId: string): RepoSessionRpc {
	const namespace = (
		env as Env & { REPO_SESSION?: DurableObjectNamespace | undefined }
	).REPO_SESSION
	if (!namespace) {
		throw new Error('REPO_SESSION binding is not configured.')
	}
	return namespace.get(
		namespace.idFromName(repoSessionDurableObjectName(sessionId)),
	) as unknown as RepoSessionRpc
}
