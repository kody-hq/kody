import { claimAppGuide } from '#mcp/capabilities/packages/app-guide.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { authorizeRepoSessionPackageWrite } from './authorize-repo-session-package.ts'
import {
	buildPlainRepoPackageShapedFields,
	isPlainRepoPackageShapedAtCommit,
} from './plain-repo-package-shaped.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import { getEntitySourceByIdForUser } from '#worker/repo/entity-sources.ts'
import { resolvePackageOwnerContext } from '#worker/package-registry/package-owner.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	repoPublishSessionInputSchema,
	repoPublishSessionOutputSchema,
} from './repo-shared.ts'
import { assertPackagePublishCurrent } from './assert-package-publish-current.ts'
import { reportCapabilityProgress } from '#mcp/progress.ts'
import {
	loadAppAccessApprovalNotice,
	loadHeldForApprovalPublishStatus,
} from '#mcp/capabilities/packages/held-for-approval-publish-status.ts'
import { openPackageMergeRequest } from '#worker/package-capabilities/package-merge-requests.ts'
import { validateCommunityForkPublishAbsorb } from '#worker/community/service.ts'
import { routes } from '#universal/routes.ts'
import { buildPackageCapabilityApprovalUrl } from '#worker/package-capabilities/capability-approval-url.ts'
import { createCredentialNeedsApprovalMessage } from '#worker/credentials/credential-needs-approval.ts'
import { servingLegacyMigrationPublishFields } from '#worker/credentials/legacy-migration-approvals.ts'
import {
	bundlePausedPublishes,
	pausedPublishBundleMessage,
} from '#worker/approval-bundles/paused-publishes.ts'
import { optionalApprovalViewerForCaller } from '#mcp/capabilities/packages/approval-bundle-shared.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { isDurableObjectIsolateResourceLimitResetError } from '#worker/durable-object-reset-retry.ts'
import {
	isPublishUserComputeLimitFailure,
	publishComputeLimitMessage,
} from '#worker/repo/isolated-runner-limit-message.ts'
import {
	isRepoSessionEmptyBaseMovedMessage,
	isRepoSessionEmptyPublishMessage,
} from '#worker/repo/repo-session-caller-error.ts'
import {
	isDeadlineExceededError,
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

/**
 * A publish step that exceeded the compute limit is deterministic for this
 * tree: say so (and what to do) instead of letting edge mapping call it a
 * storage outage (KODY-CY). Empty-repo session misses are caller-correctable
 * too.
 */
function toPublishComputeLimitCallerError(error: unknown) {
	if (error instanceof McpCallerError) return error
	const message = getErrorMessage(error)
	if (
		isPublishUserComputeLimitFailure(error) ||
		isRepoSessionEmptyPublishMessage(message) ||
		isRepoSessionEmptyBaseMovedMessage(message)
	) {
		return new McpCallerError(message, { cause: error })
	}
	if (isDurableObjectIsolateResourceLimitResetError(error)) {
		return new McpCallerError(publishComputeLimitMessage(), { cause: error })
	}
	return error
}

export const repoPublishSessionCapability = defineDomainCapability(
	capabilityDomainNames.repo,
	{
		name: 'repoPublishSession',
		walletGuard: 'publish',
		contextRuns: 'deny',
		orgPermission: 'package:write',
		description:
			'Publish a checked active repo session with a current base. Success closes it: use repoOpenSession for later edits/checks/rebase. Visibility uses packageUpdate/repoUpdate, not package.json#private. After absorbing fork updates, pass absorbed_upstream_commit. held_for_approval means built but not live: serving_commit remains until owner approves held_commit at approval_url. Retry is safe; publish_not_applied means no push landed. Interrupted publish resumes; see repoGetSession last_publish.',
		keywords: ['repo', 'publish', 'session', 'checks', 'artifact'],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: repoPublishSessionInputSchema,
		outputSchema: repoPublishSessionOutputSchema,
		async handler(args, ctx) {
			const owner = await resolvePackageOwnerContext(ctx.env, {
				user: requireMcpUser(ctx.callerContext),
				request: requireMcpRequest(ctx.callerContext),
			})
			const packageSource = await authorizeRepoSessionPackageWrite({
				env: ctx.env,
				request: ctx.callerContext.request,
				userId: owner.ownerUserId,
				sessionId: args.session_id,
			})
			const session = repoSessionRpc(ctx.env, args.session_id)
			const sessionInfo = await withDeadline(
				{
					label: 'session.get_session_info',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					session.getSessionInfo({
						sessionId: args.session_id,
						userId: owner.ownerUserId,
					}),
			)
			const isPackageSession = sessionInfo.entity_type === 'package'
			const last = sessionInfo.last_publish
			if (last?.state === 'finalization_failed') {
				throw new McpCallerError(
					last.error_message ?? 'Package publish finalization failed.',
				)
			}
			const listingAbsorbedCommit =
				args.absorbed_upstream_commit &&
				packageSource &&
				last?.state !== 'finalizing'
					? await validateCommunityForkPublishAbsorb({
							env: ctx.env,
							userId: owner.ownerUserId,
							packageId: packageSource.entity_id,
							originCommit: args.absorbed_upstream_commit,
						})
					: null
			const absorbedUpstreamCommit =
				listingAbsorbedCommit ?? args.absorbed_upstream_commit
			const progressTotal = isPackageSession ? 3 : 2
			await reportCapabilityProgress(ctx.reportProgress, {
				progress: 1,
				total: progressTotal,
				message:
					'Running publish checks on the session tree — lint, typecheck, the works…',
			})
			const result =
				last?.state === 'finalizing' && last.published_commit
					? {
							status: 'ok' as const,
							sessionId: args.session_id,
							publishedCommit: last.published_commit,
							message: `Published session ${args.session_id}.`,
						}
					: await withDeadline(
							{
								label: 'session.publish_session',
								timeoutMs: outboundTimeoutMs.durableObjectLongWork,
							},
							() =>
								session.publishSession({
									sessionId: args.session_id,
									userId: owner.ownerUserId,
									requestedByUserId: ctx.callerContext.user?.userId ?? null,
									publisherRequest: ctx.callerContext.request ?? null,
									...(isPackageSession && {
										rebuildPackageArtifacts: false,
										trackPackageFinalization: true,
										...(absorbedUpstreamCommit && {
											absorbedUpstreamCommit,
										}),
									}),
									expectedPackageScope: isPackageSession
										? owner.ownerScope
										: undefined,
									privateVisibilityChangeConfirmed:
										args.confirm_private_visibility_change,
								}),
						).catch((error: unknown) => {
							throw toPublishComputeLimitCallerError(error)
						})
			if (result.status === 'ok') {
				if (isPackageSession) {
					await reportCapabilityProgress(ctx.reportProgress, {
						progress: 2,
						total: progressTotal,
						message:
							'Rebuilding published package artifacts — bundling for the big leagues…',
					})
					const finalizingMessage =
						'Package publish finalization is still running. Check repoGetSession for its outcome.'
					const finished = await withDeadline(
						{
							label: 'session.finish_package_publish',
							timeoutMs: outboundTimeoutMs.durableObjectLongWork,
						},
						() =>
							session.finishPackagePublish({
								sessionId: args.session_id,
								userId: owner.ownerUserId,
								publishedCommit: result.publishedCommit,
							}),
					).catch((error: unknown) => {
						if (isDeadlineExceededError(error)) {
							throw new McpCallerError(finalizingMessage, { cause: error })
						}
						throw error
					})
					if (finished.state !== 'published') {
						throw new McpCallerError(
							finished.error_message ?? finalizingMessage,
						)
					}
					const absorbNotice = finished.notice
					const { held, appAccessApprovalNotice, packageId } =
						await loadPublishStatusForSource({
							env: ctx.env,
							baseUrl: ctx.callerContext.baseUrl,
							ownerUserId: owner.ownerUserId,
							ownerScope: owner.ownerScope,
							sourceId: sessionInfo.source_id,
						})
					await reportCapabilityProgress(ctx.reportProgress, {
						progress: 3,
						total: progressTotal,
						message: 'Confirming the published commit.',
					})
					await assertPackagePublishCurrent({
						env: ctx.env,
						sourceId: sessionInfo.source_id,
						userId: owner.ownerUserId,
						commit: result.publishedCommit,
					})
					const guide = packageId
						? await claimAppGuide(ctx.env.APP_DB, packageId)
						: {}
					if (held) {
						return {
							status: 'held_for_approval' as const,
							session_id: result.sessionId,
							published_commit: null,
							...held,
							...guide,
							...(absorbNotice ? { notice: absorbNotice } : {}),
						}
					}
					return {
						status: 'ok' as const,
						session_id: result.sessionId,
						published_commit: result.publishedCommit,
						message: result.message,
						...(packageId &&
							(await servingLegacyMigrationPublishFields({
								env: ctx.env,
								orgId: owner.ownerUserId,
								packageId,
								commit: result.publishedCommit,
							}))),
						...guide,
						...(absorbNotice ? { notice: absorbNotice } : {}),
						...(appAccessApprovalNotice
							? { app_access_approval_notice: appAccessApprovalNotice }
							: {}),
					}
				}
				const source = await getEntitySourceByIdForUser(ctx.env.APP_DB, {
					id: sessionInfo.source_id,
					userId: owner.ownerUserId,
				})
				const packageShaped = source
					? await isPlainRepoPackageShapedAtCommit({
							env: ctx.env,
							repoId: source.repo_id,
							commit: result.publishedCommit,
						})
					: false
				const shapedFields = buildPlainRepoPackageShapedFields({
					packageShaped,
				})
				await reportCapabilityProgress(ctx.reportProgress, {
					progress: progressTotal,
					total: progressTotal,
					message: 'Repo session published. Ship it.',
				})
				return {
					status: 'ok' as const,
					session_id: result.sessionId,
					published_commit: result.publishedCommit,
					message: result.message,
					...shapedFields,
				}
			}
			if (result.status === 'merge_request_ready') {
				const savedPackage = await getSavedPackageById(ctx.env.APP_DB, {
					userId: owner.ownerUserId,
					packageId: result.packageId,
				})
				if (!savedPackage) {
					// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- reads back a row this request just wrote, so a miss is a server failure
					throw new Error('Protected package was not found.')
				}
				const request = await openPackageMergeRequest({
					env: ctx.env,
					ownerUserId: owner.ownerUserId,
					packageId: result.packageId,
					actorUserId: owner.actorUserId,
					branch: result.branch,
					title: result.title,
					...(listingAbsorbedCommit && {
						absorbedUpstreamCommit: listingAbsorbedCommit,
					}),
				})
				const mergeRequestUrl = new URL(
					routes.communityPackageMergeRequest.href({
						username: owner.ownerScope,
						kodyId: savedPackage.kodyId,
						requestId: request.id,
					}),
					ctx.callerContext.baseUrl,
				).toString()
				await reportCapabilityProgress(ctx.reportProgress, {
					progress: progressTotal,
					total: progressTotal,
					message: 'Changes are ready for review in a merge request.',
				})
				const notices = [
					`Changes are ready in a merge request. Merge them to publish: ${mergeRequestUrl}`,
					request.absorbedUpstreamCommit
						? `Merging will record upstream commit ${request.absorbedUpstreamCommit} as absorbed.`
						: null,
					result.credentialNotice,
				]
				return {
					status: 'merge_request_opened' as const,
					session_id: result.sessionId,
					published_commit: null,
					pending_commit: result.pendingCommit,
					current_published_commit: result.currentPublishedCommit,
					request_id: request.id,
					merge_request_url: mergeRequestUrl,
					...(request.absorbedUpstreamCommit && {
						absorbed_upstream_commit: request.absorbedUpstreamCommit,
					}),
					message: notices.filter(Boolean).join('\n\n'),
				}
			}
			if (result.status === 'approval_required') {
				const approvalUrl = buildPackageCapabilityApprovalUrl({
					baseUrl: ctx.callerContext.baseUrl,
					username: owner.ownerScope,
					kodyId: result.approval.kodyId,
				})
				const bundle = await bundlePausedPublishes({
					viewer: optionalApprovalViewerForCaller(ctx),
					ownerUserId: owner.ownerUserId,
				})
				const needsMessage = createCredentialNeedsApprovalMessage({
					packageName: result.approval.packageName,
					changes: result.approval.changes,
					approvalUrl,
				})
				const approvalMessage = bundle
					? `${needsMessage} ${pausedPublishBundleMessage(bundle)}`
					: needsMessage
				await reportCapabilityProgress(ctx.reportProgress, {
					progress: progressTotal,
					total: progressTotal,
					message:
						'Credential needs changed — the owner approves this publish in the app.',
				})
				return {
					status: 'approval_required' as const,
					session_id: result.sessionId,
					published_commit: null,
					pending_commit: result.approval.pendingCommit,
					current_published_commit: result.currentPublishedCommit,
					approval_url: approvalUrl,
					...(bundle ? { approval_bundle_url: bundle.url } : {}),
					credential_need_changes: result.approval.changes,
					message: result.credentialNotice
						? `${approvalMessage}\n\n${result.credentialNotice}`
						: approvalMessage,
				}
			}
			if (result.status === 'checks_outdated') {
				await reportCapabilityProgress(ctx.reportProgress, {
					progress: progressTotal,
					total: progressTotal,
					message:
						'Publish checks are stale — refresh the session tree and try again.',
				})
				return {
					status: 'checks_outdated' as const,
					session_id: result.sessionId,
					published_commit: null,
					message: result.message,
				}
			}
			await reportCapabilityProgress(ctx.reportProgress, {
				progress: progressTotal,
				total: progressTotal,
				message:
					'The published base moved out from under this session — rebase, then retry.',
			})
			return {
				status: 'base_moved' as const,
				session_id: result.sessionId,
				published_commit: null,
				message: result.message,
				repair_hint: result.repairHint,
				session_base_commit: result.sessionBaseCommit,
				current_published_commit: result.currentPublishedCommit,
			}
		},
	},
)

const nothingWaits = {
	held: null,
	appAccessApprovalNotice: null,
	packageId: null,
} as const

async function loadPublishStatusForSource(input: {
	env: Env
	baseUrl: string
	ownerUserId: OwnerId
	ownerScope: string
	sourceId: string
}) {
	const source = await getEntitySourceByIdForUser(input.env.APP_DB, {
		id: input.sourceId,
		userId: input.ownerUserId,
	})
	if (!source || source.entity_kind !== 'package') return nothingWaits
	const savedPackage = await getSavedPackageById(input.env.APP_DB, {
		userId: input.ownerUserId,
		packageId: source.entity_id,
	})
	if (!savedPackage) return nothingWaits
	const target = {
		env: input.env,
		baseUrl: input.baseUrl,
		ownerUserId: input.ownerUserId,
		ownerScope: input.ownerScope,
		packageId: savedPackage.id,
		kodyId: savedPackage.kodyId,
	}
	const [held, appAccessApprovalNotice] = await Promise.all([
		loadHeldForApprovalPublishStatus(target),
		loadAppAccessApprovalNotice(target),
	])
	return { held, appAccessApprovalNotice, packageId: savedPackage.id }
}
