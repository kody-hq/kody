import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	credentialNeedsBackfillMaxLimit,
	credentialNeedsBackfillMaxTargets,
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
			'Admin-only credential-needs backfill across retained package versions. Omit targets for all packages, or pass exact owner and package IDs. First run dryRun to completion and report aggregate counts. Apply fills missing closures from published source snapshots and refreshes D1 revisions from stored closures when the row is missing, incomplete, or from an older epoch. No snapshots or other package data are changed. Sum page counts until nextCursor is null. Start apply without a cursor and continue with apply cursors and the same targets.',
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
			targets: z
				.array(
					z.object({
						ownerId: z.string().min(1).max(256),
						packageId: z.string().min(1).max(256),
					}),
				)
				.min(1)
				.max(credentialNeedsBackfillMaxTargets)
				.optional()
				.describe(
					'Exact stable owner IDs and saved package IDs. Omit to scan all packages.',
				),
		}),
		outputSchema: z.object({
			totalScanned: countSchema,
			alreadyStored: countSchema,
			pendingRevision: countSchema,
			kvReconciled: countSchema,
			kvReconcileNeeded: countSchema,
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
						`mode=${mode};scanned=${result.totalScanned};pending_revision=${result.pendingRevision};legacy=${result.totalLegacy};backfillable=${result.backfillable};no_snapshot=${result.noSnapshot};written=${result.written};kv_reconciled=${result.kvReconciled};kv_reconcile_needed=${result.kvReconcileNeeded};failed=${result.failed}`,
				},
			)
		},
	},
)
