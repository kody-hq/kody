import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import {
	websiteCapabilityContext,
	type WebsiteCapabilityCaller,
} from '#app/website-capability.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import {
	sortInboxRooms,
	type ChatInboxData,
	type ChatInboxRoom,
} from '#universal/chat-inbox.ts'
import { compareRooms, inboxPreviewLimit } from '#universal/chat-order.ts'
import { compileAccessForRequests } from '#worker/authorization/access-compile.ts'
import {
	checkPermission,
	computeEffectivePermissions,
} from '#worker/authorization/authorize.ts'
import { isMcpCallerError } from '#worker/errors/caller-error.ts'
import { isPermissionDeniedError } from '#universal/permission-denied.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import {
	listOrgsForPerson,
	loadOrgBindingsForSlugs,
} from '#worker/orgs/repo.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	chatActor,
	listChatRoomsForWorkspaces,
	requireActor,
} from './access.ts'
import { chatEnabledOrgs } from './feature.ts'
import { chatRoomRpc } from './room-client.ts'

/** Bound each room's glance request. */
const glanceTimeoutMs = 4_000

/**
 * The phone app opens here: one list over every workspace, so nobody has to
 * remember which workspace a conversation lives in. Each workspace is read
 * under its own permissions, exactly as its Chat page reads it.
 */
export async function loadChatInbox(
	caller: Omit<WebsiteCapabilityCaller, 'orgBinding'>,
	order: Array<string> = [],
): Promise<ChatInboxData> {
	const compare = compareRooms(order)
	const { env, user } = caller
	const personId = user.mcpUser.userId
	const orgs = await listOrgsForPerson(env.APP_DB, personId)
	if (orgs.length === 0) {
		return { enabled: false, rooms: [], workspaces: [] }
	}
	const bindings = await loadOrgBindingsForSlugs(
		env.APP_DB,
		personId,
		orgs.map((org) => org.slug),
	)
	const candidates = orgs.flatMap((org) => {
		const orgBinding = bindings.get(org.slug.trim().toLowerCase())
		if (!orgBinding) return []
		const request = requireMcpRequest(
			websiteCapabilityContext({ ...caller, orgBinding }).callerContext,
		)
		return [{ org, request }]
	})
	if (candidates.length === 0) {
		return { enabled: false, rooms: [], workspaces: [] }
	}
	const enabledOrgIds = await chatEnabledOrgs(
		env.APP_DB,
		personId,
		candidates.map(({ request }) => request.org.id),
	)
	const enabledCandidates = candidates.filter(({ request }) =>
		enabledOrgIds.has(request.org.id),
	)
	if (enabledCandidates.length === 0) {
		return { enabled: false, rooms: [], workspaces: [] }
	}
	await compileAccessForRequests({
		db: env.APP_DB,
		requests: enabledCandidates.map(({ request }) => request),
	})
	const open = await Promise.all(
		enabledCandidates.map(async ({ org, request }) => {
			const access = await computeEffectivePermissions({ env, request })
			return {
				slug: org.slug,
				displayName: org.display_name ?? null,
				canCreate: checkPermission(access, 'chat:create').allowed,
				canDirect: checkPermission(access, 'chat:dm').allowed,
				request,
				access,
			}
		}),
	)
	const roomsByOrg = await listChatRoomsForWorkspaces(env, open)
	const listed = open
		.flatMap((workspace) =>
			(roomsByOrg.get(workspace.request.org.id) ?? []).map((room) => ({
				room,
				workspace,
			})),
		)
		.sort((a, b) => compare(a.room, b.room))
		.map((entry, index) => ({ ...entry, glanced: index < inboxPreviewLimit }))
	const rooms = await mapWithConcurrency(
		listed,
		8,
		async ({ room, workspace, glanced }): Promise<ChatInboxRoom> => {
			if (!glanced) return { ...room, latest: null, previewIncomplete: true }
			const { request, access } = workspace
			const orgId = request.org.id
			try {
				const actor = await chatActor(request, access, room.id)
				const glance = await withDeadline(
					{ label: 'chat_room.glance', timeoutMs: glanceTimeoutMs },
					() =>
						chatRoomRpc(env, orgId, room.id).glance({
							orgId,
							userId: requireActor(request).userId,
							actor,
							room,
						}),
				)
				return { ...room, ...glance }
			} catch (error) {
				reportHandledError('chat-inbox-glance', error)
				if (isMcpCallerError(error) || isPermissionDeniedError(error))
					return { ...room, latest: null }
				return { ...room, latest: null, previewIncomplete: true }
			}
		},
	)
	return {
		enabled: open.length > 0,
		rooms: sortInboxRooms(rooms),
		workspaces: open.map(({ slug, displayName, canCreate, canDirect }) => ({
			slug,
			displayName,
			canCreate,
			canDirect,
		})),
	}
}
