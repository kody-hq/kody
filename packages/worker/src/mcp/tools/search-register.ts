// effect-edge: MCP SDK search tool callback
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { McpRegistrationAgent } from '#mcp/mcp-registration-agent.ts'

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

export const registerSearchTool = Effect.fn('mcp.registerSearchTool')(
	function* (agent: McpRegistrationAgent) {
		const icons = buildKodyToolIcons(agent.getCallerContext().baseUrl)
		const sessionAnalyticsEnabled = yield* legacy(
			'callerOrgSessionAnalyticsEnabled',
			() =>
				callerOrgSessionAnalyticsEnabled(
					agent.getEnv(),
					agent.getCallerContext(),
				),
		)
		agent.server.registerTool(
			searchTool.name,
			{
				title: searchTool.title,
				description: searchTool.description,
				inputSchema: {
					...searchToolInputSchema,
					memoryContext: memoryContextInputFieldFor(sessionAnalyticsEnabled),
				},
				outputSchema: searchToolOutputSchema,
				annotations: searchTool.annotations,
				...(icons ? { icons } : {}),
			},
			(args: SearchToolArgs) =>
				runEdge(
					runSearchTool({
						env: agent.getEnv(),
						callerContext: agent.getCallerContext(),
						args,
						mcpAgent: agent,
						waitUntil: agent.waitUntil?.bind(agent),
					}),
				),
		)
	},
)
