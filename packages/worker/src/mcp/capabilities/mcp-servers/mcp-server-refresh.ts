import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpUser,
	requireMcpRequest,
} from '#mcp/capabilities/meta/require-user.ts'
import { authorizeMcpServer } from '#mcp/capabilities/integrations/authorize-integration.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { createMcpClientHubClient } from '#worker/mcp-client/hub-client.ts'
import { mcpServerDisplayState } from '#worker/mcp-client/oauth-token-recovery.ts'
import { persistMcpServerLastErrorIfChanged } from '#worker/mcp-client/settings-service.ts'
import { resolveMcpServerSetting } from './shared.ts'

const outputSchema = z.object({
	id: z.string(),
	name: z.string(),
	state: z.string(),
	toolCount: z.number().int().nonnegative(),
	error: z.string().nullable(),
})

export const mcpServerRefreshCapability = defineDomainCapability(
	capabilityDomainNames.mcpServers,
	{
		name: 'mcpServerRefresh',
		contextRuns: 'allow',
		orgPermission: 'integration:write',
		description:
			'Re-discover the tools exposed by a connected MCP server (for example after the server ships new tools).',
		keywords: ['mcp', 'server', 'refresh', 'tools', 'discover', 'client'],
		readOnly: false,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			server: z.string().min(1).describe('The saved MCP server id or name.'),
		}),
		outputSchema,
		async handler(args: { server: string }, ctx: CapabilityContext) {
			requireMcpUser(ctx.callerContext)
			const setting = await resolveMcpServerSetting({
				env: ctx.env,
				userId: requireMcpRequest(ctx.callerContext).org.id,
				server: args.server,
			})
			await authorizeMcpServer(ctx, 'integration:write', setting)
			const hub = createMcpClientHubClient({
				env: ctx.env,
				userId: requireMcpRequest(ctx.callerContext).org.id,
				waitUntil: ctx.waitUntil,
			})
			const result = await hub.refreshServer({ serverId: setting.id })
			await persistMcpServerLastErrorIfChanged({
				env: ctx.env,
				userId: requireMcpRequest(ctx.callerContext).org.id,
				id: setting.id,
				state: result.state,
				lastError: result.lastError ?? null,
			})
			return {
				id: setting.id,
				name: setting.name,
				state: mcpServerDisplayState(result),
				toolCount: result.toolCount,
				error: result.error,
			}
		},
	},
)
