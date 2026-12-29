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
import {
	authorizeOrgWide,
	invalidateRequestPermissions,
} from '#worker/authorization/authorize.ts'
import { findMemberRole } from '#worker/orgs/creator-access.ts'
import { roleHasFullAccess } from '#worker/orgs/admin-role-rules.ts'
import { planProfileCreatorGrants } from '#worker/profiles/creator-grants.ts'
import { listGrants, planGrantUpsert } from '#worker/orgs/access-writes.ts'
import {
	commitOrgAuditOutbox,
	orgAuditOutboxInsertStatement,
	orgAuditWriterFromCaller,
	planOrgAuditOutbox,
} from '#worker/orgs/org-audit.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { chatAccess, requireActor, type ChatViewer } from './access.ts'
import { chatRoomRpc } from './room-client.ts'
import { requireChatEnabled } from './feature.ts'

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

/** Keep an unexpired direct grant if it includes room read; otherwise reject it.
 * Apply the requested preset only when there is no current direct grant. */
export async function inviteChatPerson(
	ctx: CapabilityContext,
	viewer: ChatViewer,
	username: string,
	preset: Extract<ChatAction, { type: 'invite' }>['preset'] = 'contribute',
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
	if (current && !current.permissions.includes('chat:read'))
		throw new McpCallerError(
			'The current grant excludes reading. Update it in the access editor to invite this person.',
		)
	if (!current) {
		await accessGrantCapability.handler(
			{
				resource_type: 'chat',
				resource_id: viewer.room.id,
				subject_type: 'user',
				subject_id: invitee,
				preset,
			},
			ctx,
		)
	}
	return invitee
}

/** The directory entry, creator (including any profile), peer grants, access
 * epochs and audit outbox rows must all commit or roll back together. Never
 * repair an existing conversation by regranting previously revoked access. */
async function insertRoom(
	ctx: CapabilityContext,
	name: string,
	other: string | null,
) {
	const { env, callerContext } = ctx
	const request = requireMcpRequest(callerContext)
	const { userId } = requireActor(request)
	const orgId = request.org.id
	const profileId = request.credential.profileId
	const db = env.APP_DB
	const id = crypto.randomUUID()
	const kind = other ? 'direct' : 'room'
	const audit = orgAuditWriterFromCaller(env, callerContext)
	const audits = [
		planOrgAuditOutbox(audit, {
			orgId,
			resourceType: 'chat',
			resourceId: id,
			action: 'chat.created',
			details: { kind },
		}),
	]
	const statements = [
		db
			.prepare(
				`INSERT INTO chat_rooms(org_id,id,name,kind,created_by,direct_user_id,created_at)
			 VALUES (?,?,?,?,?,?,?)`,
			)
			.bind(
				orgId,
				id,
				other ? 'Direct conversation' : name,
				kind,
				userId,
				other,
				new Date().toISOString(),
			),
	]
	const resource = { resourceType: 'chat', resourceId: id } as const
	const [role, profile] = await Promise.all([
		findMemberRole(db, { orgId, userId }),
		profileId
			? planProfileCreatorGrants({
					db,
					orgId,
					profileId,
					createdByUserId: userId,
					resources: [resource],
					chatCreationPermission: other ? 'chat:dm' : 'chat:create',
				})
			: [],
	])
	if (profileId && !profile.length)
		throw new McpCallerError('The creating profile is no longer available.')
	statements.push(...profile.flat())
	async function planPerson(person: string, creator: boolean) {
		const grant = await planGrantUpsert({
			db,
			orgId,
			...resource,
			subject: { type: 'user', id: person },
			preset: creator ? 'manage' : 'contribute',
			permissions: null,
			createdByUserId: userId,
			origin: creator ? 'created' : 'manual',
		})
		statements.push(...grant.statements)
		audits.push(planOrgAuditOutbox(audit, grant.event))
	}
	// An explicitly authorized guest has no membership role. A DM cannot be
	// shared later, so both participants need a grant independent of org role.
	if (other || !roleHasFullAccess(role)) await planPerson(userId, true)
	if (other) await planPerson(other, false)
	await db.batch([
		...statements,
		...audits.map((plan) => orgAuditOutboxInsertStatement(db, plan)),
	])
	await Promise.all(audits.map((plan) => commitOrgAuditOutbox(audit, plan)))
	return { id, created_by: userId }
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
	await Promise.all([
		requireChatEnabled(db, request),
		authorizeOrgWide(
			{ env, request },
			kind === 'direct' ? 'chat:dm' : 'chat:create',
		),
	])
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
	const existingPair = () =>
		db
			.prepare(
				`SELECT id, created_by FROM chat_rooms WHERE org_id=? AND deleted_at IS NULL
			AND kind='direct' AND created_by <> 'deleted-user' AND direct_user_id <> 'deleted-user'
			AND min(created_by, direct_user_id)=min(?,?) AND max(created_by, direct_user_id)=max(?,?)`,
			)
			.bind(orgId, userId, other, userId, other)
			.first<{ id: string; created_by: string }>()
	let entry = other ? await existingPair() : null
	if (!entry) {
		try {
			entry = await insertRoom(ctx, input.name, other)
		} catch (error) {
			// The pair's unique index chooses a winner when both people start
			// the DM together. The losing batch leaves no grants or audit rows.
			if (!other || !String(error).includes('UNIQUE constraint failed'))
				throw error
			entry = await existingPair()
			if (!entry) throw error
		}
	}
	return finishRoomCreation(ctx, input, entry)
}

export async function finishRoomCreation(
	ctx: CapabilityContext,
	input: Extract<ChatAction, { type: 'create' }>,
	entry: { id: string; created_by: string },
) {
	const { env, callerContext } = ctx
	const request = requireMcpRequest(callerContext)
	const { userId } = requireActor(request)
	const orgId = request.org.id
	invalidateRequestPermissions(request)
	const { id } = entry
	const viewer = await chatAccess(ctx, id)
	// The creator can retry the idempotent first room event after an RPC failure.
	if (entry.created_by !== userId) return { room: viewer.room }
	await withDeadline(
		{ label: 'chat_room.create', timeoutMs: outboundTimeoutMs.durableObject },
		() => chatRoomRpc(env, orgId, id).command(viewer, input),
	)
	return { room: viewer.room }
}
