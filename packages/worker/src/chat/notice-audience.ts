import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	checkPermission,
	computeEffectivePermissions,
	listScopeIncludes,
	resourceListScope,
	type EffectivePermissions,
} from '#worker/authorization/authorize.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import {
	andActiveOrgSql,
	andLiveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'

import { roomActorId } from './actor-id.ts'
import { chatAudience } from './feature.ts'
import { chatRoomRpc } from './room-client.ts'

export type ChatNoticeRoom = {
	/** A spoken mention is private. A transcript also has a plain cursor. */
	spoken?: 'mention' | 'transcript'
	/** Only for a deleted room. The final held identities survive object purge. */
	stoppedActorIds?: Array<string>
	resource: { type: 'chat'; id: string; orgId: OwnerId }
	/** Narrow to the DM participants, mention recipients or their intersection. */
	userIds?: Array<string>
	/** Only explicitly mentioned accounts can match every actor they own. */
	mentions?: { users: Set<string>; actors: Map<string, string> }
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
	const enabled = await chatAudience(
		env.APP_DB,
		orgId,
		recipients.map((r) => r.userId),
	)
	recipients = recipients.filter(({ userId }) => enabled.has(userId))
	if (!recipients.length) return []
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
	const { mentions } = room
	const targets = mentions
		? actors.filter((actor, index) => {
				const { userId } = recipients[index]!
				return (
					mentions.users.has(userId) || mentions.actors.get(actor) === userId
				)
			})
		: actors
	if (!targets.length) return []
	const active = new Set(
		await withDeadline(
			{
				label: 'chat_room.notice_recipients',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				chatRoomRpc(env, orgId, roomId).noticeRecipients(
					targets,
					notice.sequence,
					notice.event === 'chat.presence' || notice.event === 'chat.activity',
				),
		),
	)
	return recipients.filter((_, index) => active.has(actors[index]!))
}

function isNoticeRecipient(request: RequestContext, room: ChatNoticeRoom) {
	return (
		!!request.actor &&
		(!room.userIds || room.userIds.includes(request.actor.userId))
	)
}

/** Ordinary mentions check the account against the audience and require room read. */
export async function canReadChatNotice(
	env: Env,
	request: RequestContext,
	room: ChatNoticeRoom,
) {
	if (!isNoticeRecipient(request, room)) return false
	const access = await computeEffectivePermissions({ env, request })
	return checkPermission(access, 'chat:read', room.resource).allowed
}

/** Discovery and unfiltered subscriptions must still have a room in common.
 * Two independent surface checks could match grants on different rooms. */
export function canSubscribeToChatNotices(access: EffectivePermissions) {
	const read = resourceListScope(access, 'chat:read', 'chat')
	const events = resourceListScope(access, 'chat:events', 'chat')
	if (read.kind === 'all') return events.kind === 'all' || events.ids.size > 0
	for (const id of read.ids) {
		if (listScopeIncludes(events, id)) return true
	}
	return false
}

/** The same room and credential decide both delivery and projection. */
export function chatSubscriberAccess(
	access: EffectivePermissions,
	room: ChatNoticeRoom,
): 'full' | 'limited' | false {
	if (
		!checkPermission(access, 'chat:read', room.resource).allowed ||
		!checkPermission(access, 'chat:events', room.resource).allowed
	)
		return false
	if (
		room.spoken &&
		!checkPermission(access, 'chat:read_stream', room.resource).allowed
	)
		return room.spoken === 'transcript' ? 'limited' : false
	return 'full'
}

export async function chatNoticeAccess(
	env: Env,
	request: RequestContext,
	room: ChatNoticeRoom,
) {
	if (!isNoticeRecipient(request, room)) return false
	const access = await computeEffectivePermissions({ env, request })
	return chatSubscriberAccess(access, room)
}
