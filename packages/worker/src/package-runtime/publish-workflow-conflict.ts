import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { reconciledPushPublishWorkflowName } from '#worker/jobs/reconciled-push-publish.constants.ts'
import { getEntitySourceByIdForUser } from '#worker/repo/entity-sources.ts'
import { packageRunResultKey } from '#worker/repo/package-run-staging-keys.ts'
import { isArtifactsHeadChangedBeforePublishMessage } from '#worker/repo/publish-concurrency-caller-error.ts'
import { findCompetingPackagePublishes } from '#worker/run-records/service.ts'
import type { PackagePublishProjectionScope } from '#worker/run-records/workflow-projection.ts'

export type PublishDeduplicatedResult = {
	status: 'deduped'
	commit: string
	winning_workflow_id: string
	message: string
}

export async function writePublishWorkflowResult(input: {
	env: Env
	userId: OwnerId
	runId: string
	result: unknown
	reconciled?: true
}) {
	const { env, userId, runId, result, reconciled } = input
	await withDeadline(
		{ label: 'repo_session_blobs.put', timeoutMs: outboundTimeoutMs.r2 },
		() =>
			env.REPO_SESSION_BLOBS.put(
				packageRunResultKey(userId, runId),
				JSON.stringify({
					kind: reconciled
						? reconciledPushPublishWorkflowName
						: 'packagePublishExternalPush',
					result,
				}),
				{ httpMetadata: { contentType: 'application/json' } },
			),
	)
}

export async function classifyPublishWorkflowConflict(input: {
	env: Env
	userId: OwnerId
	scope: (PackagePublishProjectionScope & { runId: string }) | null
	message: string
}) {
	const { env, userId, scope, message } = input
	const finalMessage = message
		.replace(
			' Retry the publish (or re-run so the newest pushed commit publishes).',
			'',
		)
		.replace(' Retry the publish.', '')
	const superseded = { kind: 'superseded' as const, message: finalMessage }
	if (!scope || isArtifactsHeadChangedBeforePublishMessage(message))
		return superseded

	try {
		const candidates = await findCompetingPackagePublishes({
			env,
			userId,
			scope,
		})
		const source = await getEntitySourceByIdForUser(env.APP_DB, {
			id: scope.sourceId,
			userId,
		})
		const publishedCommit = source?.published_commit
		const active = candidates.filter((run) => run.status !== 'complete')
		const landed: Array<string> = []
		if (publishedCommit) {
			const publishedCandidates =
				publishedCommit === scope.commit
					? candidates
					: await findCompetingPackagePublishes({
							env,
							userId,
							scope: { ...scope, commit: publishedCommit, completedOnly: true },
						})
			for (const run of publishedCandidates) {
				if (run.status !== 'complete' || run.enqueuedCommit !== publishedCommit)
					continue
				const reconciled =
					run.workflowName === reconciledPushPublishWorkflowName
				const key = packageRunResultKey(userId, run.id)
				const object = await withDeadline(
					{ label: 'repo_session_blobs.get', timeoutMs: outboundTimeoutMs.r2 },
					() => env.REPO_SESSION_BLOBS.get(key),
				)
				const stored = await object?.json<{
					result?: {
						status?: string
						commit?: string
						published_commit?: string
					}
				}>()
				if (
					stored?.result?.status === 'published' &&
					(reconciled
						? stored.result.commit
						: stored.result.published_commit) === publishedCommit
				) {
					if (publishedCommit !== scope.commit) return superseded
					landed.push(run.id)
				}
			}
		}
		const winner =
			landed.length === 1
				? landed[0]
				: landed.length === 0 && active.length === 1
					? active[0]?.id
					: undefined
		if (!winner) return superseded
		return {
			kind: 'deduped' as const,
			result: {
				status: 'deduped',
				commit: scope.commit,
				winning_workflow_id: winner,
				message: `Publish of commit ${scope.commit} is handled by workflow ${winner}.`,
			} satisfies PublishDeduplicatedResult,
		}
	} catch {
		return { kind: 'superseded' as const, message: finalMessage }
	}
}
