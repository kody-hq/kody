import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { collectDrSealStatus } from '#worker/dr/d1-paced-status.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const countSchema = z.number().int().nonnegative()

const walkCursorSchema = z
	.object({
		startedAt: z.string(),
		completedTablesCount: countSchema,
		sealedTablesCount: countSchema,
		currentTable: z.string().nullable(),
		lastRowid: z.number().int().nullable(),
		partCount: countSchema,
		revision: countSchema,
		walkComplete: z.boolean(),
	})
	.nullable()

const sealCursorSchema = z
	.object({
		tableIndex: countSchema,
		phase: z.enum(['table', 'validate-index', 'copy-parts']),
		partIndex: countSchema,
	})
	.nullable()

const sourceStatusSchema = z.object({
	binding: z.string(),
	name: z.string(),
	id: z.string(),
	bound: z.boolean(),
	stagingPresent: z.boolean(),
	sealedPresent: z.boolean(),
	stagingKey: z.string(),
	sealedKey: z.string(),
	walkCursor: walkCursorSchema,
	sealCursor: sealCursorSchema,
})

const fullManifestSchema = z.object({
	key: z.string(),
	present: z.boolean(),
	valid: z.boolean(),
	sealedAt: z.string().nullable(),
	buildCommit: z.string().nullable(),
	d1PacedSourcesCount: countSchema.nullable(),
	error: z.string().nullable(),
})

const restoreDrillSummarySchema = z
	.object({
		day: z.string(),
		status: z.string(),
		sourcesTotal: countSchema,
		sourcesOk: countSchema,
		reportKey: z.string().nullable(),
		error: z.string().nullable(),
		startedAt: z.string(),
		updatedAt: z.string(),
		finishedAt: z.string().nullable(),
	})
	.nullable()

function isValidCalendarDay(value: string): boolean {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
	if (!match) return false
	const year = Number(match[1])
	const month = Number(match[2])
	const day = Number(match[3])
	const date = new Date(Date.UTC(year, month - 1, day))
	return (
		date.getUTCFullYear() === year &&
		date.getUTCMonth() === month - 1 &&
		date.getUTCDate() === day
	)
}

const inputSchema = z.object({
	day: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/, 'day must be YYYY-MM-DD')
		.refine(isValidCalendarDay, 'day must be a valid calendar date')
		.optional()
		.describe('UTC backup day (YYYY-MM-DD) to inspect. Defaults to today UTC.'),
})

const outputSchema = z.object({
	configured: z.boolean(),
	day: z.string(),
	tier: z.enum(['daily', 'weekly']),
	boundCount: countSchema,
	stagingPresentCount: countSchema,
	sealedPresentCount: countSchema,
	sources: z.array(sourceStatusSchema),
	fullManifest: fullManifestSchema,
	restoreDrill: restoreDrillSummarySchema,
})

export const adminDrSealStatusCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminDrSealStatus',
		contextRuns: 'deny',
		description:
			'Read-only site-admin DR seal status for one UTC backup day: per-source paced D1 staging/sealed manifest presence, walk and seal cursor frontiers, daily full backup manifest presence and sealedAt timestamp, and latest restore drill run summary. Requires no DR bucket listing or maintenance bearer secret. Writes nothing.',
		keywords: ['admin', 'dr', 'backup', 'seal', 'status', 'd1', 'paced'],
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminDrSealStatus',
				async () => {
					const status = await collectDrSealStatus({
						env: ctx.env,
						...(args.day ? { day: args.day } : {}),
					})
					return {
						configured: status.configured,
						day: status.day,
						tier: status.tier,
						boundCount: status.boundCount,
						stagingPresentCount: status.stagingPresentCount,
						sealedPresentCount: status.sealedPresentCount,
						sources: status.sources,
						fullManifest: status.fullManifest,
						restoreDrill: status.restoreDrill ? status.restoreDrill.run : null,
					}
				},
				{
					successReason: (result) =>
						`day=${result.day};sealed=${result.sealedPresentCount}/${result.sources.length};full=${result.fullManifest.present ? (result.fullManifest.valid ? 'valid' : 'invalid') : 'missing'}`,
				},
			)
		},
	},
)
