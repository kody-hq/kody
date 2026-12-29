import type { ChatNotificationMode, ChatRoomSummary } from './kody-chat.ts'

/** The newest message in a room, for one line under its name. */
export type ChatRoomGlance = {
	inboxRevision?: number
	cursor?: number
	notificationMode?: ChatNotificationMode
	unreadCount: number
	latest: { at: string; author: string; mine: boolean; text: string } | null
}

type ChatRoomGlanceWithoutCount = Omit<ChatRoomGlance, 'unreadCount'>
export type ChatInboxRoom = ChatRoomSummary &
	ChatRoomGlanceWithoutCount & {
		/** The room was listed, but its preview was skipped or unavailable. */
		previewIncomplete?: true
	}

export type ChatInboxWorkspace = {
	slug: string
	displayName: string | null
	canCreate: boolean
	canDirect: boolean
}

/** Every conversation a person can open, across their workspaces. */
export type ChatInboxData = {
	enabled: boolean
	rooms: Array<ChatInboxRoom>
	/** Workspaces where Chat is on for this person. */
	workspaces: Array<ChatInboxWorkspace>
}

function lastActivity(room: ChatInboxRoom) {
	return room.latest?.at ?? room.createdAt
}

export function sortInboxRooms(rooms: ReadonlyArray<ChatInboxRoom>) {
	return [...rooms].sort((a, b) =>
		lastActivity(b).localeCompare(lastActivity(a)),
	)
}

export function inboxUnreadCount(
	rooms: ReadonlyArray<Pick<ChatRoomSummary, 'unreadCount'>>,
) {
	return rooms.reduce((total, room) => total + (room.unreadCount ?? 0), 0)
}
