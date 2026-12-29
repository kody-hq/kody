import type { ChatLayout } from './chat-sections.ts'
import type { ChatRoomSummary } from './kody-chat.ts'

export const inboxPreviewLimit = 60
export const workspaceBadgeLimit = 32

export function compareRooms(ids: Array<string>) {
	const rank = new Map(ids.map((id, index) => [id, index]))
	return (a: ChatRoomSummary, b: ChatRoomSummary) =>
		(rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length) ||
		a.createdAt.localeCompare(b.createdAt) ||
		a.id.localeCompare(b.id)
}

export function orderedRooms<T extends ChatRoomSummary>(
	rooms: Array<T>,
	ids: Array<string>,
	layout?: ChatLayout,
) {
	const compare = compareRooms(ids)
	if (!layout?.sections.length) return [...rooms].sort(compare)
	const ranks = new Map(
		layout.sections.map((section, index) => [section.id, index + 1]),
	)
	const rank = (room: T) =>
		ranks.get(layout.rooms[room.id]?.sectionId ?? '') ?? 0
	return [...rooms].sort((a, b) => rank(a) - rank(b) || compare(a, b))
}

export function workspaceBadgeRooms(
	rooms: Array<ChatRoomSummary>,
	ids: Array<string>,
	layout?: ChatLayout,
) {
	return [
		...orderedRooms(
			rooms.filter((room) => room.kind === 'room'),
			ids,
			layout,
		),
		...rooms.filter((room) => room.kind === 'direct'),
	].slice(0, workspaceBadgeLimit)
}
