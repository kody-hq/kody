import { createFileRoute } from '@tanstack/react-router'
import { chatAssetHttp } from '#start/server/chat-http'

export const Route = createFileRoute(
	'/chat-assets_/$orgSlug/$roomId/$attachmentId',
)({
	staticData: { documentNavigation: true },
	server: { handlers: { GET: chatAssetHttp, HEAD: chatAssetHttp } },
})
