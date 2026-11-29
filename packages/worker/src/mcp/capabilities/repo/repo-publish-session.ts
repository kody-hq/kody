// effect-edge: MCP capability handler must return a Promise
import type {
	CapabilityContext,
	InferCapabilitySchema,
} from '#mcp/capabilities/types.ts'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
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
import { rebuildPublishedPackageArtifactsViaRepoSession } from './package-artifact-rebuild.ts'
import { settleFailedPublishRebuild } from './settle-failed-publish-rebuild.ts'
import { assertPackagePublishCurrent } from './assert-package-publish-current.ts'
import { reportCapabilityProgress } from '#mcp/progress.ts'
import { loadHeldForApprovalPublishStatus } from '#mcp/capabilities/packages/held-for-approval-publish-status.ts'
import {
	buildPackagePublishApprovalUrl,
	createPackagePublishLockedMessage,
} from '#worker/package-registry/package-publish-lock.ts'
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
import { UserCodeError } from '#worker/user-code-error.ts'
import { isDurableObjectIsolateResourceLimitResetError } from '#worker/durable-object-reset-retry.ts'
import {
	isPublishComputeLimitMessage,
	publishComputeLimitMessage,
} from '#worker/repo/isolated-runner-limit-message.ts'

/**
 * A publish step that exceeded the compute limit is deterministic for this
 * tree: say so (and what to do) instead of letting edge mapping call it a
 * storage outage (KODY-CY).
 */
function toPublishComputeLimitCallerError(error: unknown) {
	if (error instanceof McpCallerError) return error
	const message = getErrorMessage(error)
	if (isPublishComputeLimitMessage(message)) {
		return new McpCallerError(message, { cause: error })
	}
	if (isDurableObjectIsolateResourceLimitResetError(error)) {
		return new McpCallerError(publishComputeLimitMessage(), { cause: error })
	}
	return error
}

const repoPublishSessionEffect = Effect.fn(
	'repo-publish-session.repoPublishSession',
)(function* (
	args: InferCapabilitySchema<typeof repoPublishSessionInputSchema>,
	ctx: CapabilityContext,
) {
	const owner = yield* legacy('resolvePackageOwnerContext', () =>
		resolvePackageOwnerContext(ctx.env, {
			user: requireMcpUser(ctx.callerContext),
			request: requireMcpRequest(ctx.callerContext),
		}),
	)
	yield* authorizeRepoSessionPackageWrite({
		env: ctx.env,
		request: ctx.callerContext.request,
		userId: owner.ownerUserId,
		sessionId: args.session_id,
	})
	const session = repoSessionRpc(ctx.env, args.session_id)
	const sessionInfo = yield* outbound(
		'repo-publish-session.session.getSessionInfo',
		() =>
			session.getSessionInfo({
				sessionId: args.session_id,
				userId: owner.ownerUserId,
			}),
		{ timeout: Duration.infinity },
	).pipe(Effect.mapError(outboundCause))
	const isPackageSession = sessionInfo.entity_type === 'package'
	const progressTotal = isPackageSession ? 3 : 2
	yield* legacy('reportCapabilityProgress', () =>
		reportCapabilityProgress(ctx.reportProgress, {
			progress: 1,
			total: progressTotal,
			message:
				'Running publish checks on the session tree — lint, typecheck, the works…',
		}),
	)
	const result = yield* outbound(
		'repo-publish-session.session.publishSession',
		() =>
			session.publishSession({
				sessionId: args.session_id,
				userId: owner.ownerUserId,
				requestedByUserId: ctx.callerContext.user?.userId ?? null,
				publisherRequest: ctx.callerContext.request ?? null,
				rebuildPackageArtifacts: false,
				expectedPackageScope: isPackageSession ? owner.ownerScope : undefined,
				privateVisibilityChangeConfirmed:
					args.confirm_private_visibility_change,
			}),
		{ timeout: Duration.infinity },
	)
		.pipe(Effect.mapError(outboundCause))
		.pipe(
			Effect.catch((error: unknown) =>
				Effect.gen(function* () {
					return yield* Effect.fail(toPublishComputeLimitCallerError(error))
				}),
			),
		)
	if (result.status === 'ok') {
		if (isPackageSession) {
			yield* legacy('reportCapabilityProgress', () =>
				reportCapabilityProgress(ctx.reportProgress, {
					progress: 2,
					total: progressTotal,
					message:
						'Rebuilding published package artifacts — bundling for the big leagues…',
				}),
			)
			yield* rebuildPublishedPackageArtifactsViaRepoSession({
				env: ctx.env,
				rpcSessionId: args.session_id,
				repoSessionId: args.session_id,
				sourceId: sessionInfo.source_id,
				userId: owner.ownerUserId,
				publishedCommit: result.publishedCommit,
				baseUrl: ctx.callerContext.baseUrl,
			}).pipe(
				Effect.catch((error: unknown) =>
					Effect.gen(function* () {
						return yield* Effect.fail(
							toPublishComputeLimitCallerError(
								yield* settleFailedSessionRebuild({
									env: ctx.env,
									baseUrl: ctx.callerContext.baseUrl,
									ownerUserId: owner.ownerUserId,
									sourceId: sessionInfo.source_id,
									failedCommit: result.publishedCommit,
									error,
								}),
							),
						)
					}),
				),
			)
			const absorbNotice = args.absorbed_upstream_commit
				? yield* absorbForkUpstreamAfterPublish({
						env: ctx.env,
						userId: owner.ownerUserId,
						sourceId: sessionInfo.source_id,
						originCommit: args.absorbed_upstream_commit,
					})
				: null
			const held = yield* loadHeldForApprovalStatusForSource({
				env: ctx.env,
				baseUrl: ctx.callerContext.baseUrl,
				ownerUserId: owner.ownerUserId,
				ownerScope: owner.ownerScope,
				sourceId: sessionInfo.source_id,
			})
			yield* legacy('reportCapabilityProgress', () =>
				reportCapabilityProgress(ctx.reportProgress, {
					progress: 3,
					total: progressTotal,
					message: 'Confirming the published commit.',
				}),
			)
			yield* assertPackagePublishCurrent({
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
		const source = yield* legacy('getEntitySourceByIdForUser', () =>
			getEntitySourceByIdForUser(ctx.env.APP_DB, {
				id: sessionInfo.source_id,
				userId: owner.ownerUserId,
			}),
		)
		const packageShaped = source
			? yield* isPlainRepoPackageShapedAtCommit({
					env: ctx.env,
					repoId: source.repo_id,
					commit: result.publishedCommit,
				})
			: false
		const shapedFields = buildPlainRepoPackageShapedFields({
			packageShaped,
		})
		yield* legacy('reportCapabilityProgress', () =>
			reportCapabilityProgress(ctx.reportProgress, {
				progress: progressTotal,
				total: progressTotal,
				message: 'Repo session published. Ship it.',
			}),
		)
		return {
			status: 'ok' as const,
			session_id: result.sessionId,
			published_commit: result.publishedCommit,
			message: result.message,
			...shapedFields,
		}
	}
	if (result.status === 'locked') {
		const savedPackage = yield* legacy('getSavedPackageById', () =>
			getSavedPackageById(ctx.env.APP_DB, {
				userId: owner.ownerUserId,
				packageId: result.packageId,
			}),
		)
		if (!savedPackage) {
			return yield* Effect.fail(new Error('Locked package was not found.'))
		}
		const approvalUrl = buildPackagePublishApprovalUrl({
			baseUrl: ctx.callerContext.baseUrl,
			username: owner.ownerScope,
			kodyId: savedPackage.kodyId,
			commit: result.pendingCommit,
		})
		const lockedMessage = createPackagePublishLockedMessage({
			packageName: result.packageName,
			approvalUrl,
		})
		yield* legacy('reportCapabilityProgress', () =>
			reportCapabilityProgress(ctx.reportProgress, {
				progress: progressTotal,
				total: progressTotal,
				message: 'This package is locked — approve the publish in the app.',
			}),
		)
		return {
			status: 'locked' as const,
			session_id: result.sessionId,
			published_commit: null,
			pending_commit: result.pendingCommit,
			current_published_commit: result.currentPublishedCommit,
			approval_url: approvalUrl,
			message: result.credentialNotice
				? `${lockedMessage}\n\n${result.credentialNotice}`
				: lockedMessage,
		}
	}
	if (result.status === 'approval_required') {
		const approvalUrl = buildPackageCapabilityApprovalUrl({
			baseUrl: ctx.callerContext.baseUrl,
			username: owner.ownerScope,
			kodyId: result.approval.kodyId,
		})
		const bundle = yield* legacy('bundlePausedPublishes', () =>
			bundlePausedPublishes({
				viewer: optionalApprovalViewerForCaller(ctx),
				ownerUserId: owner.ownerUserId,
			}),
		)
		const needsMessage = createCredentialNeedsApprovalMessage({
			packageName: result.approval.packageName,
			changes: result.approval.changes,
			approvalUrl,
		})
		const approvalMessage = bundle
			? `${needsMessage} ${pausedPublishBundleMessage(bundle)}`
			: needsMessage
		yield* legacy('reportCapabilityProgress', () =>
			reportCapabilityProgress(ctx.reportProgress, {
				progress: progressTotal,
				total: progressTotal,
				message:
					'Credential needs changed — the owner approves this publish in the app.',
			}),
		)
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
		yield* legacy('reportCapabilityProgress', () =>
			reportCapabilityProgress(ctx.reportProgress, {
				progress: progressTotal,
				total: progressTotal,
				message:
					'Publish checks are stale — refresh the session tree and try again.',
			}),
		)
		return {
			status: 'checks_outdated' as const,
			session_id: result.sessionId,
			published_commit: null,
			message: result.message,
		}
	}
	yield* legacy('reportCapabilityProgress', () =>
		reportCapabilityProgress(ctx.reportProgress, {
			progress: progressTotal,
			total: progressTotal,
			message:
				'The published base moved out from under this session — rebase, then retry.',
		}),
	)
	return {
		status: 'base_moved' as const,
		session_id: result.sessionId,
		published_commit: null,
		message: result.message,
		repair_hint: result.repairHint,
		session_base_commit: result.sessionBaseCommit,
		current_published_commit: result.currentPublishedCommit,
	}
})

export const repoPublishSessionCapability = defineDomainCapability(
	capabilityDomainNames.repo,
	{
		name: 'repoPublishSession',
		walletGuard: 'publish',
		contextRuns: 'deny',
		orgPermission: 'package:write',
		description:
			'Publish an active repo session back to the source repo after checks pass on the current tree and the base commit is still current. Visibility is a repo setting (`packageUpdate` / `repoUpdate`), not package.json#private. When publishing a community fork after absorbing origin updates, pass absorbed_upstream_commit. Status held_for_approval means the commit was pushed and built but is not live: an internet-visible app asked for more capabilities than its approved version, so everyone stays on serving_commit until the owner approves held_commit at approval_url. Retrying is safe: a publish whose push did not land fails with publish_not_applied (nothing moved), and an interrupted publish resumes; check repoGetSession last_publish for status.',
		keywords: ['repo', 'publish', 'session', 'checks', 'artifact'],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: repoPublishSessionInputSchema,
		outputSchema: repoPublishSessionOutputSchema,
		handler: (args, ctx) => runEdge(repoPublishSessionEffect(args, ctx)),
	},
)

/** Returns the rebuild error with the current rollback outcome. */
const settleFailedSessionRebuild = Effect.fn(
	'repo-publish-session.settleFailedSessionRebuild',
)(function* (input: {
	env: Env
	baseUrl: string
	ownerUserId: OwnerId
	sourceId: string
	failedCommit: string
	error: unknown
}) {
	const source = yield* legacy('getEntitySourceByIdForUser', () =>
		getEntitySourceByIdForUser(input.env.APP_DB, {
			id: input.sourceId,
			userId: input.ownerUserId,
		}),
	)
	if (!source) return input.error
	const settled = yield* settleFailedPublishRebuild({
		env: input.env,
		baseUrl: input.baseUrl,
		ownerUserId: input.ownerUserId,
		packageId: source.entity_id,
		sourceId: input.sourceId,
		failedCommit: input.failedCommit,
		sentryScope: 'repoPublishSession.restore-after-rebuild-failure',
	}).pipe(Effect.catchCause(() => Effect.succeed(null)))
	if (!settled) {
		// The settle reported its own failure; the caller needs the rebuild's.
		return input.error
	}
	const notice =
		settled.status === 'restored'
			? `This publish did not land. published_commit points to the built commit "${settled.commit}". Commit "${input.failedCommit}" stays on the source branch. Publish it again with packagePublishExternalPush.`
			: settled.status === 'superseded'
				? 'This publish did not land; a newer publish already owns published_commit.'
				: null
	if (!notice) return input.error
	const message = `${getErrorMessage(input.error)} ${notice}`
	const options = { cause: input.error }
	if (input.error instanceof McpCallerError) {
		return new McpCallerError(message, options)
	}
	if (input.error instanceof UserCodeError) {
		return new UserCodeError(message, options)
	}
	return new Error(message, options)
})

const absorbForkUpstreamAfterPublish = Effect.fn(
	'repo-publish-session.absorbForkUpstreamAfterPublish',
)(function* (input: {
	env: Env
	userId: OwnerId
	sourceId: string
	originCommit: string
}) {
	const source = yield* legacy('getEntitySourceByIdForUser', () =>
		getEntitySourceByIdForUser(input.env.APP_DB, {
			id: input.sourceId,
			userId: input.userId,
		}),
	)
	if (!source) {
		return 'Published, but absorb could not find the package source for this session. Retry repoPublishSession with absorbed_upstream_commit.'
	}
	return yield* legacy('absorbCommunityForkUpstream', () =>
		absorbCommunityForkUpstream({
			env: input.env,
			userId: input.userId,
			packageId: source.entity_id,
			originCommit: input.originCommit,
		}),
	).pipe(
		Effect.match({
			onSuccess: () => null,
			onFailure: (error) => {
				if (
					error instanceof CommunityActionError &&
					error.message.includes('self-authored')
				) {
					return null
				}
				return `Published, but the behind-upstream banner did not clear: ${getErrorMessage(error)}. Retry repoPublishSession with absorbed_upstream_commit.`
			},
		}),
	)
})

const loadHeldForApprovalStatusForSource = Effect.fn(
	'repo-publish-session.loadHeldForApprovalStatusForSource',
)(function* (input: {
	env: Env
	baseUrl: string
	ownerUserId: OwnerId
	ownerScope: string
	sourceId: string
}) {
	const source = yield* legacy('getEntitySourceByIdForUser', () =>
		getEntitySourceByIdForUser(input.env.APP_DB, {
			id: input.sourceId,
			userId: input.ownerUserId,
		}),
	)
	if (!source || source.entity_kind !== 'package') return null
	const savedPackage = yield* legacy('getSavedPackageById', () =>
		getSavedPackageById(input.env.APP_DB, {
			userId: input.ownerUserId,
			packageId: source.entity_id,
		}),
	)
	if (!savedPackage) return null
	return yield* legacy('loadHeldForApprovalPublishStatus', () =>
		loadHeldForApprovalPublishStatus({
			env: input.env,
			baseUrl: input.baseUrl,
			ownerUserId: input.ownerUserId,
			ownerScope: input.ownerScope,
			packageId: savedPackage.id,
			kodyId: savedPackage.kodyId,
		}),
	)
})
