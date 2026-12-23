import { createFileRoute } from '@tanstack/react-router'
import { mobileWidgetHttp } from '#start/server/mobile-widget'
export const Route = createFileRoute('/mobile/widget')({
	staticData: { documentNavigation: true },
	server: { handlers: { GET: mobileWidgetHttp } },
})
