import {
	accessGrantCapability,
	accessRevokeCapability,
} from '#mcp/capabilities/access/access-grants.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import type { ChatSettingsChange } from '#universal/chat-sections.ts'
import { PermissionDeniedError } from '#universal/permission-denied.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { bumpAccessEpochStatement } from '#worker/authorization/access-compile.ts'
import {
	checkPermission,
	computeEffectivePermissions,
	invalidateRequestPermissions,
} from '#worker/authorization/authorize.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { getGrantById, listGrants } from '#worker/orgs/access-writes.ts'
import { findMemberRole } from '#worker/orgs/creator-access.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import {
	orgAuditWriterFromCaller,
	runAppDbBatchWithOrgAudit,
	type OrgAuditOutboxEvent,
} from '#worker/orgs/org-audit.ts'
import { listTeams } from '#worker/orgs/org-teams-list.ts'
import { listResourceCollaborators } from '#worker/orgs/package-collaborators.ts'
import { chatAccess, requireActor } from './access.ts'
import { chatPerson, finishRoomCreation } from './directory.ts'
import { requireChatEnabled } from './feature.ts'
import { canOrganizeChat, isChatSettingsSession } from './sections.ts'

const conflict = 'These settings changed. Refresh the room list and try again.'

async function authorizeSettings(ctx: CapabilityContext, roomId?: string) {
	const { env, callerContext } = ctx
	const request = requireMcpRequest(callerContext)
	const { userId } = requireActor(request)
	const orgId = request.org.id
	const db = env.APP_DB
	if (!isChatSettingsSession(request))
		throw new McpCallerError(
			'Use your signed-in account to manage chat settings.',
		)
	const [access, viewer] = await Promise.all([
		computeEffectivePermissions({ env, request }),
		roomId
			? chatAccess(ctx, roomId, 'chat:manage_access')
			: requireChatEnabled(db, request),
	])
	if (viewer && viewer.room.kind !== 'room')
		throw new McpCallerError('Only room managers can edit shared rooms.')
	if (!roomId && !canOrganizeChat(request, access))
		throw new PermissionDeniedError(
			'Only workspace owners and admins can organize sections.',
		)
	return { request, orgId, db, userId, access }
}

export async function readChatPermissions(
	ctx: CapabilityContext,
	roomId?: string,
) {
	const { db, orgId, userId, access } = await authorizeSettings(ctx, roomId)
	const [personal, people, teams] = await Promise.all([
		isPersonalOrg(db, orgId),
		roomId
			? listResourceCollaborators({
					db,
					orgId,
					resourceType: 'chat',
					resourceId: roomId,
				})
			: null,
		roomId ? [] : listTeams(db, orgId),
	])
	const members = checkPermission(access, 'member:read').allowed
	const canSeeTeams = checkPermission(access, 'team:read').allowed
	// A room grant alone must never open the workspace roster.
	return {
		everyone:
			!personal && members && (!people || Boolean(people.options.everyone)),
		teams: canSeeTeams
			? (people?.options.teams ?? teams).map(
					({ id, name, slug, memberCount }) => ({
						id,
						name,
						slug,
						memberCount,
					}),
				)
			: [],
		members: members ? (people?.options.members ?? []) : [],
		grants:
			people?.collaborators.map((g) => ({
				grantId: g.grantId,
				label: g.label,
				preset: g.preset,
				permissions: g.permissions,
				expiresAt: g.expiresAt ?? null,
				mine: g.subjectType === 'user' && g.subjectId === userId,
			})) ?? [],
	}
}

type GrantChange = Extract<ChatSettingsChange, { type: 'grant' | 'revoke' }>
async function changeRoomGrant(ctx: CapabilityContext, change: GrantChange) {
	const { orgId, db, userId, access } = await authorizeSettings(
		ctx,
		change.roomId,
	)
	const target = { db, orgId, resourceType: 'chat', resourceId: change.roomId }
	async function existing(grantId: string) {
		const grant = await getGrantById({ db, orgId, grantId })
		if (
			!grant ||
			grant.resourceType !== 'chat' ||
			grant.resourceId !== change.roomId
		)
			throw new McpCallerError('This grant is no longer on this room.')
		if (grant.subjectType === 'user' && grant.subjectId === userId)
			throw new McpCallerError('Ask another manager to change your own access.')
		return grant
	}
	if (change.type === 'revoke') {
		await existing(change.grantId)
		await accessRevokeCapability.handler({ grant_id: change.grantId }, ctx)
		return
	}
	const { subject } = change
	let expiresAt = change.expiresAt
	let subjectType: 'user' | 'team' | 'org'
	let subjectId: string
	if (subject.type === 'existing') {
		const grant = await existing(subject.grantId)
		// A settings edit isn't a new invitation. Pin the stored deadline so
		// crossing it during the write cannot restart the grant without a limit.
		if (expiresAt === undefined && grant.expiresAt) {
			if (Date.parse(grant.expiresAt) <= Date.now())
				throw new McpCallerError(
					'This grant expired. Choose a new expiration to renew access.',
				)
			expiresAt = grant.expiresAt
		}
		subjectType = grant.subjectType
		subjectId = grant.subjectId
	} else {
		subjectType = subject.type
		if (
			(subject.type === 'team' &&
				!checkPermission(access, 'team:read').allowed) ||
			(subject.type === 'org' &&
				!checkPermission(access, 'member:read').allowed)
		)
			throw new McpCallerError(
				'Workspace access is required to share with this group.',
			)
		subjectId =
			subject.type === 'user'
				? await chatPerson(db, subject.username)
				: subject.type === 'org'
					? orgId
					: subject.id
		// A stale picker must not send an invitation to a recycled username.
		if (
			subject.type === 'user' &&
			subject.memberId &&
			(!checkPermission(access, 'member:read').allowed ||
				subjectId !== subject.memberId ||
				!(await findMemberRole(db, { orgId, userId: subjectId })))
		)
			throw new McpCallerError(
				'This member changed. Reopen permissions and choose them again.',
			)
		if (subject.type === 'user' && subjectId === userId)
			throw new McpCallerError('You already have access.')
		if ((await listGrants({ ...target, subjectType, subjectId })).length)
			throw new McpCallerError(
				'That grant already exists. Edit it in the permissions list.',
			)
	}
	await accessGrantCapability.handler(
		{
			resource_type: 'chat',
			resource_id: change.roomId,
			subject_type: subjectType,
			subject_id: subjectId,
			...(typeof change.access === 'string'
				? { preset: change.access }
				: { permissions: change.access }),
			expires_at: expiresAt,
		},
		ctx,
	)
}

async function applySettings(
	ctx: CapabilityContext,
	change: ChatSettingsChange,
): Promise<{ roomId?: string }> {
	if (change.type === 'grant' || change.type === 'revoke') {
		await changeRoomGrant(ctx, change)
		return {}
	}
	const { request, orgId, db, userId, access } = await authorizeSettings(
		ctx,
		change.type === 'room' ? change.id : undefined,
	)
	async function commit(
		event: Omit<OrgAuditOutboxEvent, 'orgId'>,
		statements: Array<D1PreparedStatement>,
		permissions = false,
	) {
		if (permissions)
			statements.push(
				bumpAccessEpochStatement(db, orgId, { onlyIfPreviousChanged: true }),
			)
		const { changed } = await runAppDbBatchWithOrgAudit({
			appDb: db,
			audit: orgAuditWriterFromCaller(ctx.env, ctx.callerContext),
			statements,
			onlyIfChanged: true,
			event: { orgId, resourceType: 'chat_section', ...event },
		})
		if (!changed) throw new McpCallerError(conflict)
		if (permissions) invalidateRequestPermissions(request)
	}
	switch (change.type) {
		case 'section': {
			const { current, name, rules, invitePreset } = change
			const id = current?.id ?? crypto.randomUUID()
			if (rules.length) {
				if (await isPersonalOrg(db, orgId))
					throw new McpCallerError(
						'Use direct invitations in a personal workspace.',
					)
				const ids = rules.flatMap((rule) => (rule.teamId ? [rule.teamId] : []))
				if ((await listTeams(db, orgId, ids)).length !== ids.length)
					throw new McpCallerError('Remove the unavailable team and try again.')
			}
			const values = [name, JSON.stringify(rules), invitePreset]
			const statement = current
				? db
						.prepare(`UPDATE chat_sections
							 SET name = ?, defaults_json = ?, invite_preset = ?, revision = revision + 1
							 WHERE org_id = ? AND id = ? AND revision = ?`)
						.bind(...values, orgId, id, current.revision)
				: db
						.prepare(`INSERT INTO chat_sections(name, defaults_json, invite_preset, org_id, id, position)
							 SELECT ?, ?, ?, ?, ?, coalesce(max(position), -1) + 1
							 FROM chat_sections WHERE org_id = ? HAVING count(*) < 100`)
						.bind(...values, orgId, id, orgId)
			try {
				await commit(
					{
						action: current ? 'chat.section.updated' : 'chat.section.created',
						resourceId: id,
						details: { rules, invitePreset },
					},
					[statement],
					Boolean(current),
				)
			} catch (error) {
				if (
					String(error).includes(
						'UNIQUE constraint failed: chat_sections.org_id, chat_sections.name',
					)
				)
					throw new McpCallerError('That section name is already in use.')
				if (
					!current &&
					error instanceof McpCallerError &&
					error.message === conflict
				)
					throw new McpCallerError('A workspace can have up to 100 sections.')
				throw error
			}
			break
		}
		case 'reorder': {
			const { previous, ids } = change
			if (
				new Set(ids).size !== ids.length ||
				ids.length !== previous.length ||
				previous.some((id) => !ids.includes(id))
			)
				throw new McpCallerError('Move each section exactly once.')
			// Compare the complete order in the same statement. An older tab cannot
			// accidentally remove a newly created section or undo another admin's move.
			await commit({ action: 'chat.sections.reordered', details: { ids } }, [
				db
					.prepare(`UPDATE chat_sections
						 SET position = (SELECT key FROM json_each(?) WHERE value = chat_sections.id)
						 WHERE org_id = ? AND (
						   SELECT json_group_array(id)
						   FROM (SELECT id FROM chat_sections WHERE org_id = ? ORDER BY position, id)
						 ) = ?`)
					.bind(JSON.stringify(ids), orgId, orgId, JSON.stringify(previous)),
			])
			break
		}
		case 'removeSection': {
			const { id, revision } = change
			await commit(
				{ action: 'chat.section.deleted', resourceId: id },
				[
					db
						.prepare(
							'DELETE FROM chat_sections WHERE org_id=? AND id=? AND revision=?',
						)
						.bind(orgId, id, revision),
				],
				true,
			)
			break
		}
		case 'room': {
			const { placement, id, name, topic, revision } = change
			const moving = placement !== undefined
			if (moving && !canOrganizeChat(request, access))
				throw new McpCallerError(
					'Only workspace owners and admins can move rooms or change permission sync.',
				)
			const target = placement?.id ?? null
			await commit(
				{
					action: 'chat.settings.updated',
					resourceType: 'chat',
					resourceId: id,
					details: { placement },
				},
				[
					db
						.prepare(`UPDATE chat_rooms
							 SET name = ?, topic = ?, settings_revision = settings_revision + 1,
							     section_id = CASE WHEN ? THEN ? ELSE section_id END,
							     inherit_permissions = CASE WHEN ? THEN ? ELSE inherit_permissions END
							 WHERE org_id = ? AND id = ? AND settings_revision = ? AND kind = 'room'
							   AND deleted_at IS NULL AND (? IS NULL OR EXISTS (
							     SELECT 1 FROM chat_sections WHERE org_id = ? AND id = ? AND revision = ?
							   ))`)
						.bind(
							name,
							topic,
							Number(moving),
							target,
							Number(moving),
							Number(placement?.synced ?? false),
							orgId,
							id,
							revision,
							target,
							orgId,
							target,
							placement?.revision ?? null,
						),
				],
				moving,
			)
			break
		}
		case 'createRoom': {
			// Only a full-access human can create in a section. They need no creator
			// grant. Check the section version at insert time, before sharing history.
			const { placement, name } = change
			const id = crypto.randomUUID()
			await commit(
				{
					action: 'chat.created',
					resourceType: 'chat',
					resourceId: id,
					details: { kind: 'room', placement },
				},
				[
					db
						.prepare(`INSERT INTO chat_rooms(
							   org_id, id, name, kind, created_by, created_at, section_id,
							   inherit_permissions, settings_revision
							 )
							 SELECT org_id, ?, ?, 'room', ?, ?, id, ?, 1 FROM chat_sections
							 WHERE org_id = ? AND id = ? AND revision = ?`)
						.bind(
							id,
							name,
							userId,
							new Date().toISOString(),
							Number(placement.synced),
							orgId,
							placement.id,
							placement.revision,
						),
				],
				placement.synced,
			)
			await finishRoomCreation(
				ctx,
				{ type: 'create', name, kind: 'room' },
				{ id, created_by: userId },
			)
			return { roomId: id }
		}
	}
	return {}
}

export function changeChatSettings(
	ctx: CapabilityContext,
	change: ChatSettingsChange,
) {
	const { env, callerContext } = ctx
	const request = requireMcpRequest(callerContext)
	return withAccountWriteLease({
		db: env.APP_DB,
		env,
		ownerId: request.org.id,
		holder: 'chat:settings',
		write: () => runOnD1Primary(() => applySettings(ctx, change)),
	})
}
