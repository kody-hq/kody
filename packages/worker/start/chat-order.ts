import { orderedRooms } from '#universal/chat-order.ts'
import type { ChatLayout } from '#universal/chat-sections.ts'
import type { ChatRoomSummary } from '#universal/kody-chat.ts'
import type { QueryClient, QueryKey } from '@tanstack/react-query'

export function roomOrderKey(actor: string | null, workspace?: string) {
	return actor ? 'kody.chat.order.' + JSON.stringify([actor, workspace]) : null
}

// Only used in the browser when a write fails (private mode or quota).
const unsaved = new Map<string, Array<string>>()
export function readRoomOrder(key: string | null) {
	if (!key || typeof window === 'undefined') return []
	const pending = unsaved.get(key)
	if (pending) return pending
	try {
		const ids: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
		if (
			Array.isArray(ids) &&
			ids.every((id) => typeof id === 'string' && id.length <= 64)
		)
			return Array.from(new Set<string>(ids))
	} catch {
		// Storage may be blocked or contain a malformed preference.
	}
	return []
}

export function saveRoomOrder(key: string, ids: Array<string>) {
	try {
		localStorage.setItem(key, JSON.stringify(ids))
		unsaved.delete(key)
	} catch {
		unsaved.set(key, ids)
	}
}

export function mergeRoomOrder(saved: Array<string>, visible: Array<string>) {
	const present = new Set(visible)
	let next = 0
	const merged = saved.map((id) => (present.has(id) ? visible[next++]! : id))
	return merged.concat(visible.slice(next))
}

// Keep the shared query key stable. Each fetch reads the latest local order.
export function preferredRoomIds(
	{ client, queryKey }: { client: QueryClient; queryKey: QueryKey },
	limit: number,
	workspace?: string,
) {
	const actor = queryKey[1]
	const saved = readRoomOrder(
		roomOrderKey(typeof actor === 'string' ? actor : null, workspace),
	)
	const cached = client.getQueryData<{
		rooms: Array<ChatRoomSummary>
		layout?: ChatLayout
	}>(queryKey)
	if (!cached) return saved.slice(0, limit)
	if (cached.layout?.sections.length)
		return orderedRooms(
			cached.rooms.filter((room) => room.kind === 'room'),
			saved,
			cached.layout,
		)
			.slice(0, limit)
			.map((room) => room.id)
	const current = new Set(cached.rooms.map((room) => room.id))
	return saved.filter((id) => current.has(id)).slice(0, limit)
}
