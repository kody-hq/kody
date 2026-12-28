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
) {
	return [...rooms].sort(compareRooms(ids))
}

export function workspaceBadgeRooms(
	rooms: Array<ChatRoomSummary>,
	ids: Array<string>,
) {
	return [
		...orderedRooms(
			rooms.filter((room) => room.kind === 'room'),
			ids,
		),
		...rooms.filter((room) => room.kind === 'direct'),
	].slice(0, workspaceBadgeLimit)
}
