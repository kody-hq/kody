import { createFileRoute } from '@tanstack/react-router'
import { adminClientVersionsHttp } from '#start/server/admin-client-versions-http'

export const Route = createFileRoute('/admin_/insights_/client-versions.json')({
	staticData: { documentNavigation: true },
	server: { handlers: { GET: adminClientVersionsHttp } },
})
