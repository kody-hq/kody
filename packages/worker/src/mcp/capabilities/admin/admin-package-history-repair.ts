import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpUser } from '#mcp/capabilities/meta/require-user.ts'
import { runPackageHistoryRepairStep } from '#worker/package-codemods/history-repair.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const outputSchema = z.object({
	runId: z
		.string()
		.nullable()
		.describe('Ledger run for this page when applying; null on a dry run.'),
	items: z.array(
		z.object({
			packageId: z.string(),
			kodyId: z.string(),
			status: z
				.enum([
					'repaired',
					'would_repair',
					'proposed',
					'clean',
					'skipped',
					'failed',
				])
				.describe(
					'repaired: repair merge published. proposed: locked package, a merge request holds it for owner approval. clean: nothing cut off is missing.',
				),
			grafts: z
				.array(z.string())
				.describe(
					'Previously served commits the repair merge adds as parents.',
				),
			beforeCommit: z.string().nullable(),
			commit: z.string().nullable(),
			detail: z.string().nullable(),
		}),
	),
	nextCursor: z
		.string()
		.nullable()
		.describe('Pass as cursor for the next page; null when done.'),
})

export const adminPackageHistoryRepairCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminPackageHistoryRepair',
		contextRuns: 'deny',
		description:
			'Reconnect public package history that a pre-fix codemod cut with a parentless commit, so fork owners can plain-git diff their origin_commit against the listing pin. Adds one merge commit per package (files unchanged, no history rewritten) through the normal publish path; only publicly listed packages whose listing predates the codemod, never history an owner replaced with a confirmed destructive overwrite, skips packages opted out of Kody migrations or whose owner rejected a repair, and locked packages get a merge request instead. Dry run by default; page with cursor, which keeps the packageIds filter.',
		keywords: [
			'admin',
			'codemod',
			'parentless',
			'history',
			'repair',
			'origin_commit',
			'fork',
			'graft',
		],
		tags: ['codemod'],
		inputSchema: z.object({
			apply: z
				.boolean()
				.optional()
				.describe('Publish repairs. Omit or false for a dry run.'),
			packageIds: z
				.array(z.string().min(1))
				.max(50)
				.optional()
				.describe('Limit to these packages, for a canary.'),
			cursor: z.string().min(1).optional(),
			limit: z.number().int().min(1).max(10).optional(),
		}),
		outputSchema,
		async handler(args, ctx) {
			const user = requireMcpUser(ctx.callerContext)
			return await auditAdminCapabilityInvocation(
				ctx,
				'adminPackageHistoryRepair',
				async () =>
					await runPackageHistoryRepairStep({
						env: ctx.env,
						baseUrl: ctx.callerContext.baseUrl,
						initiatedByUserId: user.userId,
						apply: args.apply === true,
						cursor: args.cursor ?? null,
						limit: args.limit ?? 3,
						packageIds: args.packageIds ?? null,
					}),
				{
					successReason: (result) =>
						`run=${result.runId ?? 'dry-run'};items=${String(result.items.length)}`,
				},
			)
		},
	},
)
