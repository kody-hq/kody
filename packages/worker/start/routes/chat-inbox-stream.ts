import { createFileRoute } from '@tanstack/react-router'
import { inboxSocket } from '#start/server/chat-inbox-stream'

export const Route = createFileRoute('/chat-inbox-stream')({
	staticData: { documentNavigation: true },
	server: { handlers: { GET: inboxSocket } },
})
