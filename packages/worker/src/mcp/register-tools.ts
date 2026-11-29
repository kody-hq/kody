import * as Effect from 'effect/Effect'
import type { McpRegistrationAgent } from './mcp-registration-agent.ts'
import { registerPrompts } from './register-prompts.ts'
import { registerApiTool } from './tools/api.ts'
import { registerExecuteTool } from './tools/execute.ts'
import { registerSearchTool } from './tools/search.ts'

export const registerTools = Effect.fn('mcp.registerTools')(function* (
	agent: McpRegistrationAgent,
) {
	yield* registerSearchTool(agent)
	yield* registerExecuteTool(agent)
	yield* registerApiTool(agent)
	yield* registerPrompts(agent)
})
