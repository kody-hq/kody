import { loadChatInboxPage } from '#start/server/chat-inbox'
import { createPageQuery } from './page-query.ts'

/** Shared by the inbox page and the phone app's unread badges. */
export const chatInboxQuery = createPageQuery(
	'loadChatInboxPage',
	loadChatInboxPage,
	{ staleTime: 5_000, freshAuthorization: true },
)
