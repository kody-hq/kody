import {
	workspaceBadgeLimit,
	workspaceBadgeRooms,
} from '#universal/chat-order.ts'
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

type ChatCache = { client: QueryClient; queryKey: QueryKey }
type Directory = { rooms: Array<ChatRoomSummary>; layout?: ChatLayout }

function savedOrder({ queryKey }: ChatCache, workspace?: string) {
	const actor = queryKey[1]
	return readRoomOrder(
		roomOrderKey(typeof actor === 'string' ? actor : null, workspace),
	)
}

// Keep the shared inbox query key stable. Each fetch reads the latest local order.
export function preferredRoomIds(cache: ChatCache, limit: number) {
	const saved = savedOrder(cache)
	const cached = cache.client.getQueryData<Directory>(cache.queryKey)
	if (!cached) return saved.slice(0, limit)
	const current = new Set(cached.rooms.map((room) => room.id))
	return saved.filter((id) => current.has(id)).slice(0, limit)
}

function badgeIds({ rooms, layout }: Directory, order: Array<string>) {
	return workspaceBadgeRooms(rooms, order, layout).map((room) => room.id)
}

/** The server ranks the bounded hint against the latest directory. When a
 * section moved, it may need a different slice of this person's manual order.
 * Correct a changed set once, without retrying missing counts or reordering
 * reads that already cover the same rooms. */
export async function readWorkspaceBadges<T extends Directory>(
	cache: ChatCache,
	workspace: string,
	read: (order: Array<string>) => Promise<T>,
) {
	const saved = savedOrder(cache, workspace)
	const cached = cache.client.getQueryData<Directory>(cache.queryKey)
	const hint = cached
		? badgeIds(cached, saved)
		: saved.slice(0, workspaceBadgeLimit)
	const fresh = await read(hint)
	if (fresh.rooms.length <= workspaceBadgeLimit) return fresh
	const requested = new Set(badgeIds(fresh, hint))
	const visible = badgeIds(fresh, savedOrder(cache, workspace))
	return visible.some((id) => !requested.has(id)) ? read(visible) : fresh
}
