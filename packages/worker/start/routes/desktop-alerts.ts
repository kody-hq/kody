import { createFileRoute } from '@tanstack/react-router'
import { desktopAlertSocket } from '#start/server/desktop-alerts'

export const Route = createFileRoute('/desktop-alerts')({
	staticData: { documentNavigation: true },
	server: { handlers: { GET: desktopAlertSocket } },
})
