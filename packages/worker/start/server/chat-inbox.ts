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
