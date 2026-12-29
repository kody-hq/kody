import type { QueryClient } from '@tanstack/react-query'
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

export const inboxPollMs = 30_000

// The phone keeps this exact inbox mounted for unread badges. Rejoining that
// live query can render immediately. usePageQuery refreshes stale data on mount.
// Never revive an inactive private inbox, or trust invalidated or failed reads.
export function canResumeInbox(client: QueryClient, actor: string | null) {
	if (!actor) return false
	const { queryKey } = chatInboxQuery(actor, {})
	const state = client.getQueryState(queryKey)
	if (
		state?.status !== 'success' ||
		!state.data ||
		state.isInvalidated ||
		Date.now() - state.dataUpdatedAt >= inboxPollMs
	)
		return false
	// The public opt-in screen has no private rows and no badge subscription.
	return (
		!state.data.enabled ||
		client.getQueryCache().find({ queryKey, exact: true })?.isActive() === true
	)
}
