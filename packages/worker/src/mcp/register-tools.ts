import { resolveCallerFeatureFlags } from '#mcp/capabilities/access-control.ts'
import { callerOrgSessionAnalyticsEnabled } from '#worker/session-analytics/consent.ts'
import type { McpRegistrationAgent } from './mcp-registration-agent.ts'
import { registerPrompts } from './register-prompts.ts'
import { registerApiTool } from './tools/api.ts'
import { registerExecuteTool } from './tools/execute.ts'
import { registerSearchTool } from './tools/search.ts'

export async function registerTools(agent: McpRegistrationAgent) {
	// Both reads are cached on the caller context. Outside an HTTP request, as
	// when a session starts, every `getCallerContext()` is a new object, so the
	// tools must register with the context that was read here.
	const callerContext = agent.getCallerContext()
	const env = agent.getEnv()
	await Promise.all([
		callerOrgSessionAnalyticsEnabled(env, callerContext),
		resolveCallerFeatureFlags(env, callerContext),
	])
	await registerSearchTool(agent, callerContext)
	await registerExecuteTool(agent, callerContext)
	await registerApiTool(agent)
	await registerPrompts(agent)
}
