import { createFileRoute } from '@tanstack/react-router'
import { mcpAppClientModuleHttp } from '#start/server/protocol-handlers'
export const Route = createFileRoute('/mcp-app-client/$')({
	staticData: { documentNavigation: true },
	server: {
		handlers: {
			GET: mcpAppClientModuleHttp,
			HEAD: mcpAppClientModuleHttp,
			OPTIONS: mcpAppClientModuleHttp,
		},
	},
})
