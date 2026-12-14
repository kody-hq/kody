import { z } from 'zod'
import { mintStatusPushProof } from '@kody-internal/shared/status-push-proof.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

export const adminStatusPushEnrollmentCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminStatusPushEnrollment',
		contextRuns: 'deny',
		description:
			'Mint a single-use, five-minute code to enable or disable ops Web Push on the status page. Enter the code in the browser you want to update. Admin-only; do not log or share the code.',
		keywords: ['admin', 'status', 'ops', 'paging', 'push'],
		inputSchema: z.object({}),
		outputSchema: z.object({ proof: z.string(), expiresAt: z.string() }),
		async handler(_args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminStatusPushEnrollment',
				async () => {
					const secret = ctx.env.STATUS_INCIDENT_EVENT_SECRET?.trim()
					if (!secret)
						throw new McpCallerError(
							'Status push enrollment is not configured.',
						)
					const result = await mintStatusPushProof(secret)
					return {
						proof: result.proof,
						expiresAt: new Date(result.expiresAt).toISOString(),
					}
				},
			)
		},
	},
)
