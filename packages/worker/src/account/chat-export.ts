import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import type {
	OwnerId,
	PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import type { ChatEvent } from '#universal/kody-chat.ts'
import { chatRoomRpc } from '#worker/chat/room-client.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'

type ExportOwner = {
	env: Env
	userId: OwnerId
	personUserId: PersonId
}

// ChatRoom limits its history RPC to 100 events and may stop sooner on bytes.
export const maxChatExportEvents = 100

// The directory, events and media must all see the same set of rooms. A
// personal org may host a DM between two other people.
export function chatRoomExportCondition(ownerId: OwnerId, personId: PersonId) {
	return {
		condition: `chat_rooms.org_id = ?
			AND (chat_rooms.kind = 'room' OR chat_rooms.created_by = ? OR chat_rooms.direct_user_id = ?)`,
		params: [ownerId, personId, personId],
	}
}

async function listRooms(
	input: ExportOwner,
	firstRoomId: string,
	limit: number,
) {
	const { condition, params } = chatRoomExportCondition(
		input.userId,
		input.personUserId,
	)
	const { results } = await input.env.APP_DB.prepare(
		`SELECT id FROM chat_rooms WHERE ${condition} AND deleted_at IS NULL
			AND id >= ? ORDER BY id LIMIT ?`,
	)
		.bind(...params, firstRoomId, limit)
		.all<{ id: string }>()
	return results.map(({ id }) => id)
}

async function readEvents(
	input: ExportOwner,
	roomId: string,
	after: number,
	limit: number,
) {
	const page = await withDeadline(
		{
			label: 'chat_room.export_page',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() => chatRoomRpc(input.env, input.userId, roomId).exportPage(after, limit),
	)
	if (
		page.next !== null &&
		(!Number.isSafeInteger(page.next) ||
			page.next <= after ||
			page.next !== page.events.at(-1)?.sequence)
	) {
		throw new Error('Chat event export returned an invalid continuation.')
	}
	return page
}

function parseCursor(value: string | undefined) {
	if (!value) return { roomId: '', after: 0 }
	const match = /^([\w-]{1,128}):(0|[1-9]\d*)$/u.exec(value)
	const after = Number(match?.[2])
	if (!match?.[1] || !Number.isSafeInteger(after)) {
		throw new McpCallerError(
			'Invalid chat_rooms cursor. Pass next_start_after from the previous page or omit start_after to restart.',
		)
	}
	return { roomId: match[1], after }
}

// Read one bounded event page in one room. Always reselect the room under
// the current account, even when resuming partway through a room.
export async function readChatRoomExportPage(
	input: ExportOwner & {
		pageSize: number
		startAfter?: string
	},
) {
	const cursor = parseCursor(input.startAfter)
	const [roomId, nextRoomId] = await listRooms(input, cursor.roomId, 2)
	if (!roomId) return { items: [], truncated: false, nextStartAfter: null }
	const after = roomId === cursor.roomId ? cursor.after : 0
	const { events, next } = await readEvents(
		input,
		roomId,
		after,
		input.pageSize,
	)
	const nextStartAfter =
		next !== null ? `${roomId}:${next}` : nextRoomId ? `${nextRoomId}:0` : null
	return {
		items: [{ roomId, events }],
		truncated: nextStartAfter !== null,
		nextStartAfter,
	}
}

// The one-shot file includes one bounded page per exported room. A truncation
// warning gives the cursor for continuing through the chat_rooms section.
export async function exportChatRooms(
	input: ExportOwner & {
		directory: ReadonlyArray<Record<string, unknown>>
		warnings: Array<string>
	},
) {
	const rooms: Array<{ roomId: string; events: Array<ChatEvent> }> = []
	for (const row of input.directory) {
		const roomId = String(row.id)
		try {
			const { events, next } = await readEvents(
				input,
				roomId,
				0,
				maxChatExportEvents,
			)
			rooms.push({ roomId, events })
			if (next !== null) {
				input.warnings.push(
					`Chat room ${roomId} was truncated. Continue with accountExportSection, section "chat_rooms", start_after "${roomId}:${next}".`,
				)
			}
		} catch (error) {
			input.warnings.push(
				`Chat room ${roomId} export failed: ${getErrorMessage(error)}`,
			)
		}
	}
	return rooms
}

export async function countChatMediaRefs(input: ExportOwner) {
	let total = 0
	let firstRoomId = ''
	const pageSize = 100
	while (true) {
		const roomIds = await listRooms(input, firstRoomId, pageSize + 1)
		const counts = await mapWithConcurrency(
			roomIds.slice(0, pageSize),
			4,
			(roomId) =>
				withDeadline(
					{
						label: 'chat_room.count_export_media',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => chatRoomRpc(input.env, input.userId, roomId).countExportMedia(),
				),
		)
		for (const count of counts) total += count
		const nextRoomId = roomIds[pageSize]
		if (!nextRoomId) return total
		firstRoomId = nextRoomId
	}
}

export type ChatMediaPosition = { roomId: string; startAfter: string | null }

// Only the room can distinguish published chunks from unsubmitted uploads.
// Bound the scan even when a long run of rooms has no media at all.
export async function readChatMediaRef(
	input: ExportOwner,
	position: ChatMediaPosition,
) {
	const scanLimit = 10
	const roomIds = await listRooms(input, position.roomId, scanLimit + 1)
	for (const [index, roomId] of roomIds.slice(0, scanLimit).entries()) {
		const startAfter = roomId === position.roomId ? position.startAfter : null
		const page = await withDeadline(
			{
				label: 'chat_room.export_media_page',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				chatRoomRpc(input.env, input.userId, roomId).exportMediaPage(
					startAfter,
					1,
				),
		)
		const key = page.keys[0]
		if (!key && page.next === null) continue
		if (!key?.startsWith(`chat:v1/${input.userId}/${roomId}/`)) {
			throw new Error('Chat media export returned a key outside the room.')
		}
		if (
			(startAfter !== null && key <= startAfter) ||
			(page.next !== null && page.next !== key)
		) {
			throw new Error('Chat media export did not advance.')
		}
		const nextRoomId = roomIds[index + 1]
		return {
			ref: {
				binding: 'FILE_BLOBS' as const,
				surfaceId: 'chat_media' as const,
				key,
				source: { kind: 'chat_blob' as const, roomId, startAfter },
			},
			next:
				page.next !== null
					? { roomId, startAfter: page.next }
					: nextRoomId
						? { roomId: nextRoomId, startAfter: null }
						: null,
		}
	}
	const nextRoomId = roomIds[scanLimit]
	return {
		ref: null,
		next: nextRoomId ? { roomId: nextRoomId, startAfter: null } : null,
	}
}
