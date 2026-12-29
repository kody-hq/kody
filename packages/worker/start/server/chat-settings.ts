import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { chatSettingsChange } from '#universal/chat-sections.ts'
import { chatRoomInput } from '#universal/chat-protocol.ts'
import { isPermissionDeniedError } from '#universal/permission-denied.ts'

const orgSlug = z.string().regex(/^[a-zA-Z0-9_-]+$/)

export const getChatPermissions = createServerFn({ method: 'GET' })
	.validator(
		z.object({ orgSlug, roomId: chatRoomInput.shape.room_id.optional() }),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteRead },
			{ websiteCapabilityContext },
			{ readChatPermissions },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/chat/settings.ts'),
		])
		return withWebsiteRead(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			(context) =>
				readChatPermissions(websiteCapabilityContext(context), data.roomId),
		)
	})

export const saveChatSettings = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, change: chatSettingsChange }))
	.handler(async ({ data }): Promise<{ roomId?: string; error?: string }> => {
		const [
			{ withWebsiteMutation },
			{ websiteCapabilityContext },
			{ changeChatSettings },
			{ isMcpCallerError },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/chat/settings.ts'),
			import('../../src/errors/caller-error.ts'),
		])
		try {
			return await withWebsiteMutation(
				{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
				(context) =>
					changeChatSettings(websiteCapabilityContext(context), data.change),
			)
		} catch (error) {
			// Keep denials typed so an open editor can drop its cached access.
			if (isPermissionDeniedError(error)) throw error
			if (error instanceof Error && isMcpCallerError(error))
				return { error: error.message }
			throw error
		}
	})
