import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	hostedMcpEntrySchema,
	listHostedMcpEntries,
} from '#worker/integrations/hosted-mcp-catalog.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

export const adminPlatformHostedMcpListCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminPlatformHostedMcpList',
		contextRuns: 'deny',
		description:
			'List draft and published listings for provider-hosted tools in Integrations, including the revision needed to edit or publish a listing. Invalid listings return only their valid name and revision for repair, with null for an invalid field. Admin-only.',
		keywords: [
			'admin',
			'platform',
			'hosted',
			'mcp',
			'catalog',
			'integration',
			'list',
		],
		inputSchema: z.object({}).strict(),
		outputSchema: z.object({
			entries: z.array(hostedMcpEntrySchema),
			invalidEntries: z.array(
				z.object({
					name: hostedMcpEntrySchema.shape.name.nullable(),
					revision: hostedMcpEntrySchema.shape.revision.nullable(),
				}),
			),
		}),
		async handler(_args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminPlatformHostedMcpList',
				() => listHostedMcpEntries(ctx.env.APP_DB),
			)
		},
	},
)
