import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	backfillWebhookSecretNeeds,
	webhookSecretBackfillStatuses,
} from '#worker/webhooks/secret-need-backfill.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const endpointSchema = z.object({
	ownerId: z.string(),
	ownerSlug: z.string().nullable(),
	endpointId: z.string(),
	packageId: z.string(),
	webhookName: z.string(),
})

export const adminWebhookSecretNeedBackfillCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		idempotent: true,
		name: 'adminWebhookSecretNeedBackfill',
		contextRuns: 'deny',
		description:
			'Dry-run or apply the migration from legacy webhook signing and challenge Key names to credential need mappings. Applies only to live endpoints, never overwrites a mapping (including none), and reports parity, conflicts, unreadable manifests and unresolved names. No credential values are read or returned. Admin-only.',
		inputSchema: z.object({ dryRun: z.boolean().default(true) }),
		outputSchema: z.object({
			dryRun: z.boolean(),
			endpointsScanned: z.number().int().nonnegative(),
			ownersWithNeeds: z.number().int().nonnegative(),
			mappingsWritten: z.number().int().nonnegative(),
			needs: z.array(
				endpointSchema.extend({
					source: z.enum(['verification', 'prove']),
					key: z.string(),
					layer: z.enum(['enablement', 'org']),
					legacyCredentialId: z.string().nullable(),
					mappedCredentialIds: z.array(z.string()).nullable(),
					status: z.enum(webhookSecretBackfillStatuses),
				}),
			),
			unreadableManifests: z.array(endpointSchema),
			undeclaredEndpoints: z.array(endpointSchema),
		}),
		async handler({ dryRun }, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminWebhookSecretNeedBackfill',
				() =>
					backfillWebhookSecretNeeds({
						env: ctx.env,
						dryRun,
						adminUserId: ctx.callerContext.request?.actor?.userId ?? null,
					}),
				{
					successReason: (result) =>
						`dry_run=${result.dryRun};endpoints=${result.endpointsScanned};owners=${result.ownersWithNeeds};written=${result.mappingsWritten}`,
				},
			)
		},
	},
)
