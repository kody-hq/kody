import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { resolveBackgroundMcpUser } from '#worker/identity/background-mcp-user.ts'
import { dispatchDurableRun } from '#mcp/capabilities/durable-escalation.ts'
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
	commit: string
	pusher: string | null
}): Promise<'dispatched'> {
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
		enqueuedCommit: input.commit,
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
export async function publishReconciledPush(input: {
	env: Env
	userId: OwnerId
	params: ReconciledPushPublishParams
	now?: Date
}) {
	const { env, params } = input
	const sessionId = `external-reconcile-${params.source_id}`
	const result = await withDeadline(
		{
			label: 'repo_session.publish_from_external_ref',
			timeoutMs: outboundTimeoutMs.durableObjectLongWork,
		},
		() =>
			repoSessionRpc(env, sessionId).publishFromExternalRef({
				sessionId,
				sourceId: params.source_id,
				userId: input.userId,
				newCommit: params.commit,
				expectedHead: params.commit,
				allowForce: false,
				baseUrl: params.base_url,
				requestedByUserId: params.pusher,
			}),
	).catch((error: unknown) => {
		const message = getErrorMessage(error)
		// A newer push or publish moved HEAD or the published commit while
		// this run was publishing, so that publish wins. The thrown guard is
		// matched by message because its class does not survive RPC.
		if (isPublishConcurrencyCallerMessage(message)) {
			return { status: 'superseded' as const, message }
		}
		throw error
	})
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
						message: check.message.slice(0, 600),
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
	if (result.status === 'published' || result.status === 'already_published') {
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
