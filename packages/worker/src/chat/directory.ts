import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { normalizeHandle } from '@kody-internal/shared/handle-rules.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { accessGrantCapability } from '#mcp/capabilities/access/access-grants.ts'
import { resolvePersonId } from '#mcp/capabilities/access/shared.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import type { ChatAction } from '#universal/kody-chat.ts'
import { authorizeOrgWide } from '#worker/authorization/authorize.ts'
import { grantCreatorAccess } from '#worker/orgs/creator-access.ts'
import { listGrants, upsertGrant } from '#worker/orgs/access-writes.ts'
import {
	orgAuditWriterFromCaller,
	runAppDbBatchWithOrgAudit,
} from '#worker/orgs/org-audit.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { chatAccess, requireActor, type ChatViewer } from './access.ts'
import { chatRoomRpc } from './room-client.ts'

export function chatUsername(value: string) {
	return normalizeHandle(value).replace(/^@/, '')
}

export async function chatPerson(db: D1Database, username: string) {
	const id = await resolvePersonId(db, { username: chatUsername(username) })
	const active = await db
		.prepare(
			`SELECT 1 FROM users WHERE stable_user_id=? AND deleted_at IS NULL AND suspended_at IS NULL AND deleting_at IS NULL`,
		)
		.bind(id)
		.first()
	if (!active) throw new McpCallerError('That person is unavailable.')
	return id
}

/** A room invitation is a standard resource grant. Reuse the same path as
 * the access editor, and never downgrade an existing manager on re-invite. */
export async function inviteChatPerson(
	ctx: CapabilityContext,
	viewer: ChatViewer,
	username: string,
) {
	if (!viewer.room.canManage || viewer.room.kind === 'direct')
		throw new McpCallerError(
			'Only a room manager can invite people to a shared room.',
		)
	const db = ctx.env.APP_DB
	const invitee = await chatPerson(db, username)
	if (invitee === viewer.userId)
		throw new McpCallerError(
			'You already have access. Invite your bot using its own profile.',
		)
	const existing = await listGrants({
		db,
		orgId: viewer.orgId,
		resourceType: 'chat',
		resourceId: viewer.room.id,
		subjectType: 'user',
		subjectId: invitee,
	})
	const current = existing.find(
		(g) => !g.expiresAt || g.expiresAt > new Date().toISOString(),
	)
	if (
		!current ||
		!['chat:read', 'chat:write'].every((p) => current.permissions.includes(p))
	) {
		await accessGrantCapability.handler(
			{
				resource_type: 'chat',
				resource_id: viewer.room.id,
				subject_type: 'user',
				subject_id: invitee,
				...(current
					? {
							permissions: [
								...new Set([...current.permissions, 'chat:read', 'chat:write']),
							],
						}
					: { preset: 'contribute' }),
			},
			ctx,
		)
	}
	return invitee
}

export async function createChatRoom(
	ctx: CapabilityContext,
	input: Extract<ChatAction, { type: 'create' }>,
) {
	const { env, callerContext } = ctx
	const request = requireMcpRequest(callerContext)
	const { userId } = requireActor(request)
	const orgId = request.org.id
	const db = env.APP_DB
	const kind = input.kind ?? 'room'
	await authorizeOrgWide({ env, request }, 'chat:create')
	if ((kind === 'direct') !== Boolean(input.username))
		throw new McpCallerError(
			'Provide one username for a direct conversation. Use chatInvite to share a room.',
		)
	if (
		request.credential.scopes &&
		!request.credential.scopes.includes('chat:read')
	)
		throw new McpCallerError(
			'Creating a conversation also requires the chat:read scope.',
		)
	const other = input.username ? await chatPerson(db, input.username) : null
	if (other === userId)
		throw new McpCallerError('Choose another person for a direct conversation.')
	const id = crypto.randomUUID()
	const audit = orgAuditWriterFromCaller(env, callerContext)
	const now = new Date().toISOString()
	// An insert with a predicate keeps concurrent attempts at a DM in one
	// workspace on a single thread. The display name is resolved per reader.
	const pair = `org_id=? AND kind='direct'
		AND ((created_by=? AND direct_user_id=?) OR (created_by=? AND direct_user_id=?))`
	const keys = [orgId, userId, other, other, userId]
	const { changed } = await runAppDbBatchWithOrgAudit({
		appDb: db,
		audit,
		onlyIfChanged: true,
		statements: [
			db
				.prepare(`INSERT INTO chat_rooms(org_id,id,name,kind,created_by,direct_user_id,created_at)
			SELECT ?,?,?,?,?,?,? ${other ? 'WHERE NOT EXISTS (SELECT 1 FROM chat_rooms WHERE deleted_at IS NULL AND ' + pair + ')' : ''}`)
				.bind(
					orgId,
					id,
					other ? 'Direct conversation' : input.name,
					kind,
					userId,
					other,
					now,
					...(other ? keys : []),
				),
		],
		event: {
			orgId,
			resourceType: 'chat',
			resourceId: id,
			action: 'chat.created',
			details: { kind },
		},
	})
	if (!changed) {
		const existing = await db
			.prepare(`SELECT id FROM chat_rooms WHERE deleted_at IS NULL AND ${pair}`)
			.bind(...keys)
			.first<{ id: string }>()
		if (!existing)
			throw new McpCallerError('The conversation changed. Try again.')
		return { room: (await chatAccess(ctx, existing.id)).room }
	}
	await grantCreatorAccess({
		env,
		orgId,
		creatorRequest: request,
		creatorUserId: userId,
		creatorProfileId: request.credential.profileId,
		resources: [{ resourceType: 'chat', resourceId: id }],
		audit,
	})
	if (other) {
		// Direct conversations never enter the generic sharing picker.
		await upsertGrant({
			db,
			orgId,
			resourceType: 'chat',
			resourceId: id,
			subject: { type: 'user', id: other },
			preset: 'contribute',
			permissions: null,
			createdByUserId: userId,
			audit,
		})
	}
	const viewer = await chatAccess(ctx, id)
	await withDeadline(
		{ label: 'chat_room.create', timeoutMs: outboundTimeoutMs.durableObject },
		() => chatRoomRpc(env, orgId, id).command(viewer, input),
	)
	return { room: viewer.room }
}
