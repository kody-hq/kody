import { orgAuditWriterFromCaller } from '#worker/orgs/org-audit.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpUser,
	requireMcpRequest,
} from '#mcp/capabilities/meta/require-user.ts'
import { authorizeMcpServer } from '#mcp/capabilities/integrations/authorize-integration.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { mcpServerExposureSchema } from '#worker/mcp-client/exposure.ts'
import { setMcpServerExposure } from '#worker/mcp-client/settings-service.ts'
import { resolveMcpServerSetting } from './shared.ts'

const outputSchema = z.object({
	id: z.string(),
	name: z.string(),
	exposure: mcpServerExposureSchema.nullable(),
})

export const mcpServerSetExposureCapability = defineDomainCapability(
	capabilityDomainNames.mcpServers,
	{
		name: 'mcpServerSetExposure',
		contextRuns: 'deny',
		orgPermission: 'integration:write',
		description:
			'Choose which prompts, resources and resource templates of a saved MCP server Kody publishes on its own /mcp endpoint. Each kind is "all" or a list of exact prompt names, resource URIs or URI templates; an empty object publishes nothing, which is the default. Published prompts are named server/prompt and resource URIs become kody+server+original-uri. Remote tools are never published.',
		keywords: ['mcp', 'server', 'expose', 'publish', 'prompts', 'resources'],
		readOnly: false,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			server: z.string().min(1).describe('The saved MCP server id or name.'),
			exposure: mcpServerExposureSchema.describe(
				'What to publish. Omit a kind to publish none of it.',
			),
		}),
		outputSchema,
		async handler(args, ctx: CapabilityContext) {
			requireMcpUser(ctx.callerContext)
			const userId = requireMcpRequest(ctx.callerContext).org.id
			const setting = await resolveMcpServerSetting({
				env: ctx.env,
				userId,
				server: args.server,
			})
			await authorizeMcpServer(ctx, 'integration:write', setting)
			const updated = await setMcpServerExposure({
				env: ctx.env,
				userId,
				id: setting.id,
				exposure: args.exposure,
				audit: orgAuditWriterFromCaller(ctx.env, ctx.callerContext),
			})
			return {
				id: updated.id,
				name: updated.name,
				exposure: updated.exposure ?? null,
			}
		},
	},
)
