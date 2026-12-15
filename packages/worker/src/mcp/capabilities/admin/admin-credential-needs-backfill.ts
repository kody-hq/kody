import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	credentialNeedsBackfillMaxLimit,
	runCredentialNeedsBackfill,
} from '#worker/credentials/credential-needs-backfill.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const countSchema = z.number().int().nonnegative()

export const adminCredentialNeedsBackfillCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		idempotent: true,
		contextRuns: 'deny',
		name: 'adminCredentialNeedsBackfill',
		description:
			'Admin-only credential-needs backfill across retained package versions. First run dryRun to completion and report the aggregate counts. Apply fills missing closures from published source snapshots and refreshes D1 revisions for stored closures without a complete row. No snapshots or other package data are changed. Sum page counts until nextCursor is null. Start apply without a cursor, then use only apply cursors to continue. Verify with a new dry-run.',
		keywords: ['admin', 'credential needs', 'closure', 'backfill', 'packages'],
		inputSchema: z.object({
			mode: z
				.enum(['dryRun', 'apply'])
				.optional()
				.describe('Defaults to dryRun.'),
			cursor: z
				.string()
				.min(1)
				.max(1024)
				.optional()
				.describe('Opaque nextCursor returned by this mode.'),
			limit: z
				.number()
				.int()
				.min(1)
				.max(credentialNeedsBackfillMaxLimit)
				.optional()
				.describe(
					'Maximum versions per page. Dry-run defaults to 50. Apply defaults to 5 and caps at 10.',
				),
		}),
		outputSchema: z.object({
			totalScanned: countSchema,
			alreadyStored: countSchema,
			totalLegacy: countSchema,
			backfillable: countSchema,
			noSnapshot: countSchema,
			written: countSchema,
			failed: countSchema,
			nextCursor: z.string().nullable(),
		}),
		async handler(args, ctx) {
			const mode = args.mode ?? 'dryRun'
			return auditAdminCapabilityInvocation(
				ctx,
				'adminCredentialNeedsBackfill',
				() => runCredentialNeedsBackfill({ env: ctx.env, ...args, mode }),
				{
					resultOf: (result) => (result.failed ? 'failure' : 'success'),
					successReason: (result) =>
						`mode=${mode};scanned=${result.totalScanned};legacy=${result.totalLegacy};backfillable=${result.backfillable};no_snapshot=${result.noSnapshot};written=${result.written};failed=${result.failed}`,
				},
			)
		},
	},
)
