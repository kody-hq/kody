import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { resolveBackgroundMcpUser } from '#worker/identity/background-mcp-user.ts'
import { dispatchDurableRun } from '#mcp/capabilities/durable-escalation.ts'
import { rebuildPublishedPackageArtifactsViaRepoSession } from '#mcp/capabilities/repo/package-artifact-rebuild.ts'
import { settleFailedPublishRebuild } from '#mcp/capabilities/repo/settle-failed-publish-rebuild.ts'
import { isUserCodeError, UserCodeError } from '#worker/user-code-error.ts'
import { isTransientDurableObjectResetError } from '#worker/durable-object-reset-retry.ts'
import { clearExpiredPackageGitWriteMinters } from '#worker/package-runtime/package-app-authority.ts'
import {
	reconcileSourceId,
	reconciledPushPublishWorkflowCode,
	reconciledPushPublishWorkflowName,
} from './reconciled-push-publish.constants.ts'
import type { RepoCheckResult } from '#worker/repo/checks.ts'
import {
	markEntitySourcePendingExternalReconcile,
	updateEntitySource,
} from '#worker/repo/entity-sources.ts'
import { isPublishUserComputeLimitFailure } from '#worker/repo/isolated-runner-limit-message.ts'
import { isPublishConcurrencyCallerMessage } from '#worker/repo/publish-concurrency-caller-error.ts'
import { isPlatformCheckFailure } from '#worker/repo/repo-checks-failed-error.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import {
	deriveRequestContext,
	requestLineage,
} from '#worker/request-context/request-context.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export type ReconciledPushPublishParams = {
	source_id: string
	package_id: string
	commit: string
	base_url: string
	/** The person who pushed `commit`, or null when nobody is recorded. */
	pusher: string | null
}

export function readReconciledPushPublishParams(
	params: Record<string, unknown> | undefined,
): ReconciledPushPublishParams {
	const sourceId = params?.['source_id']
	const packageId = params?.['package_id']
	const commit = params?.['commit']
	const baseUrl = params?.['base_url']
	const pusher = params?.['pusher']
	if (
		typeof sourceId !== 'string' ||
		typeof packageId !== 'string' ||
		typeof commit !== 'string' ||
		typeof baseUrl !== 'string'
	) {
		throw new Error('Reconciled push publish run is missing its parameters.')
	}
	return {
		source_id: sourceId,
		package_id: packageId,
		commit,
		base_url: baseUrl,
		pusher: typeof pusher === 'string' ? pusher : null,
	}
}

/**
 * Starts the durable run that publishes a pushed HEAD. The reconcile tick
 * only dispatches, so a publish of any length never holds the tick and is
 * never abandoned when the tick ends. One active run per source and commit.
 */
export async function dispatchReconciledPushPublish(input: {
	env: Env
	baseUrl: string
	source: { id: string; user_id: OwnerId; entity_id: string }
	kodyId: string
	commit: string
	pusher: string | null
}): Promise<
	| 'dispatched'
	| 'activePublishSkipped'
	| 'failedHeadSkipped'
	| 'alreadyPublished'
> {
	const { source } = input
	const lineage = requestLineage(
		deriveRequestContext({
			user: await resolveBackgroundMcpUser(input.env.APP_DB, source.user_id),
			source: { kind: 'platform-event', sourceId: reconcileSourceId },
		}),
	)
	const outcome = await dispatchDurableRun({
		env: input.env,
		userId: source.user_id,
		lineage,
		idempotencyParts: [
			reconciledPushPublishWorkflowName,
			'v1',
			source.id,
			input.commit,
		],
		workflowName: reconciledPushPublishWorkflowName,
		packageContext: {
			packageId: source.entity_id,
			kodyId: input.kodyId,
			sourceId: source.id,
		},
		enqueuedCommit: input.commit,
		reconcile: true,
		// Reconcile only dispatches a HEAD that is not published, so a run
		// that already published this commit is stale: the commit was
		// replaced since and pushed again.
		rerunComplete: true,
		durableCode: reconciledPushPublishWorkflowCode,
		durableParams: {
			source_id: source.id,
			package_id: source.entity_id,
			commit: input.commit,
			base_url: input.baseUrl,
			pusher: input.pusher,
		} satisfies ReconciledPushPublishParams,
	})
	if (outcome.kind === 'failed') {
		if (outcome.error instanceof Error) throw outcome.error
		throw new Error(getErrorMessage(outcome.error))
	}
	if (outcome.kind === 'skipped') {
		if (outcome.reason === 'already_published') return 'alreadyPublished'
		return outcome.reason === 'active_publish'
			? 'activePublishSkipped'
			: 'failedHeadSkipped'
	}
	return 'dispatched'
}

/**
 * Attempt to publish the pushed HEAD with the recorded pusher as requester.
 * Success clears the failed-checks backoff, failed checks back off that HEAD,
 * and a superseded attempt reopens the reconcile horizon for the next scan.
 * Success leaves the horizon open: a newer push may have extended it while
 * this run published, and the scan closes it once HEAD is published and the
 * horizon has passed.
 */
/** Room for one failure cause plus its full next-step guidance. */
const failedCheckMessageMaxLength = 2_400

export async function publishReconciledPush(input: {
	buildWorkflowId?: string
	reportProgress?: (progress: {
		phase: string
		message: string
	}) => Promise<void>
	env: Env
	userId: OwnerId
	params: ReconciledPushPublishParams
	now?: Date
}) {
	const { env, params } = input
	const sessionId = `external-reconcile-${params.source_id}`
	await input.reportProgress?.({
		phase: 'clone',
		message: 'Cloning the pushed commit.',
	})
	const published = await withDeadline(
		{
			label: 'repo_session.publish_from_external_ref',
			timeoutMs: outboundTimeoutMs.durableObjectLongWork,
		},
		() =>
			repoSessionRpc(env, sessionId).publishFromExternalRef({
				...(input.buildWorkflowId
					? { build: { id: input.buildWorkflowId } }
					: {}),
				sessionId,
				sourceId: params.source_id,
				userId: input.userId,
				newCommit: params.commit,
				expectedHead: params.commit,
				allowForce: false,
				baseUrl: params.base_url,
				requestedByUserId: params.pusher,
				reconciledPush: true,
				// Artifacts rebuild below in bounded isolated waves, not inside
				// this publish's isolate (one go for every target ran out of
				// memory on large packages).
				rebuildPackageArtifacts: false,
				deferBundleCheckToRebuild: true,
			}),
	).catch((error: unknown) => {
		const message = getErrorMessage(error)
		// The concurrency guard is matched by message because its class does
		// not survive RPC. The workflow can identify a same-commit winner.
		if (isPublishConcurrencyCallerMessage(message)) {
			return { status: 'superseded' as const, message }
		}
		// The package's own work ran out of compute (clone, checks, persist,
		// finalize): the owner's outcome, kept off Sentry.
		if (isPublishUserComputeLimitFailure(error)) {
			throw new UserCodeError(message, { cause: error })
		}
		throw error
	})
	if (
		published.status === 'published' ||
		published.status === 'already_published'
	) {
		await input.reportProgress?.({
			phase: 'artifact_build',
			message: 'Checking and rebuilding published artifacts.',
		})
	}
	const result =
		published.status === 'published' || published.status === 'already_published'
			? await rebuildReconciledPushArtifacts({
					buildWorkflowId: input.buildWorkflowId,
					env,
					userId: input.userId,
					params,
					sessionId,
					published,
				})
			: published
	const settled =
		result.status === 'published' || result.status === 'already_published'
	const now = (input.now ?? new Date()).toISOString()
	if (result.status === 'superseded') {
		// Reopen the reconcile horizon without moving the check cursor so the
		// next tick publishes HEAD if it is still newer than what landed.
		await markEntitySourcePendingExternalReconcile(env.APP_DB, {
			id: params.source_id,
			userId: input.userId,
			tokenExpiresAt: now,
		})
	} else {
		await updateEntitySource(env.APP_DB, {
			id: params.source_id,
			userId: input.userId,
			lastExternalCheckAt: now,
			...(settled
				? {
						externalCheckFailedCommit: null,
						externalCheckFailedAt: null,
					}
				: {}),
			...(result.status === 'checks_failed'
				? {
						externalCheckFailedCommit: params.commit,
						externalCheckFailedAt: now,
					}
				: {}),
		})
	}
	// Once HEAD is published, an expired write token cannot push anything newer.
	if (settled) {
		await clearExpiredPackageGitWriteMinters({
			db: env.APP_DB,
			scope: { orgId: input.userId, packageId: params.package_id },
			now: input.now ?? new Date(),
		}).catch((error: unknown) => {
			console.warn(
				'reconciled_push_publish: could not clear expired git write minters, so a later push may publish as unknown',
				error,
			)
		})
	}
	return {
		status: result.status,
		commit: params.commit,
		...(result.status === 'checks_failed'
			? {
					failed_checks: (
						(result.failed_checks ?? []) as ReadonlyArray<RepoCheckResult>
					).map((check) => ({
						kind: check.kind,
						ok: check.ok,
						message: check.message.slice(0, failedCheckMessageMaxLength),
						...(check.failureOrigin
							? { failureOrigin: check.failureOrigin }
							: {}),
					})),
				}
			: {}),
		...('message' in result && typeof result.message === 'string'
			? { message: result.message.slice(0, 1200) }
			: {}),
	}
}

/**
 * Rebuilds the artifacts of the commit the publish left serving. A failed
 * rebuild puts the source back on its last good commit; a user-code failure
 * is reported as a failed bundle check so that HEAD backs off.
 */
async function rebuildReconciledPushArtifacts<
	Result extends {
		status: 'published' | 'already_published'
		published_commit?: string | null
		force_artifact_rebuild?: boolean
	},
>(input: {
	env: Env
	userId: OwnerId
	params: ReconciledPushPublishParams
	sessionId: string
	published: Result
	buildWorkflowId?: string
}): Promise<
	Result | { status: 'checks_failed'; failed_checks: Array<RepoCheckResult> }
> {
	const { env, params } = input
	const publishedCommit = input.published.published_commit ?? params.commit
	try {
		await rebuildPublishedPackageArtifactsViaRepoSession({
			...(input.buildWorkflowId
				? { buildWorkflowId: input.buildWorkflowId }
				: {}),
			env,
			rpcSessionId: input.sessionId,
			sourceId: params.source_id,
			userId: input.userId,
			publishedCommit,
			baseUrl: params.base_url,
			...(input.published.force_artifact_rebuild ? { force: true } : {}),
		})
		return input.published
	} catch (error) {
		// Back on the last good commit, a later scan publishes HEAD again.
		await settleFailedPublishRebuild({
			env,
			baseUrl: params.base_url,
			ownerUserId: input.userId,
			packageId: params.package_id,
			sourceId: params.source_id,
			failedCommit: publishedCommit,
			sentryScope: 'jobs.reconciled-push-publish.restore',
		})
		if (isTransientDurableObjectResetError(error) || !isUserCodeError(error)) {
			throw error
		}
		return {
			status: 'checks_failed',
			failed_checks: [
				{ kind: 'bundle', ok: false, message: getErrorMessage(error) },
			],
		}
	}
}

/**
 * A run that died (timeout, crash) backs its HEAD off like a failed check, so
 * the next ticks do not start the same heavy publish again every five minutes.
 */
export async function backOffReconciledPush(input: {
	env: Env
	userId: OwnerId
	params: ReconciledPushPublishParams
	now?: Date
}) {
	const now = (input.now ?? new Date()).toISOString()
	await updateEntitySource(input.env.APP_DB, {
		id: input.params.source_id,
		userId: input.userId,
		lastExternalCheckAt: now,
		externalCheckFailedCommit: input.params.commit,
		externalCheckFailedAt: now,
	})
}

/**
 * Why a reconciled publish run that did not publish fails, or null. Failed
 * check messages (or the refusal message) ride along, and `platform` says a
 * check Kody itself failed, so the run is a platform failure, not the
 * owner's outcome.
 */
export function reconciledPushRefusal(result: {
	status: string
	commit: string
	failed_checks?: ReadonlyArray<
		Pick<RepoCheckResult, 'kind' | 'ok' | 'message' | 'failureOrigin'>
	>
	message?: string
}): { reason: string; platform: boolean } | null {
	if (
		result.status === 'published' ||
		result.status === 'already_published' ||
		result.status === 'deduped'
	) {
		return null
	}
	const failedChecks = (result.failed_checks ?? []).filter((check) => !check.ok)
	const detail =
		failedChecks.map((check) => `${check.kind}: ${check.message}`).join('; ') ||
		(result.message ?? '')
	return {
		reason: `Publishing pushed commit ${result.commit} returned ${result.status}${detail ? `: ${detail}` : '.'}`,
		platform: failedChecks.some(isPlatformCheckFailure),
	}
}
