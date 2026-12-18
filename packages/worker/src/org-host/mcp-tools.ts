import {
	mcpServerDomainId,
	mcpServerKodyName,
	mcpServerToolName,
} from '../mcp-client/mcp-domain-id.ts'

// Names only. The snapshot, schemas, credentials and the callable stay on origin.
// Return offsets into this request's snapshot, never a replacement tool or args.
export type McpToolNames = { name: string; tools: Array<string> }
export function selectMcpTool(
	servers: Array<McpToolNames>,
	serverName: string,
	toolName: string,
) {
	const domains = new Set<string>()
	let selected: {
		serverIndex: number
		toolIndex: number
		available: Array<string>
	} | null = null
	for (const [serverIndex, server] of servers.entries()) {
		if (!server.tools.length) continue
		const domain = mcpServerDomainId(server)
		const name = mcpServerKodyName(server)
		const tools = new Map<string, number>()
		for (const [index, raw] of server.tools.entries()) {
			const tool = mcpServerToolName(raw)
			if (tools.has(tool))
				throw new Error(
					`Duplicate capability "mcp:${name}:${tool}" in domain "${domain}"`,
				)
			tools.set(tool, index)
		}
		if (domains.has(domain))
			throw new Error(`Duplicate domain registration: ${domain}`)
		domains.add(domain)
		if (name !== serverName) continue
		const toolIndex = tools.get(toolName) ?? -1
		selected = {
			serverIndex,
			toolIndex,
			available:
				toolIndex < 0
					? [...tools.keys()].sort((a, b) => a.localeCompare(b, 'en'))
					: [],
		}
	}
	return selected
}
