import { loadChatInboxPage } from '#start/server/chat-inbox'
import { inboxPreviewLimit } from '#universal/chat-order.ts'
import { preferredRoomIds } from './chat-order.ts'
import { createPageQuery } from './page-query.ts'

/** Shared by the inbox page and the phone app's unread badges. */
export const chatInboxQuery = createPageQuery(
	'loadChatInboxPage',
	({ signal }: { data: Record<string, never>; signal: AbortSignal }, cache) => {
		return loadChatInboxPage({
			signal,
			data: { order: preferredRoomIds(cache, inboxPreviewLimit) },
		})
	},
	{ staleTime: 5_000, freshAuthorization: true },
)
