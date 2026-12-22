import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	backfillCredentialMappingHistory,
	maxCredentialHistoryPageSize,
} from '#worker/credentials/credential-mapping-history-backfill.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

export const adminCredentialMappingHistoryBackfillCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminMutationCapabilityAccess,
		name: 'adminCredentialMappingHistoryBackfill',
		contextRuns: 'deny',
		description:
			'Backfill one bounded page of credential mapping decisions and policy history for one org. The server persists the cursor and enforces a pause between batches. Repeat after retryAt until complete. Does not change package mappings or approvals.',
		inputSchema: z.object({
			orgId: z.string().min(1),
			pageSize: z
				.number()
				.int()
				.min(1)
				.max(maxCredentialHistoryPageSize)
				.optional(),
		}),
		outputSchema: z.object({
			complete: z.boolean(),
			cursor: z.string(),
			retryAt: z.string().nullable(),
			scanned: z.number().int().nonnegative(),
			serverMs: z.number().nonnegative(),
		}),
		async handler({ orgId, pageSize }, ctx) {
			const started = performance.now()
			const result = await auditAdminCapabilityInvocation(
				ctx,
				'adminCredentialMappingHistoryBackfill',
				() => backfillCredentialMappingHistory(ctx.env, orgId, pageSize),
			)
			return { ...result, serverMs: performance.now() - started }
		},
	})
