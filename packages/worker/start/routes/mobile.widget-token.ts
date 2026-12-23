import { createFileRoute } from '@tanstack/react-router'
import { mobileWidgetTokenHttp } from '#start/server/mobile-widget'
export const Route = createFileRoute('/mobile/widget-token')({
	staticData: { documentNavigation: true },
	server: { handlers: { POST: mobileWidgetTokenHttp } },
})
