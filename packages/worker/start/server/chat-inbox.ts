import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { inboxPreviewLimit } from '#universal/chat-order.ts'
import { routes } from '#universal/routes.ts'

export const loadChatInboxPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			order: z.array(z.string().max(64)).max(inboxPreviewLimit).default([]),
		}),
	)
	.handler(async ({ data }) => {
		const [{ loadPersonalCollection }, { loadChatInbox }] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/chat/person-inbox.ts'),
		])
		const { bindings, user, request } = await loadPersonalCollection(
			routes.accountChat.href(),
		)
		return loadChatInbox({ env: bindings, user, request }, data.order)
	})

// Resolve opaque change IDs inside the authenticated person's hub. The IDs
// confer no read permission. Use the same checks as opening the room.
export const readInboxChanges = createServerFn({ method: 'POST' })
	.validator(
		z.object({ person: z.string(), ids: z.array(z.uuid()).min(1).max(32) }),
	)
	.handler(async ({ data }) => {
		const { withWebsiteRead } = await import('./mutation-context.ts')
		return withWebsiteRead({}, async (context) => {
			const { env, user } = context
			if (user.mcpUser.userId !== data.person) return null
			const hub = env.DESKTOP_ALERTS.getByName(user.mcpUser.userId)
			const changes = await Promise.all(
				data.ids.map((id) => hub.changedRoom(id)),
			)
			const rooms = new Map<string, NonNullable<(typeof changes)[number]>>()
			for (const change of changes) {
				if (!change) return null
				rooms.set(change.roomId, change)
			}
			const { loadLiveOrgBindingForOrg } = await import('#worker/orgs/repo.ts')
			const { websiteCapabilityContext } =
				await import('#app/website-capability.ts')
			const { chatAccess } = await import('../../src/chat/access.ts')
			const { chatRoomRpc } = await import('../../src/chat/room-client.ts')
			const { mapWithConcurrency } = await import('#worker/concurrency.ts')
			const { runOnD1Primary } = await import('#worker/d1-replica-reads.ts')
			return runOnD1Primary(() =>
				mapWithConcurrency(
					[...rooms.values()],
					4,
					async ({ orgId, roomId }) => {
						const orgBinding = await loadLiveOrgBindingForOrg(
							env.APP_DB,
							user.mcpUser.userId,
							orgId,
						)
						if (!orgBinding) return null
						const viewer = await chatAccess(
							websiteCapabilityContext({ ...context, orgBinding }),
							roomId,
						)
						const glance = await chatRoomRpc(env, orgId, roomId).glance(viewer)
						return glance.inboxRevision === undefined
							? null
							: { ...viewer.room, ...glance }
					},
				),
			)
		})
	})
