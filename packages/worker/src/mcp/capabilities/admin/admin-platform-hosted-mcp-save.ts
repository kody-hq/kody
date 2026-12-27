import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	hostedMcpEntrySchema,
	hostedMcpSaveSchema,
	saveHostedMcpEntry,
} from '#worker/integrations/hosted-mcp-catalog.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

export const adminPlatformHostedMcpSaveCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminPlatformHostedMcpSave',
		contextRuns: 'deny',
		description:
			'Save public setup instructions for a provider-hosted MCP server. Start with a draft. After checking login and permissions, publish that exact draft with expectedRevision. Saving a draft hides a listing without changing saved servers. Never include credentials or private links. Admin-only.',
		keywords: [
			'admin',
			'platform',
			'hosted',
			'mcp',
			'catalog',
			'integration',
			'publish',
			'draft',
		],
		inputSchema: hostedMcpSaveSchema,
		outputSchema: z.object({ entry: hostedMcpEntrySchema }),
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminPlatformHostedMcpSave',
				async () => ({ entry: await saveHostedMcpEntry(ctx.env.APP_DB, args) }),
				{
					successReason: ({ entry }) =>
						`hosted_mcp=${entry.name} ${entry.visibility} revision=${entry.revision}`,
				},
			)
		},
	},
)
