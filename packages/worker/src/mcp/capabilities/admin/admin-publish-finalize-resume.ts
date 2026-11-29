// effect-edge: capability handlers return Promises to the MCP capability registry
import {
	catchThrown,
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	countUnbuiltPublishedPackageArtifactTargets,
	rebuildPublishedPackageArtifactsViaRepoSession,
} from '#mcp/capabilities/repo/package-artifact-rebuild.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { publishedPublishChecksAreCurrent } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { getSavedPackageByIdInAnyOrg } from '#worker/package-registry/repo.ts'
import {
	kodyPublishedBranchName,
	resolveArtifactSourceHead,
	resolveArtifactSourceKodyPublishedTip,
} from '#worker/repo/artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { readPublishGitNoteFromArtifactsRepo } from '#worker/repo/publish-git-notes.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'

const outcomeSchema = z.object({
	packageId: z.string(),
	ownerUserId: z.string().nullable(),
	sourceId: z.string().nullable(),
	publishedCommit: z.string().nullable(),
	outcome: z.enum([
		'complete',
		'incomplete',
		'resumed',
		'partially_resumed',
		'skipped_not_found',
		'skipped_unpublished',
		'skipped_head_differs',
		'failed',
	]),
	sealed: z.boolean().optional(),
	staleJobCount: z.number().int().nonnegative().optional(),
	publishNoteFound: z.boolean().optional(),
	unbuiltArtifactTargetCount: z.number().int().nonnegative().optional(),
	rebuiltTargetCount: z.number().int().nonnegative().optional(),
	remainingTargetCount: z.number().int().nonnegative().optional(),
	error: z.string().optional(),
})

const inputSchema = z.object({
	packageIds: z
		.array(z.string().min(1))
		.min(1)
		.max(10)
		.describe(
			'Saved package ids to inspect (and resume when dryRun is false).',
		),
	dryRun: z
		.boolean()
		.optional()
		.describe(
			'When true (default), report whether each live published commit finished its publish. Set false to finish incomplete ones.',
		),
	maxTargets: z
		.number()
		.int()
		.min(1)
		.max(500)
		.optional()
		.describe(
			'Apply only: rebuild at most this many unbuilt artifact targets per package in this call, so a large package fits the execute time limit. An outcome of partially_resumed with remainingTargetCount means call again; already built targets are skipped.',
		),
})

const outputSchema = z.object({
	dryRun: z.boolean(),
	outcomes: z.array(outcomeSchema),
})

type Outcome = z.infer<typeof outcomeSchema>

function describeResumeFailure(result: object) {
	if ('failed_checks' in result && Array.isArray(result.failed_checks)) {
		const failed = result.failed_checks
			.filter((check: { ok?: boolean }) => check.ok === false)
			.map(
				(check: { kind?: string; message?: string }) =>
					`${check.kind}: ${String(check.message ?? '').slice(0, 600)}`,
			)
		if (failed.length > 0) return `: ${failed.join('; ')}`
	}
	return 'message' in result && result.message ? `: ${result.message}` : ''
}

function rebuiltOutcome<State extends object>(
	state: State,
	rebuild: { rebuiltTargetCount: number; remainingTargetCount?: number },
) {
	const remaining = rebuild.remainingTargetCount ?? 0
	return {
		...state,
		outcome:
			remaining > 0 ? ('partially_resumed' as const) : ('resumed' as const),
		rebuiltTargetCount: rebuild.rebuiltTargetCount,
		...(remaining > 0 ? { remainingTargetCount: remaining } : {}),
	}
}

const resumePackage = Effect.fn('admin-publish-finalize-resume.resumePackage')(
	function* (input: {
		env: Env
		baseUrl: string
		packageId: string
		dryRun: boolean
		maxTargets?: number
	}): Effect.fn.Return<Outcome, unknown> {
		const savedPackage = yield* legacy('getSavedPackageByIdInAnyOrg', () =>
			getSavedPackageByIdInAnyOrg(input.env.APP_DB, input.packageId),
		)
		const base = {
			packageId: input.packageId,
			ownerUserId: savedPackage?.userId ?? null,
			sourceId: savedPackage?.sourceId ?? null,
			publishedCommit: null,
		}
		const source = savedPackage
			? yield* legacy('getEntitySourceById', () =>
					getEntitySourceById(input.env.APP_DB, savedPackage.sourceId),
				)
			: null
		if (!savedPackage || !source || source.entity_kind !== 'package') {
			return { ...base, outcome: 'skipped_not_found' }
		}
		const publishedCommit = source.published_commit
		if (!publishedCommit) return { ...base, outcome: 'skipped_unpublished' }
		const withCommit = { ...base, publishedCommit }
		return yield* Effect.gen(function* (): Effect.fn.Return<Outcome, unknown> {
			// Only the live tip is finished; the source itself is never moved. A
			// published-only codemod publish lives on kody-published, not HEAD.
			const head = yield* legacy('resolveArtifactSourceHead', () =>
				resolveArtifactSourceHead(input.env, source.repo_id),
			)
			const branch =
				head.commit === publishedCommit
					? null
					: (yield* legacy('resolveArtifactSourceKodyPublishedTip', () =>
								resolveArtifactSourceKodyPublishedTip(
									input.env,
									source.repo_id,
								),
						  )) === publishedCommit
						? kodyPublishedBranchName
						: undefined
			if (branch === undefined) {
				return { ...withCommit, outcome: 'skipped_head_differs' }
			}
			const ownerUserId = source.user_id
			const sealed = yield* legacy('publishedPublishChecksAreCurrent', () =>
				publishedPublishChecksAreCurrent({
					env: input.env,
					sourceId: source.id,
					publishedCommit,
				}),
			)
			const jobs = yield* legacy('listJobsForUser', () =>
				jobsData(input.env).listJobsForUser({
					userId: ownerUserId,
				}),
			)
			const staleJobCount = jobs.filter(
				(row) =>
					row.source_id === source.id &&
					row.record.publishedCommit !== publishedCommit,
			).length
			const publishNoteFound = (yield* legacy(
				'readPublishGitNoteFromArtifactsRepo',
				() =>
					readPublishGitNoteFromArtifactsRepo({
						env: input.env,
						repoId: source.repo_id,
						commitOid: publishedCommit,
					}),
			)).found
			const sessionId = `admin-publish-resume-${source.id}`
			const state = { ...withCommit, sealed, staleJobCount, publishNoteFound }
			if (input.dryRun) {
				const { unbuiltCount } = yield* legacy(
					'countUnbuiltPublishedPackageArtifactTargets',
					() =>
						countUnbuiltPublishedPackageArtifactTargets({
							env: input.env,
							rpcSessionId: sessionId,
							sourceId: source.id,
							userId: ownerUserId,
							publishedCommit,
						}),
				)
				return {
					...state,
					unbuiltArtifactTargetCount: unbuiltCount,
					outcome:
						sealed &&
						staleJobCount === 0 &&
						publishNoteFound &&
						unbuiltCount === 0
							? 'complete'
							: 'incomplete',
				}
			}
			// Sealed, attributed, and noted: checks already passed for this commit,
			// so only the artifact rebuild is missing. Re-running checks would add
			// nothing and can hit the isolate CPU limit on large trees.
			if (sealed && staleJobCount === 0 && publishNoteFound) {
				const rebuild = yield* legacy(
					'rebuildPublishedPackageArtifactsViaRepoSession',
					() =>
						rebuildPublishedPackageArtifactsViaRepoSession({
							env: input.env,
							rpcSessionId: sessionId,
							sourceId: source.id,
							userId: ownerUserId,
							publishedCommit,
							baseUrl: input.baseUrl,
							maxTargets: input.maxTargets,
						}),
				)
				return rebuiltOutcome(state, rebuild)
			}
			const result = yield* legacy('publishFromExternalRef', () =>
				repoSessionRpc(input.env, sessionId).publishFromExternalRef({
					sessionId,
					sourceId: source.id,
					userId: ownerUserId,
					newCommit: publishedCommit,
					...(branch ? { branch } : {}),
					expectedHead: publishedCommit,
					allowForce: false,
					baseUrl: input.baseUrl,
					rebuildPackageArtifacts: false,
					requestedByUserId: null,
					deferBundleCheckToRebuild: true,
					resumeFinalize: true,
				}),
			)
			if (result.status !== 'already_published') {
				return {
					...state,
					outcome: 'failed',
					error: `Resume returned ${result.status}${describeResumeFailure(result)}`,
				}
			}
			const rebuild = yield* legacy(
				'rebuildPublishedPackageArtifactsViaRepoSession',
				() =>
					rebuildPublishedPackageArtifactsViaRepoSession({
						env: input.env,
						rpcSessionId: sessionId,
						sourceId: source.id,
						userId: ownerUserId,
						publishedCommit,
						baseUrl: input.baseUrl,
						...(result.force_artifact_rebuild ? { force: true } : {}),
						maxTargets: input.maxTargets,
					}),
			)
			return rebuiltOutcome(state, rebuild)
		}).pipe(
			catchThrown((error) =>
				Effect.sync((): Outcome => ({
					...withCommit,
					outcome: 'failed',
					error: getErrorMessage(error),
				})),
			),
		)
	},
)

export const adminPublishFinalizeResumeCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		destructive: true,
		name: 'adminPublishFinalizeResume',
		contextRuns: 'deny',
		description:
			'Finish an interrupted publish of the live published commit for specific saved packages: a publish that moved published_commit but died (Durable Object reset or CPU limit) before the credential stamp, package projection and job attribution, publish note, and bundle artifacts landed. Re-runs checks and those steps at the current published commit only (a sealed commit with attributed jobs and a publish note skips straight to the artifact rebuild); never moves the source or published_commit, and skips packages whose published_commit is neither the Artifacts HEAD nor the kody-published tip (published-only codemod publishes). dryRun default is true (reports sealed, stale job count, whether the publish note exists, and unbuilt bundle artifact targets).',
		keywords: [
			'admin',
			'package',
			'publish',
			'resume',
			'finalize',
			'interrupted',
			'jobs',
			'publish note',
			'artifact',
			'rebuild',
		],
		inputSchema,
		outputSchema,
		handler(args, ctx) {
			return runEdge(
				Effect.gen(function* () {
					const dryRun = args.dryRun !== false
					return yield* auditAdminCapabilityInvocation(
						ctx,
						'adminPublishFinalizeResume',
						Effect.gen(function* () {
							const outcomes: Array<Outcome> = []
							for (const packageId of args.packageIds) {
								outcomes.push(
									yield* resumePackage({
										env: ctx.env,
										baseUrl: ctx.callerContext.baseUrl,
										packageId,
										dryRun,
										maxTargets: args.maxTargets,
									}),
								)
							}
							return { dryRun, outcomes }
						}),
						{
							successReason: (result) =>
								`dry_run=${result.dryRun};${result.outcomes.map((entry) => `${entry.packageId}=${entry.outcome}`).join(',')}`,
						},
					)
				}),
			)
		},
	},
)
