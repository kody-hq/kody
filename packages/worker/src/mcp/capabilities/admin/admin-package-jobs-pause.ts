import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { resolvePackageForProvenance } from '#worker/admin/package-provenance.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	idleJobsAudit,
	idleJobsEnabled,
} from '#worker/jobs/idle-job-controls.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'

export const adminPackageJobsPauseCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		idempotent: true,
		name: 'adminPackageJobsPause',
		contextRuns: 'deny',
		description:
			'Silently pause scheduled jobs and triggers for one package in any workspace. Owners can resume from Jobs. Defaults to a dry run. Set apply to true to pause. The reason appears in the workspace audit log.',
		keywords: ['admin', 'idle jobs', 'pause schedules', 'pause triggers'],
		inputSchema: z
			.object({
				packageId: z.string().trim().min(1).optional(),
				packageName: z
					.string()
					.trim()
					.regex(/^@[^/\s]+\/[^/\s]+$/, 'Expected @owner/name.')
					.optional(),
				reason: z.string().trim().min(1).max(500),
				apply: z.boolean().optional(),
			})
			.strict()
			.refine(
				(value) => Boolean(value.packageId) !== Boolean(value.packageName),
				{ message: 'Provide exactly one of packageId or packageName.' },
			),
		outputSchema: z.object({
			packageId: z.string(),
			ownerId: z.string(),
			enabledTriggers: z.number(),
			outcome: z.enum(['would_pause', 'paused', 'already_paused']),
		}),
		async handler(args, ctx) {
			if (!idleJobsEnabled(ctx.env))
				throw new McpCallerError('Package job pauses require production.')
			const db = ctx.env.APP_DB
			const pkg = await resolvePackageForProvenance(
				db,
				args.packageId
					? { packageId: args.packageId }
					: { packageName: args.packageName! },
			)
			if (!pkg) throw new McpCallerError('Package not found.')
			const readState = () =>
				db
					.prepare(`SELECT jobs_paused_at,
    (SELECT count(*) FROM enablements WHERE package_id=p.id AND org_id=p.user_id AND state='on') AS enabledTriggers
    FROM saved_packages p WHERE id=? AND user_id=? AND deleted_at IS NULL AND deleting_at IS NULL`)
					.bind(pkg.id, pkg.userId)
					.first<{ jobs_paused_at: string | null; enabledTriggers: number }>()
			const state = await readState()
			if (!state) throw new McpCallerError('Package unavailable.')
			const target = {
				packageId: pkg.id,
				ownerId: pkg.userId,
				enabledTriggers: state.enabledTriggers,
			}
			if (!args.apply)
				return {
					...target,
					outcome: state.jobs_paused_at
						? ('already_paused' as const)
						: ('would_pause' as const),
				}
			const actor = await resolveActingAdminPerson(ctx)
			return auditAdminCapabilityInvocation(
				ctx,
				'adminPackageJobsPause',
				async () => {
					if (state.jobs_paused_at)
						return { ...target, outcome: 'already_paused' as const }
					const now = new Date().toISOString()
					const update = db
						.prepare(`UPDATE saved_packages SET jobs_paused_at=?, jobs_warned_at=coalesce(jobs_warned_at,?), idle_job_count=?
    WHERE id=? AND user_id=? AND deleted_at IS NULL AND deleting_at IS NULL AND jobs_paused_at IS NULL`)
						.bind(now, now, state.enabledTriggers, pkg.id, pkg.userId)
					const [result] = await db.batch([
						update,
						idleJobsAudit(
							db,
							pkg.userId,
							pkg.id,
							'paused',
							state.enabledTriggers,
							ctx.callerContext.request ?? undefined,
							{ userId: actor.stableUserId, reason: args.reason },
						),
					])
					if (!result?.meta.changes) {
						if ((await readState())?.jobs_paused_at)
							return { ...target, outcome: 'already_paused' as const }
						throw new McpCallerError('Package state changed. Retry the pause.')
					}
					return { ...target, outcome: 'paused' as const }
				},
				{
					successReason: (result) =>
						`actor=${actor.stableUserId} package_id=${pkg.id} owner_id=${pkg.userId} outcome=${result.outcome} reason=${args.reason}`,
				},
			)
		},
	},
)
