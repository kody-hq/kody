import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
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
import { updateEntitySource } from '#worker/repo/entity-sources.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import {
	deriveRequestContext,
	requestLineage,
} from '#worker/request-context/request-context.ts'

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
export const dispatchReconciledPushPublish = Effect.fn(
	'reconciled-push-publish.dispatchReconciledPushPublish',
)(function* (input: {
	env: Env
	baseUrl: string
	source: { id: string; user_id: OwnerId; entity_id: string }
	commit: string
	pusher: string | null
}): Effect.fn.Return<'dispatched', unknown> {
	const { source } = input
	const lineage = requestLineage(
		deriveRequestContext({
			user: yield* legacy(
				'reconciled-push-publish.dispatchReconciledPushPublish.resolveBackgroundMcpUser',
				() => resolveBackgroundMcpUser(input.env.APP_DB, source.user_id),
			),
			source: { kind: 'platform-event', sourceId: reconcileSourceId },
		}),
	)
	const outcome = yield* legacy(
		'reconciled-push-publish.dispatchReconciledPushPublish.dispatchDurableRun',
		() =>
			dispatchDurableRun({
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
			}),
	)
	if (outcome.kind === 'failed') {
		if (outcome.error instanceof Error) return yield* Effect.fail(outcome.error)
		return yield* Effect.fail(new Error(getErrorMessage(outcome.error)))
	}
	return 'dispatched'
})

/**
 * Publishes the pushed HEAD as the person who pushed it and settles the
 * source's reconcile state: a published HEAD leaves the reconcile set, and a
 * HEAD whose checks failed is skipped for the failed-head window.
 */
export const publishReconciledPush = Effect.fn(
	'reconciled-push-publish.publishReconciledPush',
)(function* (input: {
	env: Env
	userId: OwnerId
	params: ReconciledPushPublishParams
	now?: Date
}) {
	const { env, params } = input
	const sessionId = `external-reconcile-${params.source_id}`
	const result = yield* legacy(
		'reconciled-push-publish.publishReconciledPush.publishFromExternalRef',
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
	)
	const settled =
		result.status === 'published' || result.status === 'already_published'
	const now = (
		input.now ?? new Date(yield* Clock.currentTimeMillis)
	).toISOString()
	yield* legacy(
		'reconciled-push-publish.publishReconciledPush.updateEntitySource',
		() =>
			updateEntitySource(env.APP_DB, {
				id: params.source_id,
				userId: input.userId,
				lastExternalCheckAt: now,
				...(settled
					? {
							externalCheckUntil: null,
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
			}),
	)
	// Once HEAD is published, an expired write token cannot push anything newer.
	if (settled) {
		yield* Effect.catchCause(
			Effect.gen(function* () {
				const argument1 = {
					db: env.APP_DB,
					scope: { orgId: input.userId, packageId: params.package_id },
					now: input.now ?? new Date(yield* Clock.currentTimeMillis),
				}
				return yield* legacy(
					'reconciled-push-publish.publishReconciledPush.clearExpiredPackageGitWriteMinters',
					() => clearExpiredPackageGitWriteMinters(argument1),
				)
			}),
			(cause) =>
				Effect.sync(() =>
					((error: unknown) => {
						console.warn(
							'reconciled_push_publish: could not clear expired git write minters, so a later push may publish as unknown',
							error,
						)
					})(Cause.squash(cause)),
				),
		)
	}
	return { status: result.status, commit: params.commit }
})

/**
 * A run that died (timeout, crash) backs its HEAD off like a failed check, so
 * the next ticks do not start the same heavy publish again every five minutes.
 */
export const backOffReconciledPush = Effect.fn(
	'reconciled-push-publish.backOffReconciledPush',
)(function* (input: {
	env: Env
	userId: OwnerId
	params: ReconciledPushPublishParams
	now?: Date
}) {
	const now = (
		input.now ?? new Date(yield* Clock.currentTimeMillis)
	).toISOString()
	yield* legacy(
		'reconciled-push-publish.backOffReconciledPush.updateEntitySource',
		() =>
			updateEntitySource(input.env.APP_DB, {
				id: input.params.source_id,
				userId: input.userId,
				lastExternalCheckAt: now,
				externalCheckFailedCommit: input.params.commit,
				externalCheckFailedAt: now,
			}),
	)
})

/** Why a reconciled publish run that did not publish fails, or null. */
export function reconciledPushRefusalReason(result: {
	status: string
	commit: string
}): string | null {
	if (result.status === 'published' || result.status === 'already_published') {
		return null
	}
	return `Publishing pushed commit ${result.commit} returned ${result.status}.`
}
