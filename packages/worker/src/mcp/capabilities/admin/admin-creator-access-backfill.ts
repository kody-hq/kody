import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	creatorAccessBackfillLimitDefault,
	creatorAccessBackfillLimitMax,
	creatorAccessBackfillOutcomes,
	runCreatorAccessBackfill,
} from '#worker/orgs/creator-access-backfill.ts'
import { orgAuditWriterFromCaller } from '#worker/orgs/org-audit.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const inputSchema = z.object({
	dryRun: z
		.boolean()
		.optional()
		.describe(
			'When true (default), report what would be granted without writing. Set false to write the creator grants.',
		),
	cursor: z
		.string()
		.min(1)
		.optional()
		.describe('Resume after this org id from a prior nextCursor.'),
	limit: z
		.number()
		.int()
		.min(1)
		.max(creatorAccessBackfillLimitMax)
		.optional()
		.describe(
			`Orgs to scan this step (default ${creatorAccessBackfillLimitDefault}, max ${creatorAccessBackfillLimitMax}).`,
		),
	orgIds: z.array(z.string().min(1)).min(1).max(100).optional(),
})

const count = z.number().int().nonnegative()

const outputSchema = z.object({
	dryRun: z.boolean(),
	orgsScanned: count,
	...(Object.fromEntries(
		creatorAccessBackfillOutcomes.map((outcome) => [outcome, count]),
	) as Record<(typeof creatorAccessBackfillOutcomes)[number], typeof count>),
	nextCursor: z.string().nullable(),
	details: z.array(
		z.object({
			orgId: z.string(),
			resourceType: z.enum(['package', 'app', 'credential']),
			resourceId: z.string(),
			creatorUserId: z.string(),
			outcome: z.enum(creatorAccessBackfillOutcomes),
		}),
	),
})

export const adminCreatorAccessBackfillCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		destructive: false,
		idempotent: true,
		name: 'adminCreatorAccessBackfill',
		contextRuns: 'deny',
		description:
			"Grant manage (origin 'created') on legacy packages, apps and team credentials to current non-owner creators from first-publish/credential.created audit rows. Skip deleted resources and existing or revoked grants. dryRun defaults true; reports only. Idempotent. Share counts, not org/resource/creator IDs. Page one call at a time until nextCursor is null.",
		keywords: [
			'admin',
			'creator',
			'grant',
			'backfill',
			'package',
			'credential',
		],
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			const dryRun = args.dryRun !== false
			return auditAdminCapabilityInvocation(
				ctx,
				'adminCreatorAccessBackfill',
				async () =>
					await runCreatorAccessBackfill({
						env: ctx.env,
						audit: dryRun
							? null
							: orgAuditWriterFromCaller(ctx.env, ctx.callerContext),
						dryRun,
						afterOrgId: args.cursor ?? null,
						limit: args.limit,
						orgIds: args.orgIds,
					}),
				{
					successReason: (result) =>
						`dry_run=${result.dryRun};orgs=${result.orgsScanned};would_grant=${result.would_grant};granted=${result.granted};already=${result.already_granted};revoked=${result.previously_revoked}`,
				},
			)
		},
	},
)
