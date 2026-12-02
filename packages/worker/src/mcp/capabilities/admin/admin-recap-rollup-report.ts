import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { buildRecapRollupReport } from '#worker/usage/recap-report.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const outputSchema = z.object({
	rows: z.number().int(),
	users: z.number().int(),
	orgs: z.number().int(),
	months: z.number().int(),
	firstMonth: z.string().nullable(),
	lastMonth: z.string().nullable(),
	bySource: z.array(
		z.object({
			source: z.string(),
			rows: z.number().int(),
			users: z.number().int(),
			orgs: z.number().int(),
		}),
	),
	emptyFields: z.array(
		z.object({ field: z.string(), nullRows: z.number().int() }),
	),
})

export const adminRecapRollupReportCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminRecapRollupReport',
		contextRuns: 'deny',
		description:
			'Read aggregate recap rollup coverage (row, person, org, and month counts by source, plus NULL counts per field) to verify the recap backfill. Counts only, no ids or names. Read-only.',
		keywords: ['admin', 'recap', 'rollup', 'wrapped', 'backfill', 'report'],
		inputSchema: z.object({}),
		outputSchema,
		async handler(_args, ctx) {
			return auditAdminCapabilityInvocation(ctx, 'adminRecapRollupReport', () =>
				buildRecapRollupReport(ctx.env.APP_DB),
			)
		},
	},
)
