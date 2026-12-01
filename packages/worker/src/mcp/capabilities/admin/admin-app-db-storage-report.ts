import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	appDbStorageTopTablesDefault,
	appDbStorageTopTablesMax,
	readAppDbStorageReport,
} from '#worker/app-db-storage.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const bytes = z.number().nonnegative()
const share = z.number().nonnegative().nullable()

const inputSchema = z.object({
	limit: z
		.number()
		.int()
		.min(1)
		.max(appDbStorageTopTablesMax)
		.optional()
		.describe(
			`Largest tables to return (default ${appDbStorageTopTablesDefault}, max ${appDbStorageTopTablesMax}).`,
		),
})

const outputSchema = z.object({
	measuredAt: z.string(),
	totalBytes: bytes.nullable().describe('D1 database file size in bytes.'),
	totalSource: z.enum(['d1_meta_size_after', 'unavailable']),
	tableSizeSource: z
		.enum(['dbstat', 'estimated'])
		.describe(
			'dbstat: page bytes per table including indexes. estimated: row count times average sampled row length, without indexes (D1 refused dbstat).',
		),
	dbstatError: z.string().nullable(),
	tableCount: z.number().int().nonnegative(),
	tables: z
		.array(
			z.object({
				name: z.string(),
				bytes,
				rows: z.number().int().nonnegative().nullable(),
			}),
		)
		.describe('Largest tables first.'),
	thresholds: z.object({
		warnBytes: bytes,
		actBytes: bytes,
		drRefusalBytes: bytes,
	}),
	percentOf: z.object({ warn: share, act: share, drRefusal: share }),
})

export const adminAppDbStorageReportCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminAppDbStorageReport',
		contextRuns: 'deny',
		description:
			'Read-only APP_DB storage report: total D1 file size, the largest tables by bytes, and how close the database is to the 2 GB and 4 GB storage alerts and the 4.5 GB disaster recovery refusal. Uses dbstat when D1 allows it, otherwise estimates table bytes from row counts and sampled row lengths and says so. Table names and sizes only. Writes nothing.',
		keywords: ['admin', 'd1', 'app_db', 'storage', 'size', 'tables'],
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminAppDbStorageReport',
				async () =>
					await readAppDbStorageReport({
						db: ctx.env.APP_DB,
						limit: args.limit,
					}),
				{
					successReason: (result) =>
						`bytes=${result.totalBytes ?? 'unknown'};source=${result.tableSizeSource}`,
				},
			)
		},
	},
)
