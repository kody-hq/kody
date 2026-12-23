import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { adminMutationCapabilityAccess } from './admin-shared.ts'

export const adminCredentialMappingHistoryRepairCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminMutationCapabilityAccess,
		name: 'adminCredentialMappingHistoryRepair',
		contextRuns: 'deny',
		destructive: true,
		description:
			'Preview repair of one credential need’s changed decision when its exact audit source proves it came from a system auto-bind. Pass dryRun: false to restore the latest genuine change or remove the system-only summary. Requires complete bounded audit history; leaves mappings, removals, and denials untouched.',
		inputSchema: z.object({
			orgId: z.string().trim().min(1),
			packageId: z.string().trim().min(1),
			needKey: z.string().trim().min(1),
			dryRun: z.boolean().default(true),
		}),
		outputSchema: z.object({
			dryRun: z.boolean(),
			repair: z.enum(['none', 'delete', 'restore']),
			applied: z.boolean(),
			systemEventId: z.string().nullable(),
			restoredDecisionAt: z.string().nullable(),
		}),
		async handler(input, ctx) {
			const actor = ctx.callerContext.user
			if (!actor) throw new McpCallerError('Repair requires a signed-in admin.')
			const { repairCredentialMappingHistory } =
				await import('#worker/credentials/credential-mapping-history-repair.ts')
			return repairCredentialMappingHistory({
				...input,
				env: ctx.env,
				actor: {
					actorUserId: actor.userId,
					actorUsername: actor.username ?? null,
					credentialId: ctx.callerContext.request?.credential.id ?? null,
					credentialKind: ctx.callerContext.request?.credential.kind ?? null,
				},
			})
		},
	})
