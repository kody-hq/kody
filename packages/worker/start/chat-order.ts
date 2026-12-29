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

/** The server ranks our hint against the latest directory. A second move
 * can overtake the first correction. Allow two corrections, then leave any
 * further churn to the next poll so a busy workspace can't block a refresh. */
export async function readWorkspaceBadges<T extends Directory>(
	cache: ChatCache,
	workspace: string,
	read: (order: Array<string>) => Promise<T>,
) {
	const saved = savedOrder(cache, workspace)
	const cached = cache.client.getQueryData<Directory>(cache.queryKey)
	let hint = cached
		? badgeIds(cached, saved)
		: saved.slice(0, workspaceBadgeLimit)
	let fresh = await read(hint)
	for (let correction = 0; correction < 2; correction++) {
		if (fresh.rooms.length <= workspaceBadgeLimit) break
		const requested = new Set(badgeIds(fresh, hint))
		const visible = badgeIds(fresh, savedOrder(cache, workspace))
		if (visible.every((id) => requested.has(id))) break
		hint = visible
		fresh = await read(hint)
	}
	return fresh
}
