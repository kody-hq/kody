import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	checkPermission,
	computeEffectivePermissions,
} from '#worker/authorization/authorize.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import {
	andActiveOrgSql,
	andLiveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'

import { roomActorId } from './actor-id.ts'
import { chatRoomRpc } from './room-client.ts'

export type ChatNoticeRoom = {
	/** Only for a deleted room. The final held identities survive object purge. */
	stoppedActorIds?: Array<string>
	resource: { type: 'chat'; id: string; orgId: OwnerId }
	/** Narrow to the DM participants, mention recipients or their intersection. */
	userIds?: Array<string>
}

/** A tombstone can emit only the deletion itself, never a late room event. */
export async function loadChatNoticeRoom(input: {
	db: D1Database
	orgId: OwnerId
	roomId: string
	deleted?: boolean
}): Promise<ChatNoticeRoom | null> {
	const row = await runOnD1Primary(() =>
		input.db
			.prepare(
				`SELECT r.kind, r.created_by, r.direct_user_id
				 FROM chat_rooms r JOIN orgs o ON o.id = r.org_id
				 WHERE r.org_id = ? AND r.id = ? AND o.deleting_at IS NULL
				 ${andActiveOrgSql('o')}
				 ${input.deleted ? 'AND r.deleted_at IS NOT NULL' : andLiveDeletedAtSql('r')}`,
			)
			.bind(input.orgId, input.roomId)
			.first<{
				kind: string
				created_by: string
				direct_user_id: string | null
			}>(),
	)
	if (!row) return null
	const resource = {
		type: 'chat' as const,
		id: input.roomId,
		orgId: input.orgId,
	}
	if (row.kind === 'room') return { resource }
	if (row.kind !== 'direct' || !row.created_by || !row.direct_user_id)
		return null
	return { resource, userIds: [row.created_by, row.direct_user_id] }
}

/** Called only after topic, recipient, credential and exact resource checks.
 * Recheck actor holds at handoff. Group webhook deliveries into one room RPC. */
export async function activeChatRecipients<
	T extends { userId: string; profileId?: string | null } & (
		| { packageId: string }
		| { oauthClientId: string }
	),
>(
	env: Env,
	room: ChatNoticeRoom,
	notice: { event: string; sequence: number },
	recipients: Array<T>,
) {
	if (!recipients.length) return []
	const { orgId, id: roomId } = room.resource
	const actors = await Promise.all(
		recipients.map((recipient) =>
			roomActorId({
				orgId,
				roomId,
				userId: recipient.userId,
				profileId: recipient.profileId,
				...('packageId' in recipient
					? { source: 'package', id: recipient.packageId }
					: { source: 'mcp-oauth', id: recipient.oauthClientId }),
			}),
		),
	)
	if (notice.event === 'chat.deleted') {
		const stopped = new Set(room.stoppedActorIds)
		return recipients.filter((_, index) => !stopped.has(actors[index]!))
	}
	const active = new Set(
		await withDeadline(
			{
				label: 'chat_room.notice_recipients',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				chatRoomRpc(env, orgId, roomId).noticeRecipients(
					actors,
					notice.sequence,
					notice.event === 'chat.presence',
				),
		),
	)
	return recipients.filter((_, index) => active.has(actors[index]!))
}

/** The OAuth principal must be able to make the corresponding room read. */
export async function canReadChatNotice(
	env: Env,
	request: RequestContext,
	room: ChatNoticeRoom,
) {
	if (!request.actor) return false
	if (room.userIds && !room.userIds.includes(request.actor.userId)) return false
	const access = await computeEffectivePermissions({ env, request })
	return checkPermission(access, 'chat:read', room.resource).allowed
}
