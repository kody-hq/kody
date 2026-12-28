/** Where a remote MCP server posts events for one saved server. */
export function mcpEventWebhookPath(input: {
	ownerId: string
	serverId: string
}) {
	return `/webhooks/mcp-events/${encodeURIComponent(input.ownerId)}/${encodeURIComponent(input.serverId)}`
}

export const mcpEventWebhookPathPattern =
	/^\/webhooks\/mcp-events\/[^/]+\/[^/]+$/
