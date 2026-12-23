import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { routes } from '#universal/routes.ts'

export const loadChatInboxPage = createServerFn({ method: 'GET' })
	.validator(z.object({}))
	.handler(async () => {
		const [{ loadPersonalCollection }, { loadChatInbox }] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/chat/person-inbox.ts'),
		])
		const { bindings, user, request } = await loadPersonalCollection(
			routes.accountChat.href(),
		)
		return loadChatInbox({ env: bindings, user, request })
	})
