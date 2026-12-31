import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { z } from 'zod'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	withDeadline,
	outboundTimeoutMs,
} from '@kody-internal/shared/with-deadline.ts'
import {
	authorizeOrgWide,
	checkOrgWide,
	computeEffectivePermissions,
} from '#worker/authorization/authorize.ts'
import { redactBuildText } from '#worker/run-records/build-output.ts'
import { runLogRpc } from '#worker/run-records/service.ts'
import {
	activeBuildRefreshMs,
	isUploadBuild,
	type BuildFilters,
} from '#universal/builds.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { listBuildBindings } from '#worker/package-registry/repo.ts'
import { isSavedPackageLocked } from '#worker/package-registry/package-publish-lock.ts'
import { listPublishedBundleArtifactProvenance } from '#worker/repo/published-bundle-artifacts-repo.ts'
import { packageRunResultKey } from '#worker/repo/package-run-staging-keys.ts'
import type { CheckRepository } from '#worker/package-runtime/build-commit-check.ts'
import { workflowStatusRefreshTtlMs } from '#worker/package-runtime/workflow-statuses.ts'

const safeMessage = z.string().transform(redactBuildText)
const check = z.object({
	kind: z.string(),
	failureOrigin: z.enum(['platform', 'author']).optional(),
	ok: z.boolean(),
	message: safeMessage,
})
const resultSchema = z.object({
	static_dependents: z
		.object({
			total: z.number(),
			stale: z.number(),
			truncated: z.boolean(),
			items: z.array(
				z.object({
					kody_id: z.string(),
					name: z.string(),
					stale: z.boolean(),
					artifact_count: z.number(),
					entrypoints: z.array(z.string()),
					entrypoints_truncated: z.boolean(),
				}),
			),
		})
		.optional(),
	ok: z.boolean().optional(),
	package_name: z.string().nullish(),
	status: z.string().optional(),
	checks: z.array(check).optional(),
	failed_checks: z.array(check).optional(),
	phase_timings: z.record(z.string(), z.number()).optional(),
	artifacts_rebuilt: z.boolean().optional(),
	published_commit: z.string().nullish(),
	previous_commit: z.string().nullish(),
	winning_workflow_id: z.string().optional(),
	pending_commit: z.string().nullish(),
	held_commit: z.string().nullish(),
	serving_commit: z.string().nullish(),
	message: safeMessage.optional(),
	notices: z.array(safeMessage).optional(),
	hosted_app_url: z.string().nullish(),
	build_origin: z
		.object({
			origin: z.string(),
			context_name: z.string().nullish(),
			fell_back_to_cloud: z.boolean().optional(),
			fallback_reason: safeMessage.nullish(),
			attempts: z
				.array(
					z.object({
						target: z.string(),
						name: z.string().optional(),
						outcome: z.string(),
						reason: safeMessage.optional(),
					}),
				)
				.optional(),
		})
		.optional(),
})

async function readResult(env: Env, key: string) {
	const stored = await withDeadline(
		{ label: 'repo_session_blobs.get', timeoutMs: outboundTimeoutMs.r2 },
		() => env.REPO_SESSION_BLOBS.get(key),
	)
	if (!stored) return null
	const body = await stored.json<{ kind: string; result?: unknown }>()
	const parsed = resultSchema.safeParse(
		body?.kind === 'packageCheck' ? body : body?.result,
	)
	if (!parsed.success)
		throw new Error('Unexpected package build result format.')
	return parsed.data
}

export class BuildNotFoundError extends McpCallerError {
	constructor() {
		super('Build not found.')
	}
}

export async function buildScope(
	env: Env,
	request: RequestContext | null | undefined,
) {
	if (!request?.membership) throw new McpCallerError('Organization not found.')
	const ctx = { env, request }
	const access = await computeEffectivePermissions(ctx)
	const permission = checkOrgWide(access, 'package:read')
	if (!permission.allowed) throw permission.error
	const userId = request.org.id
	const rpc = runLogRpc({ env, userId })
	const canSeeLogs = checkOrgWide(access, 'job:read').allowed
	const canCancel = checkOrgWide(access, 'job:execute').allowed
	const canPublish = checkOrgWide(access, 'package:publish').allowed
	const snapshot = async (
		id: string,
		after?: number,
		wait = false,
		outputRevision?: number,
	) => {
		const data = await withDeadline(
			{
				label: 'run_log.read_build_snapshot',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				rpc.readBuildSnapshot({
					owner: userId,
					id,
					after,
					wait,
					outputRevision,
					includeAttempts: canSeeLogs,
				}),
		)
		if (!data) throw new BuildNotFoundError()
		return data
	}
	// Reconciled pushes are readable only while the same source is still
	// bound to this org, matching getPackageRunForUser.
	const bindingFor = async (record: {
		run: { packageId: string | null; kind: string }
		sourceId: string | null
	}) => {
		const { run, sourceId } = record
		if (!run.packageId || !sourceId) {
			if (run.kind === 'Push') throw new BuildNotFoundError()
			return null
		}
		const binding = (
			await listBuildBindings(env.APP_DB, userId, [run.packageId])
		).get(run.packageId)
		if (binding?.source_id !== sourceId) {
			if (run.kind === 'Push') throw new BuildNotFoundError()
			return null
		}
		return binding
	}
	const find = async (id: string) => {
		const data = await withDeadline(
			{
				label: 'run_log.list_builds',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() => rpc.listBuilds({ owner: userId, id, limit: 1 }),
		)
		const record = data.records[0]
		if (!record) throw new BuildNotFoundError()
		if (record.run.kind === 'Push') await bindingFor(record)
		return record
	}
	const stale = (record: {
		run: { active: boolean; kind: NonNullable<BuildFilters['kind']> }
		updatedAt: string
	}) =>
		record.run.active &&
		!isUploadBuild(record.run.kind) &&
		Date.now() - Date.parse(record.updatedAt) >= workflowStatusRefreshTtlMs
	const refresh = async (id: string) => {
		const { getPackageRunForUser } =
			await import('#worker/package-runtime/package-workflows.ts')
		return getPackageRunForUser({ env, userId, id })
	}
	return {
		canSeeLogs,
		async list(
			input: BuildFilters,
			defer?: (task: Promise<unknown>) => void,
			afterRevision?: string,
		) {
			const { repo, q, kind, state, period, before, after } = input
			const days =
				period === '24h'
					? 1
					: period === '7d'
						? 7
						: period === '30d'
							? 30
							: null
			const since = days
				? new Date(Date.now() - days * 86_400_000).toISOString()
				: undefined
			const { records, nextCursor, previousCursor, revision } =
				await withDeadline(
					{
						label: 'run_log.list_builds',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						rpc.listBuilds({
							owner: userId,
							limit: 30,
							afterRevision,
							repo,
							q,
							kind,
							state,
							before,
							after,
							since,
						}),
				)
			const pushed = records.flatMap(({ run }) =>
				run.kind === 'Push' && run.packageId ? [run.packageId] : [],
			)
			const bindings = await listBuildBindings(env.APP_DB, userId, pushed)
			const visible = records.filter(
				({ run, sourceId }) =>
					run.kind !== 'Push' ||
					Boolean(
						run.packageId &&
						sourceId &&
						bindings.get(run.packageId)?.source_id === sourceId,
					),
			)
			// An engine interruption can bypass the workflow's terminal write.
			// Reconcile one idle run in the background per refresh. A quiet
			// builder must not delay the list or fan out an RPC per visible row.
			if (defer) {
				const idle = visible.filter(stale)
				const record = idle.length
					? idle[Math.floor(Date.now() / activeBuildRefreshMs) % idle.length]
					: undefined
				if (record)
					defer(
						refresh(record.run.id).catch((error: unknown) =>
							reportHandledError('build-list-refresh', error),
						),
					)
			}
			return {
				runs: visible.map(({ run }) => run),
				revision,
				canPublish,
				nextCursor,
				previousCursor,
				asOf: Date.now(),
			}
		},
		async refs(repo: string) {
			await authorizeOrgWide(ctx, 'package:publish')
			const { listBuildRefs } =
				await import('#worker/package-runtime/build-commit-check.ts')
			return listBuildRefs(env, request, repo)
		},
		async check(
			user: McpUserContext,
			target: { id: string } | CheckRepository,
		) {
			await authorizeOrgWide(ctx, 'package:publish')
			const { dispatchBuildCheck } =
				await import('#worker/package-runtime/build-commit-check.ts')
			if ('repo' in target)
				return dispatchBuildCheck(env, request, user, target)
			const { run, sourceId } = await find(target.id)
			if (run.active)
				throw new McpCallerError(
					'Wait for the build to finish before rerunning checks.',
				)
			if (!sourceId || !run.packageId || !run.commit)
				throw new McpCallerError(
					'This build has no saved commit. Check the uploaded files again from the CLI.',
				)
			return dispatchBuildCheck(env, request, user, {
				packageId: run.packageId,
				sourceId,
				commit: run.commit,
				rerunOf: run.id,
				gitRef: run.progress?.gitRef,
			})
		},
		async artifacts(id: string) {
			const record = await find(id)
			const { run, sourceId } = record
			if (
				run.kind === 'Check' ||
				isUploadBuild(run.kind) ||
				!sourceId ||
				!run.commit ||
				run.state !== 'passed'
			)
				throw new BuildNotFoundError()
			// find() already validated reconciled pushes.
			if (run.kind !== 'Push' && !(await bindingFor(record)))
				throw new BuildNotFoundError()
			return listPublishedBundleArtifactProvenance(env.APP_DB, {
				userId,
				sourceId,
				publishedCommit: run.commit,
			})
		},
		async cancel(id: string) {
			await authorizeOrgWide(ctx, 'job:execute')
			const { run } = await find(id)
			if (isUploadBuild(run.kind))
				throw new McpCallerError('Stop this build on the machine running it.')
			const { cancelWorkflowRunForUser } =
				await import('#worker/package-runtime/package-workflows.ts')
			return (
				await cancelWorkflowRunForUser({ env, userId, workflowRunId: id })
			).outcome
		},
		async read(id: string, after?: number, outputRevision = 0) {
			let page = await snapshot(id, after, after != null, outputRevision)
			if (stale(page)) {
				// The workflow engine can stop an instance without a terminal write.
				const fresh = await refresh(id)
				if (fresh && fresh.status !== page.run.status)
					page = await snapshot(id, after)
			}
			// A later secret registration can revoke output behind this cursor.
			// Rebuild the snapshot instead of appending to a stale transcript.
			if (after != null && page.outputRevision !== outputRevision)
				page = await snapshot(id)
			let events = page.events
			while (page.more) {
				const next = await snapshot(id, events.at(-1)?.seq)
				if (next.outputRevision !== page.outputRevision) {
					page = await snapshot(id)
					events = page.events
				} else {
					page = next
					events.push(...page.events)
				}
			}
			const { run, previous, attempts } = page
			const [binding, evidence] = await Promise.all([
				run.kind === 'Push' ||
				(!run.active && (canPublish || run.kind === 'Publish'))
					? bindingFor(page)
					: null,
				run.active || isUploadBuild(run.kind)
					? null
					: readResult(env, packageRunResultKey(userId, id)).catch(
							(error: unknown) => {
								reportHandledError('build-result-read', error)
								return 'unavailable' as const
							},
						),
			])
			const result = evidence === 'unavailable' ? null : evidence
			// Older completed checks predate the outcome marker in progress.
			// Use the authoring result while it is still available.
			if (run.state === 'finished' && result?.ok != null) {
				run.state = result.ok ? 'passed' : 'failed'
				run.status = run.state
			}
			if (!run.active && run.state !== 'cancelled' && result?.status) {
				if (
					result.status === 'held_for_approval' ||
					result.status === 'approval_required'
				)
					run.state = 'approval'
				if (result.status === 'superseded' || result.status === 'deduped')
					run.state = 'skipped'
				if (result.status === 'checks_failed') run.state = 'failed'
				run.status = run.state
			}
			return {
				run,
				events,
				...(page.outputRevision ? { outputRevision: page.outputRevision } : {}),
				result,
				...(evidence === 'unavailable' ? { resultUnavailable: true } : {}),
				attempts,
				previous,
				canCancel: canCancel && !isUploadBuild(run.kind),
				...(page.related ? { related: page.related } : {}),
				...(page.awaitingPublish ? { awaitingPublish: true } : {}),
				canViewWorkflow: canSeeLogs,
				canInspectArtifacts: Boolean(
					binding &&
					run.kind !== 'Check' &&
					!isUploadBuild(run.kind) &&
					run.state === 'passed' &&
					run.commit,
				),
				canReview: canPublish && run.state === 'approval',
				asOf: Date.now(),
				canCheck: Boolean(
					canPublish &&
					!run.active &&
					run.packageId &&
					run.commit &&
					binding &&
					!isSavedPackageLocked(binding.locked_at) &&
					(result?.status ?? run.progress?.phase) !== 'protected',
				),
			}
		},
	}
}
