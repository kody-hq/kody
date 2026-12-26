import type {
	OwnerId,
	PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	chatRoomActions,
	type ChatRoomPermission,
} from '@kody-internal/shared/org-permissions.ts'
import type { ChatActor, ChatRoomSummary } from '#universal/kody-chat.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	allowsPermission,
	authorize,
	checkPermission,
	computeEffectivePermissions,
	resourceListScope,
	type EffectivePermissions,
} from '#worker/authorization/authorize.ts'
import {
	getApiTokenRecord,
	getApiTokenIssuedAtMs,
	getApiTokenStatus,
} from '#worker/api-tokens/service.ts'
import { loadLiveOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { oauthGrantExists } from '#worker/oauth-grants.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { isCredentialInvalidatedByStoredPasswordChange } from '#worker/password-change-lockout.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { orgAuditCauseFromCaller } from '#worker/orgs/org-audit.ts'
import { attestedPackageStampFromCaller } from '#worker/credentials/package-stamp.ts'

import { roomActorId } from './actor-id.ts'
import { chatEnabled, requireChatEnabled } from './feature.ts'

type RoomRow = {
	id: string
	name: string
	kind: 'room' | 'direct'
	created_by: string
	direct_user_id: string | null
	created_at: string
}

export type ChatViewer = {
	orgId: OwnerId
	userId: PersonId
	room: ChatRoomSummary
	actor: ChatActor
	directUserIds?: Array<string>
	packageId?: string | null
	resourceEventDepth?: number | null
}
/** Automatic control changes have a room and a public author, but no
 * initiating account, profile, credential or package. */
export type ChatPublisher =
	| ChatViewer
	| (Pick<
			ChatViewer,
			'orgId' | 'actor' | 'directUserIds' | 'packageId' | 'resourceEventDepth'
	  > & {
			room: Pick<ChatRoomSummary, 'id' | 'orgSlug'>
			userId: null
	  })
export type ChatSession = {
	request: RequestContext
	issuedAt: number
	expiresAt: number
	/** Revocation identifiers only. Never retain a signed cookie or bearer. */
	sessionId?: string
	/** The browser visit that opened this socket, poll or download. */
	activationId?: string
	oauthGrantId?: string
}
/** These grants can expose additional data or advertise presence while a
 * socket or poll is open. Recheck them before using a previous decision. */
export function livePermissions(viewer: ChatViewer) {
	return (['presence', 'read_stream', 'subscribe', 'moderate'] as const)
		.filter((action) => viewer.room.actions?.includes(action))
		.map((action): ChatRoomPermission => `chat:${action}`)
}
function chatResource(orgId: OwnerId, id: string) {
	return { type: 'chat' as const, id, orgId }
}

export function requireActor(request: RequestContext) {
	if (!request.actor?.username || !request.org.slug)
		throw new McpCallerError('Sign in with a Kody username to use Chat.')
	return {
		userId: request.actor.userId,
		username: request.actor.username,
		slug: request.org.slug,
	}
}

function participants(row: RoomRow) {
	return row.kind === 'direct'
		? [row.created_by, ...(row.direct_user_id ? [row.direct_user_id] : [])]
		: undefined
}

function roomSummary(
	request: RequestContext,
	access: EffectivePermissions,
	row: RoomRow,
): ChatRoomSummary | null {
	const { userId, slug } = requireActor(request)
	const parties = participants(row)
	if (parties && !parties.includes(userId)) return null
	const resource = chatResource(request.org.id, row.id)
	if (!allowsPermission(access, 'chat:read', resource)) return null
	const actions = chatRoomActions.filter(
		(action) =>
			!(action === 'manage_access' && row.kind === 'direct') &&
			allowsPermission(access, `chat:${action}`, resource),
	)
	return {
		id: row.id,
		name: row.name,
		kind: row.kind,
		createdAt: row.created_at,
		orgSlug: slug,
		href: `/@${encodeURIComponent(slug)}/-/chat?room=${encodeURIComponent(row.id)}`,
		actions,
		canWrite: actions.includes('write'),
		canDelete: actions.includes('delete'),
		canManage: actions.includes('manage_access'),
	}
}

function roomColumns(userBind = '?') {
	return `r.id, r.kind, r.created_by, r.direct_user_id, r.created_at,
	CASE WHEN r.kind='direct' THEN coalesce((
		SELECT '@'||u.username FROM users u
		WHERE u.stable_user_id=CASE WHEN r.created_by=${userBind} THEN r.direct_user_id ELSE r.created_by END
			AND u.deleted_at IS NULL
	),'Deleted user') ELSE r.name END AS name`
}

type ChatRoomListWorkspace = {
	request: RequestContext
	access: EffectivePermissions
}

export async function listChatRoomsForWorkspaces(
	env: Env,
	workspaces: ReadonlyArray<ChatRoomListWorkspace>,
): Promise<Map<OwnerId, Array<ChatRoomSummary>>> {
	const roomsByOrg = new Map<OwnerId, Array<ChatRoomSummary>>()
	if (workspaces.length === 0) return roomsByOrg
	const byOrg = new Map<OwnerId, ChatRoomListWorkspace>()
	let userId: PersonId | null = null
	const allOrgIds: Array<string> = []
	const grantedPairs: Array<[string, string]> = []

	for (const workspace of workspaces) {
		const actor = requireActor(workspace.request)
		if (userId === null) {
			userId = actor.userId
		} else if (actor.userId !== userId) {
			throw new Error('listChatRoomsForWorkspaces expects one actor.')
		}
		const orgId = workspace.request.org.id
		byOrg.set(orgId, workspace)
		roomsByOrg.set(orgId, [])
	}

	for (const [orgId, workspace] of byOrg) {
		const scope = resourceListScope(workspace.access, 'chat:read', 'chat')
		if (scope.kind === 'all') {
			allOrgIds.push(orgId)
		} else if (scope.ids.size > 0) {
			for (const roomId of scope.ids) {
				grantedPairs.push([orgId, roomId])
			}
		}
	}

	if (
		(allOrgIds.length === 0 && grantedPairs.length === 0) ||
		userId === null
	) {
		return roomsByOrg
	}

	const columns = roomColumns('?1')
	const allBranch = (bindIndex: number) =>
		`SELECT r.org_id, ${columns}
		 FROM chat_rooms r
		 WHERE r.org_id IN (SELECT value FROM json_each(?${bindIndex}))
		 AND r.deleted_at IS NULL
		 AND (r.kind='room' OR r.created_by=?1 OR r.direct_user_id=?1)`
	const grantedBranch = (bindIndex: number) =>
		`SELECT r.org_id, ${columns}
		 FROM json_each(?${bindIndex}) g
		 JOIN chat_rooms r
			ON r.id = json_extract(g.value, '$[1]')
			AND r.org_id = json_extract(g.value, '$[0]')
		 WHERE r.deleted_at IS NULL
		 AND (r.kind='room' OR r.created_by=?1 OR r.direct_user_id=?1)`

	const sql =
		allOrgIds.length > 0 && grantedPairs.length > 0
			? `${allBranch(2)}
			 UNION ALL
			 ${grantedBranch(3)}
			 ORDER BY created_at DESC, id`
			: allOrgIds.length > 0
				? `${allBranch(2)}
				 ORDER BY r.created_at DESC, r.id`
				: `${grantedBranch(2)}
				 ORDER BY r.created_at DESC, r.id`

	const binds: Array<string> = [userId]
	if (allOrgIds.length > 0) binds.push(JSON.stringify(allOrgIds))
	if (grantedPairs.length > 0) binds.push(JSON.stringify(grantedPairs))

	const rows = await env.APP_DB.prepare(sql)
		.bind(...binds)
		.all<RoomRow & { org_id: OwnerId }>()

	for (const row of rows.results) {
		const workspace = byOrg.get(row.org_id)
		if (!workspace) continue
		const summary = roomSummary(workspace.request, workspace.access, row)
		if (summary) roomsByOrg.get(row.org_id)?.push(summary)
	}
	return roomsByOrg
}

export async function listChatRooms(
	env: Env,
	request: RequestContext,
	access: EffectivePermissions,
) {
	const rooms = await listChatRoomsForWorkspaces(env, [{ request, access }])
	return rooms.get(request.org.id) ?? []
}

/** Names come only from the authenticated account, source and profile chain. */
export async function chatActor(
	request: RequestContext,
	access: EffectivePermissions,
	roomId: string,
	packageId?: string | null,
): Promise<ChatActor> {
	const { username, userId } = requireActor(request)
	const { credential } = request
	const profile =
		access.profileChain?.layers.find((layer) => layer.self)?.name ?? null
	const human =
		credential.kind === 'session' &&
		!packageId &&
		!credential.profileId &&
		request.attribution.kind === 'user'
	const source = human ? 'website' : packageId ? 'package' : credential.kind
	const id = await roomActorId({
		orgId: request.org.id,
		roomId,
		userId,
		source,
		id: packageId ?? credential.id,
		profileId: credential.profileId,
	})
	return {
		id,
		username,
		profile,
		source,
		kind: human ? 'human' : 'agent',
		name: human ? username : (profile ?? `${username}’s bot`),
	}
}

/** A package run owns its activity (including imports) for subscription loop
 * protection. In an ad-hoc hosted execute the bound module can instead be
 * the publisher. A client-supplied package name never establishes identity. */
export function chatCause(ctx: CapabilityContext) {
	const cause = orgAuditCauseFromCaller(ctx.callerContext)
	if (cause?.packageId || ctx.localExecuteHop) return cause
	const { packageStamp } = attestedPackageStampFromCaller(ctx.callerContext)
	return packageStamp?.kind === 'attested'
		? {
				packageId: packageStamp.packageId,
				resourceEventDepth: cause?.resourceEventDepth ?? 0,
			}
		: cause
}

export async function chatAccess(
	ctx: CapabilityContext,
	roomId: string,
	permission:
		| ChatRoomPermission
		| ReadonlyArray<ChatRoomPermission> = 'chat:read',
): Promise<ChatViewer> {
	const request = requireMcpRequest(ctx.callerContext)
	const { userId } = requireActor(request)
	const orgId = request.org.id
	const resource = chatResource(orgId, roomId)
	const { env } = ctx
	const [, access, row] = await Promise.all([
		authorize({ env, request }, 'chat:read', resource),
		computeEffectivePermissions({ env, request }),
		env.APP_DB.prepare(`SELECT ${roomColumns()}
		 FROM chat_rooms r WHERE org_id=? AND id=? AND deleted_at IS NULL`)
			.bind(userId, orgId, roomId)
			.first<RoomRow>(),
		requireChatEnabled(env.APP_DB, request),
	])
	for (const needed of typeof permission === 'string'
		? [permission]
		: permission) {
		if (needed === 'chat:read') continue
		const decision = checkPermission(access, needed, resource)
		if (!decision.allowed) throw decision.error
	}
	const room = row && roomSummary(request, access, row)
	if (!row || !room)
		throw new McpCallerError(
			'Chat room unavailable. Check the workspace and your room grant.',
		)
	const cause = chatCause(ctx)
	return {
		orgId,
		userId,
		room,
		actor: await chatActor(request, access, roomId, cause?.packageId),
		directUserIds: participants(row),
		...cause,
	}
}

async function canContinuePolling(
	env: Env,
	session: ChatSession,
	userId: PersonId,
) {
	const { credential } = session.request
	if (credential.kind === 'session') return Boolean(session.sessionId)
	if (credential.kind === 'mcp-oauth' || credential.kind === 'cli') {
		if (!credential.id || !session.oauthGrantId) return false
		return oauthGrantExists(env, userId, session.oauthGrantId)
	}
	if (credential.kind !== 'api-token' || !credential.id) return false
	const token = await getApiTokenRecord({
		db: env.APP_DB,
		userId,
		tokenId: credential.id,
	})
	return Boolean(
		token &&
		getApiTokenStatus(token) === 'active' &&
		getApiTokenIssuedAtMs(token) <= session.issuedAt &&
		(token.profile_id ?? null) === (credential.profileId ?? null),
	)
}

/** Recheck current room access and the opening credential before delivery. */
export function canReceiveChat(
	env: Env,
	session: ChatSession,
	roomId: string,
	required: ReadonlyArray<ChatRoomPermission> = [],
) {
	return runOnD1Primary(() => checkDelivery(env, session, roomId, required))
}

async function checkDelivery(
	env: Env,
	session: ChatSession,
	roomId: string,
	required: ReadonlyArray<ChatRoomPermission>,
) {
	const { request, issuedAt, expiresAt } = session
	if (
		!request.actor ||
		!Number.isFinite(issuedAt) ||
		issuedAt <= 0 ||
		!Number.isFinite(expiresAt) ||
		expiresAt <= Date.now()
	)
		return false
	const { userId } = request.actor
	const { credential } = request
	const oauth = credential.kind === 'mcp-oauth' || credential.kind === 'cli'
	// Older sockets have no visit ID. Any account change in that sign-in
	// requires them to reconnect so we can identify the current visit.
	const [binding, person, valid, enabled] = await Promise.all([
		loadLiveOrgBindingForOrg(env.APP_DB, userId, request.org.id),
		env.APP_DB.prepare(`SELECT u.password_changed_at FROM users u
			JOIN chat_rooms r ON r.org_id=? AND r.id=? AND r.deleted_at IS NULL
			WHERE u.stable_user_id=? AND u.deleted_at IS NULL AND u.suspended_at IS NULL AND u.deleting_at IS NULL
			AND (r.kind='room' OR u.stable_user_id=r.created_by OR u.stable_user_id=r.direct_user_id)
			AND NOT EXISTS (
				SELECT 1 FROM revoked_auth_sessions s WHERE s.person_id=u.stable_user_id
				AND s.session_id IN (?, 'activation:' || ?)
				AND (s.requires_visit_check=0 OR ? IS NULL)
			)
			AND NOT EXISTS (SELECT 1 FROM user_mcp_oauth_clients c WHERE c.client_id=? AND c.revoked_at IS NOT NULL)`)
			.bind(
				request.org.id,
				roomId,
				userId,
				session.sessionId ?? null,
				session.activationId ?? session.sessionId ?? null,
				session.activationId ?? null,
				oauth ? credential.id : null,
			)
			.first<{ password_changed_at: string | null }>(),
		canContinuePolling(env, session, userId),
		chatEnabled(env.APP_DB, request),
	])
	if (
		!enabled ||
		!valid ||
		!binding ||
		!person ||
		isCredentialInvalidatedByStoredPasswordChange({
			issuedAtMs: issuedAt,
			storedPasswordChangedAt: person.password_changed_at,
		})
	)
		return false
	const access = await computeEffectivePermissions({
		env,
		request: {
			...request,
			membership: binding.role ? { role: binding.role } : null,
		},
	})
	const resource = chatResource(request.org.id, roomId)
	return (
		checkPermission(access, 'chat:read', resource).allowed &&
		required.every(
			(permission) => checkPermission(access, permission, resource).allowed,
		)
	)
}
