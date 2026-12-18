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
	resolveArtifactSourceBranchTip,
	resolveArtifactSourceHead,
} from '#worker/repo/artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { readPublishGitNoteFromArtifactsRepo } from '#worker/repo/publish-git-notes.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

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

async function resolveCodemodBranchForPublishedCommit(input: {
	env: Env
	packageId: string
	repoId: string
	publishedCommit: string
}): Promise<string | null> {
	const migration = await input.env.APP_DB.prepare(
		`SELECT runs.codemod_id
		FROM package_codemod_run_items AS items
		JOIN package_codemod_runs AS runs ON runs.id = items.run_id
		WHERE items.package_id = ? AND items.proposed_commit = ?
		ORDER BY items.created_at DESC
		LIMIT 1`,
	)
		.bind(input.packageId, input.publishedCommit)
		.first<{ codemod_id: string }>()
	if (!migration) return null
	const branch = `kody/codemod-${migration.codemod_id}`
	const tip = await withDeadline(
		{
			label: 'artifacts.source_branch_tip',
			timeoutMs: outboundTimeoutMs.artifacts,
		},
		() => resolveArtifactSourceBranchTip(input.env, input.repoId, branch),
	)
	return tip === input.publishedCommit ? branch : null
}

async function resumePackage(input: {
	env: Env
	baseUrl: string
	packageId: string
	dryRun: boolean
	maxTargets?: number
}): Promise<Outcome> {
	const savedPackage = await getSavedPackageByIdInAnyOrg(
		input.env.APP_DB,
		input.packageId,
	)
	const base = {
		packageId: input.packageId,
		ownerUserId: savedPackage?.userId ?? null,
		sourceId: savedPackage?.sourceId ?? null,
		publishedCommit: null,
	}
	const source = savedPackage
		? await getEntitySourceById(input.env.APP_DB, savedPackage.sourceId)
		: null
	if (!savedPackage || !source || source.entity_kind !== 'package') {
		return { ...base, outcome: 'skipped_not_found' }
	}
	const publishedCommit = source.published_commit
	if (!publishedCommit) return { ...base, outcome: 'skipped_unpublished' }
	const withCommit = { ...base, publishedCommit }
	try {
		// Only the live tip is finished; the source itself is never moved.
		const head = await withDeadline(
			{
				label: 'artifacts.source_head',
				timeoutMs: outboundTimeoutMs.artifacts,
			},
			() => resolveArtifactSourceHead(input.env, source.repo_id),
		)
		const branch =
			head.commit === publishedCommit
				? null
				: await resolveCodemodBranchForPublishedCommit({
						env: input.env,
						packageId: input.packageId,
						repoId: source.repo_id,
						publishedCommit,
					})
		if (head.commit !== publishedCommit && branch == null) {
			return { ...withCommit, outcome: 'skipped_head_differs' }
		}
		const ownerUserId = source.user_id
		const sealed = await publishedPublishChecksAreCurrent({
			env: input.env,
			sourceId: source.id,
			publishedCommit,
			publishedAttempt: source.published_attempt ?? 0,
		})
		const jobs = await jobsData(input.env).listJobsForUser({
			userId: ownerUserId,
		})
		const staleJobCount = jobs.filter(
			(row) =>
				row.source_id === source.id &&
				row.record.publishedCommit !== publishedCommit,
		).length
		const publishNoteFound = (
			await readPublishGitNoteFromArtifactsRepo({
				env: input.env,
				repoId: source.repo_id,
				commitOid: publishedCommit,
			})
		).found
		const sessionId = `admin-publish-resume-${source.id}`
		const state = { ...withCommit, sealed, staleJobCount, publishNoteFound }
		if (input.dryRun) {
			const { unbuiltCount } =
				await countUnbuiltPublishedPackageArtifactTargets({
					env: input.env,
					rpcSessionId: sessionId,
					sourceId: source.id,
					userId: ownerUserId,
					publishedCommit,
				})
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
			const rebuild = await rebuildPublishedPackageArtifactsViaRepoSession({
				env: input.env,
				rpcSessionId: sessionId,
				sourceId: source.id,
				userId: ownerUserId,
				publishedCommit,
				baseUrl: input.baseUrl,
				maxTargets: input.maxTargets,
			})
			return rebuiltOutcome(state, rebuild)
		}
		const result = await withDeadline(
			{
				label: 'repo_session.publish_from_external_ref',
				timeoutMs: outboundTimeoutMs.durableObjectLongWork,
			},
			() =>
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
		const rebuild = await rebuildPublishedPackageArtifactsViaRepoSession({
			env: input.env,
			rpcSessionId: sessionId,
			sourceId: source.id,
			userId: ownerUserId,
			publishedCommit,
			baseUrl: input.baseUrl,
			...(result.force_artifact_rebuild ? { force: true } : {}),
			maxTargets: input.maxTargets,
		})
		return rebuiltOutcome(state, rebuild)
	} catch (error) {
		return { ...withCommit, outcome: 'failed', error: getErrorMessage(error) }
	}
}

export const adminPublishFinalizeResumeCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		destructive: true,
		name: 'adminPublishFinalizeResume',
		contextRuns: 'deny',
		description:
			'Resume interrupted credential stamping, projection, job attribution, publish note and artifacts at the live published_commit. Re-runs checks unless already sealed with attribution and note (then rebuilds only). Never moves source/tip. Skip commits not at Artifacts HEAD or on a matching ledger kody/codemod branch. dryRun defaults true; returns seal, stale jobs, note and missing artifact targets.',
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
		async handler(args, ctx) {
			const dryRun = args.dryRun !== false
			return auditAdminCapabilityInvocation(
				ctx,
				'adminPublishFinalizeResume',
				async () => {
					const outcomes: Array<Outcome> = []
					for (const packageId of args.packageIds) {
						outcomes.push(
							await resumePackage({
								env: ctx.env,
								baseUrl: ctx.callerContext.baseUrl,
								packageId,
								dryRun,
								maxTargets: args.maxTargets,
							}),
						)
					}
					return { dryRun, outcomes }
				},
				{
					successReason: (result) =>
						`dry_run=${result.dryRun};${result.outcomes.map((entry) => `${entry.packageId}=${entry.outcome}`).join(',')}`,
				},
			)
		},
	},
)

export const adminAdoptPackageFinalizationCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		destructive: true,
		name: 'adminAdoptPackageFinalization',
		contextRuns: 'deny',
		description:
			'Adopt a sealed, noted package publish into durable artifact and serving finalization. Requires the exact published and prior serving commits. Defaults to dry run; repeat with the same inputs to read the tracked outcome.',
		keywords: ['admin', 'publish', 'finalize', 'adopt', 'package'],
		inputSchema: z.object({
			packageId: z.string().min(1),
			expectedSealedCommit: z.string().min(1),
			expectedPriorServingCommit: z.string().min(1),
			dryRun: z.boolean().optional(),
		}),
		outputSchema: z.discriminatedUnion('outcome', [
			z.object({ outcome: z.literal('would_schedule') }),
			z.object({ outcome: z.literal('scheduled') }),
			z.object({ outcome: z.literal('refused'), reason: z.string() }),
			z.object({
				outcome: z.literal('tracked'),
				status: z.object({
					state: z.string(),
					published_commit: z.string().nullable(),
					error_message: z.string().nullable(),
				}),
			}),
		]),
		async handler(args, ctx) {
			const dryRun = args.dryRun !== false
			return auditAdminCapabilityInvocation(
				ctx,
				'adminAdoptPackageFinalization',
				async () => {
					const pkg = await getSavedPackageByIdInAnyOrg(
						ctx.env.APP_DB,
						args.packageId,
					)
					if (!pkg)
						return {
							outcome: 'refused' as const,
							reason: 'Saved package not found.',
						}
					return await withDeadline(
						{
							label: 'repo_session.adopt_package_finalization',
							timeoutMs: outboundTimeoutMs.durableObjectLongWork,
						},
						() =>
							repoSessionRpc(
								ctx.env,
								`admin-adopt-publish-${pkg.sourceId}-${args.expectedSealedCommit}`,
							).adoptPackageFinalization({
								...args,
								dryRun,
								sourceId: pkg.sourceId,
								userId: pkg.userId,
							}),
					)
				},
				{
					successReason: (result) =>
						`dry_run=${dryRun};package=${args.packageId};outcome=${result.outcome}`,
					resultOf: (result) =>
						result.outcome === 'refused' ? 'failure' : 'success',
				},
			)
		},
	},
)
