import { createFileRoute } from '@tanstack/react-router'
import { mcpEventWebhookHttp } from '#start/server/protocol-handlers'
export const Route = createFileRoute(
	'/webhooks_/mcp-events_/$ownerId_/$serverId',
)({
	staticData: { documentNavigation: true },
	server: { handlers: { POST: mcpEventWebhookHttp } },
})
