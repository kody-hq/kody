import { createFileRoute } from '@tanstack/react-router'
import { chatSocketHttp } from '#start/server/chat-http'

export const Route = createFileRoute('/chat-session_/$orgSlug/$roomId')({
	staticData: { documentNavigation: true },
	server: { handlers: { GET: chatSocketHttp } },
})
