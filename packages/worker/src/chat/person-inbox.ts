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
import {
	checkPermission,
	computeEffectivePermissions,
} from '#worker/authorization/authorize.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import { loadOrgBindingForSlug, listOrgsForPerson } from '#worker/orgs/repo.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { chatActor, listChatRooms, requireActor } from './access.ts'
import { chatEnabled } from './feature.ts'
import { chatRoomRpc } from './room-client.ts'

// Rooms past this still appear, newest first, without a preview or a badge.
const maxGlances = 60
/** One slow room must not hold up the whole inbox. */
const glanceTimeoutMs = 4_000

/**
 * The phone app opens here: one list over every workspace, so nobody has to
 * remember which workspace a conversation lives in. Each workspace is read
 * under its own permissions, exactly as its Chat page reads it.
 */
export async function loadChatInbox(
	caller: Omit<WebsiteCapabilityCaller, 'orgBinding'>,
): Promise<ChatInboxData> {
	const { env, user } = caller
	const personId = user.mcpUser.userId
	const orgs = await listOrgsForPerson(env.APP_DB, personId)
	const workspaces = await mapWithConcurrency(orgs, 4, async (org) => {
		const orgBinding = await loadOrgBindingForSlug(
			env.APP_DB,
			personId,
			org.slug,
		)
		if (!orgBinding) return null
		const request = requireMcpRequest(
			websiteCapabilityContext({ ...caller, orgBinding }).callerContext,
		)
		if (!(await chatEnabled(env.APP_DB, request))) return null
		const access = await computeEffectivePermissions({ env, request })
		return {
			slug: org.slug,
			displayName: org.display_name ?? null,
			canCreate: checkPermission(access, 'chat:create').allowed,
			canDirect: checkPermission(access, 'chat:dm').allowed,
			request,
			access,
			rooms: await listChatRooms(env, request, access),
		}
	})
	const open = workspaces.filter((workspace) => workspace !== null)
	const listed = open
		.flatMap((workspace) =>
			workspace.rooms.map((room) => ({ room, workspace })),
		)
		.sort((a, b) => b.room.createdAt.localeCompare(a.room.createdAt))
		.map((entry, index) => ({ ...entry, glanced: index < maxGlances }))
	const rooms = await mapWithConcurrency(
		listed,
		8,
		async ({ room, workspace, glanced }): Promise<ChatInboxRoom> => {
			if (!glanced) return { ...room, latest: null }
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
				return { ...room, latest: null }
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
