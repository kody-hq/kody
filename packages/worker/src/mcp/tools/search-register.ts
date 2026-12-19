import type { McpRegistrationAgent } from '#mcp/mcp-registration-agent.ts'
import { z } from 'zod'

import {
	searchTool,
	searchToolInputSchema,
	searchToolOutputSchema,
	type SearchToolArgs,
} from './search-tool-definition.ts'
import { runSearchTool } from './search-tool-runner.ts'
import { callerOrgSessionAnalyticsEnabled } from '#worker/session-analytics/consent.ts'
import { memoryContextInputFieldFor } from './tool-call-context.ts'
import { buildKodyToolIcons } from './tool-icons.ts'
import {
	mcpCallWorkspaceOutput,
	mcpWorkspaceField,
	resolveMcpCallWorkspace,
} from '#mcp/call-workspace.ts'
import { ApiError } from '#worker/open-api/errors.ts'

export async function registerSearchTool(agent: McpRegistrationAgent) {
	const icons = buildKodyToolIcons(agent.getCallerContext().baseUrl)
	const sessionAnalyticsEnabled = await callerOrgSessionAnalyticsEnabled(
		agent.getEnv(),
		agent.getCallerContext(),
	)
	agent.server.registerTool(
		searchTool.name,
		{
			title: searchTool.title,
			description: searchTool.description,
			inputSchema: {
				...searchToolInputSchema,
				org: mcpWorkspaceField,
				memoryContext: memoryContextInputFieldFor(sessionAnalyticsEnabled),
			},
			outputSchema: {
				...searchToolOutputSchema,
				org: mcpWorkspaceField,
				error: z.unknown().optional(),
			},
			annotations: searchTool.annotations,
			...(icons ? { icons } : {}),
		},
		async (args: SearchToolArgs & { org?: string }) => {
			let callerContext
			try {
				callerContext = await resolveMcpCallWorkspace(
					agent.getEnv(),
					agent.getCallerContext(),
					args.org,
				)
			} catch (error) {
				if (!(error instanceof ApiError)) throw error
				return {
					isError: true,
					content: [{ type: 'text' as const, text: error.message }],
					structuredContent: error.toBody(),
				}
			}
			const result = await runSearchTool({
				env: agent.getEnv(),
				callerContext,
				args,
				mcpAgent: agent,
				waitUntil: agent.waitUntil?.bind(agent),
			})
			return {
				...result,
				structuredContent: {
					...result.structuredContent,
					...mcpCallWorkspaceOutput(callerContext),
				},
			}
		},
	)
}
