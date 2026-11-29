import { createFileRoute } from '@tanstack/react-router'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { healthHttp } from '#start/server/protocol-handlers'
export const Route = createFileRoute('/health')({
	staticData: { documentNavigation: true },
	server: { handlers: { GET: (input) => runEdge(healthHttp(input)) } },
})
