import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import type { ChatRoom } from './room.ts'
import type { ChatViewer, ChatSession } from './access.ts'

async function unwrap<T>(
	pending: Promise<{ ok: true; value: T } | { ok: false; message: string }>,
) {
	const result = await pending
	if (!result.ok) throw new McpCallerError(result.message)
	return result.value
}

export function chatRoomRpc(env: Env, orgId: OwnerId, roomId: string) {
	const stub = env.CHAT_ROOM.get(
		env.CHAT_ROOM.idFromName(`${orgId}:chat:${roomId}:v1`),
	)
	const rpc = stub as unknown as Pick<
		ChatRoom,
		| 'read'
		| 'command'
		| 'issueTicket'
		| 'upload'
		| 'download'
		| 'info'
		| 'exportPage'
		| 'exportMediaPage'
		| 'countExportMedia'
		| 'purge'
		| 'unread'
		| 'glance'
		| 'noticeRecipients'
		| 'streamParts'
	>
	const scope = { orgId, roomId }
	return {
		read: (...args: Parameters<ChatRoom['read']>) => unwrap(rpc.read(...args)),
		command: (...args: Parameters<ChatRoom['command']>) =>
			unwrap(rpc.command(...args)),
		upload: (...args: Parameters<ChatRoom['upload']>) =>
			unwrap(rpc.upload(...args)),
		download: (...args: Parameters<ChatRoom['download']>) =>
			unwrap(rpc.download(...args)),
		info: (...args: Parameters<ChatRoom['info']>) => unwrap(rpc.info(...args)),
		streamParts: (...args: Parameters<ChatRoom['streamParts']>) =>
			unwrap(rpc.streamParts(...args)),
		noticeRecipients: (ids: Array<string>, cursor: number, presence: boolean) =>
			rpc.noticeRecipients(scope, ids, cursor, presence),
		unread: (viewer: ChatViewer) => rpc.unread(viewer),
		glance: (viewer: ChatViewer) => rpc.glance(viewer),
		exportPage: (after: number, limit?: number) =>
			rpc.exportPage(scope, after, limit),
		exportMediaPage: (after: string | null, limit: number) =>
			rpc.exportMediaPage(scope, after, limit),
		countExportMedia: () => rpc.countExportMedia(scope),
		purge: () => rpc.purge(scope),
		async openSession(viewer: ChatViewer, session: ChatSession) {
			const ticket = await unwrap(rpc.issueTicket(viewer, session))
			return withDeadline(
				{
					label: 'chat_room.socket_upgrade',
					timeoutMs: outboundTimeoutMs.http,
				},
				() =>
					stub.fetch(
						new Request(`https://chat-room/socket?ticket=${ticket}`, {
							headers: { Upgrade: 'websocket' },
						}),
					),
			)
		},
	}
}
