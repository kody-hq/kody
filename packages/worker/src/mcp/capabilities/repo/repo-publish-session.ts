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
import { loadHeldForApprovalPublishStatus } from '#mcp/capabilities/packages/held-for-approval-publish-status.ts'
import { openPackageMergeRequest } from '#worker/app/package-merge-requests.ts'
import { routes } from '#universal/routes.ts'
import { absorbCommunityForkUpstream } from '#worker/community/service.ts'
import { buildPackageCapabilityApprovalUrl } from '#worker/package-capabilities/capability-approval-url.ts'
import { createCredentialNeedsApprovalMessage } from '#worker/credentials/credential-needs-approval.ts'
import {
	bundlePausedPublishes,
	pausedPublishBundleMessage,
} from '#worker/approval-bundles/paused-publishes.ts'
import { optionalApprovalViewerForCaller } from '#mcp/capabilities/packages/approval-bundle-shared.ts'
import { CommunityActionError } from '#worker/community/errors.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { isDurableObjectIsolateResourceLimitResetError } from '#worker/durable-object-reset-retry.ts'
import {
	isPublishUserComputeLimitFailure,
	publishComputeLimitMessage,
} from '#worker/repo/isolated-runner-limit-message.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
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
			await authorizeRepoSessionPackageWrite({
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
					const absorbNotice = args.absorbed_upstream_commit
						? await absorbForkUpstreamAfterPublish({
								env: ctx.env,
								userId: owner.ownerUserId,
								sourceId: sessionInfo.source_id,
								originCommit: args.absorbed_upstream_commit,
							})
						: null
					const held = await loadHeldForApprovalStatusForSource({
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
					if (held) {
						return {
							status: 'held_for_approval' as const,
							session_id: result.sessionId,
							published_commit: null,
							...held,
							...(absorbNotice ? { notice: absorbNotice } : {}),
						}
					}
					return {
						status: 'ok' as const,
						session_id: result.sessionId,
						published_commit: result.publishedCommit,
						message: result.message,
						...(absorbNotice ? { notice: absorbNotice } : {}),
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
					throw new Error('Protected package was not found.')
				}
				const request = await openPackageMergeRequest({
					env: ctx.env,
					ownerUserId: owner.ownerUserId,
					packageId: result.packageId,
					actorUserId: owner.actorUserId,
					branch: result.branch,
					title: result.title,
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
				return {
					status: 'merge_request_opened' as const,
					session_id: result.sessionId,
					published_commit: null,
					pending_commit: result.pendingCommit,
					current_published_commit: result.currentPublishedCommit,
					request_id: request.id,
					merge_request_url: mergeRequestUrl,
					message: result.credentialNotice
						? `Changes are ready in a merge request. Merge them to publish: ${mergeRequestUrl}\n\n${result.credentialNotice}`
						: `Changes are ready in a merge request. Merge them to publish: ${mergeRequestUrl}`,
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

async function absorbForkUpstreamAfterPublish(input: {
	env: Env
	userId: OwnerId
	sourceId: string
	originCommit: string
}) {
	const source = await getEntitySourceByIdForUser(input.env.APP_DB, {
		id: input.sourceId,
		userId: input.userId,
	})
	if (!source) {
		return 'Published, but absorb could not find the package source for this session. Retry repoPublishSession with absorbed_upstream_commit.'
	}
	try {
		await absorbCommunityForkUpstream({
			env: input.env,
			userId: input.userId,
			packageId: source.entity_id,
			originCommit: input.originCommit,
		})
		return null
	} catch (error) {
		if (
			error instanceof CommunityActionError &&
			error.message.includes('self-authored')
		) {
			return null
		}
		reportHandledError('absorb-fork-upstream-after-publish', error)
		return `Published, but the behind-upstream banner did not clear: ${getErrorMessage(error)}. Retry repoPublishSession with absorbed_upstream_commit.`
	}
}

async function loadHeldForApprovalStatusForSource(input: {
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
	if (!source || source.entity_kind !== 'package') return null
	const savedPackage = await getSavedPackageById(input.env.APP_DB, {
		userId: input.ownerUserId,
		packageId: source.entity_id,
	})
	if (!savedPackage) return null
	return await loadHeldForApprovalPublishStatus({
		env: input.env,
		baseUrl: input.baseUrl,
		ownerUserId: input.ownerUserId,
		ownerScope: input.ownerScope,
		packageId: savedPackage.id,
		kodyId: savedPackage.kodyId,
	})
}
