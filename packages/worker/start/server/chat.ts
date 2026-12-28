import { createServerFn } from '@tanstack/react-start'
import { notFound } from '@tanstack/react-router'
import { z } from 'zod'
import { workspaceBadgeLimit } from '#universal/chat-order.ts'
import { maxChatPreviews } from '#universal/chat-links.ts'
import { chatFocus, chatRoomInput } from '#universal/chat-protocol.ts'
import {
	chatActionSchema,
	legacyChatEvent,
	chatReadInput,
	chatStreamReadInput,
	type ChatAction,
	type ChatActionResult,
} from '#universal/kody-chat.ts'
import { routes } from '#universal/routes.ts'

const orgSlug = z.string().regex(/^[a-zA-Z0-9_-]+$/)

const operations = {
	create: 'chatCreate',
	invite: 'chatInvite',
	join: 'chatJoin',
	send: 'chatSend',
	edit: 'chatEdit',
	react: 'chatReact',
	answer: 'chatAnswer',
	control: 'chatControl',
	subscribe: 'chatSubscribe',
	seen: 'chatSeen',
	activity: 'chatActivity',
	upload: 'chatUpload',
	stream: 'chatStream',
	delete: 'chatDelete',
} satisfies Record<ChatAction['type'], string>

export const chatAction = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, action: chatActionSchema }))
	.handler(async ({ data }): Promise<ChatActionResult> => {
		const [
			{ withWebsiteMutation },
			{ callCapabilityAsWebsite },
			{ chatDomain, editChatMessage },
			{ isMcpCallerError },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/mcp/capabilities/chat/domain.ts'),
			import('../../src/errors/caller-error.ts'),
		])
		const { type, ...args } = data.action
		const operation = operations[type]
		const capability =
			type === 'edit'
				? editChatMessage
				: chatDomain.capabilities.find((c) => c.name === operation)
		if (!capability) throw new Error(`Missing capability ${operation}`)
		try {
			return await withWebsiteMutation(
				{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
				async (context) =>
					(await callCapabilityAsWebsite(
						context,
						capability,
						args,
					)) as ChatActionResult,
			)
		} catch (error) {
			if (error instanceof Error && isMcpCallerError(error))
				return { error: error.message }
			throw error
		}
	})

export const readChat = createServerFn({ method: 'GET' })
	.validator(
		chatReadInput
			.omit({ presence: true })
			.extend({ orgSlug, supportsEdits: z.boolean().optional() }),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteRead },
			{ websiteCapabilityContext },
			chat,
			{ chatBrowserSession },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/chat/service.ts'),
			import('../../src/chat/browser-session.ts'),
		])
		return withWebsiteRead(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			async (context) => {
				const { supportsEdits, ...input } = data
				const page = await chat.readChat(
					websiteCapabilityContext(context),
					{
						...input,
						transcript: true,
					},
					data.wait_ms
						? await chatBrowserSession(context.request, context.user.request)
						: undefined,
				)
				return supportsEdits
					? page
					: { ...page, events: page.events.map(legacyChatEvent) }
			},
		)
	})

export const readChatLinkPreview = createServerFn({ method: 'POST' })
	.validator(
		chatRoomInput.extend({
			orgSlug,
			sequence: z.int().positive().lt(Number.MAX_SAFE_INTEGER),
			slot: z.int().min(0).lt(maxChatPreviews),
			revision: z.int().nonnegative().optional(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteRead },
			{ websiteCapabilityContext },
			{ readMessagePreview },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/chat/message-preview.ts'),
		])
		return withWebsiteRead(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			(context) =>
				readMessagePreview(
					websiteCapabilityContext(context),
					context.user.mcpUser.userId,
					data,
				),
		)
	})

export const readChatStreamPart = createServerFn({ method: 'GET' })
	.validator(
		chatStreamReadInput
			.pick({ room_id: true, stream_id: true, from: true })
			.extend({ orgSlug }),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteRead },
			{ websiteCapabilityContext },
			{ readChatStream },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/chat/service.ts'),
		])
		const { orgSlug, ...input } = data
		return withWebsiteRead(
			{ scope: { orgSlug, requireMembership: false } },
			async (context) => {
				const page = await readChatStream(websiteCapabilityContext(context), {
					...input,
					limit: 1,
				})
				return page.parts[0] ?? null
			},
		)
	})

export const listChat = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug,
			order: z.array(z.string().max(64)).max(workspaceBadgeLimit).default([]),
		}),
	)
	.handler(async ({ data }) => {
		const [{ withWebsiteRead }, { websiteCapabilityContext }, chat] =
			await Promise.all([
				import('./mutation-context.ts'),
				import('../../src/app/website-capability.ts'),
				import('../../src/chat/service.ts'),
			])
		return withWebsiteRead(
			{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
			(context) =>
				chat.listChat(websiteCapabilityContext(context), true, data.order),
		)
	})

export const loadChatPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug,
			roomId: chatRoomInput.shape.room_id.optional(),
			focus: chatFocus.optional(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ loadScopedCollection },
			{ websiteCapabilityContext },
			chat,
			{ isMcpCallerError },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/website-capability.ts'),
			import('../../src/chat/service.ts'),
			import('../../src/errors/caller-error.ts'),
		])
		const { orgSlug, roomId, focus } = data
		const params = new URLSearchParams()
		if (roomId) params.set('room', roomId)
		if (roomId && focus) params.set('focus', focus)
		const {
			bindings: env,
			user,
			request,
		} = await loadScopedCollection({
			orgSlug,
			section: 'chat',
			returnTo: routes.orgChat.href({ orgSlug }) + (roomId ? '?' + params : ''),
		})
		const ctx = websiteCapabilityContext({ env, user, request })
		try {
			return await chat.loadChatWorkspace(ctx, roomId)
		} catch (error) {
			if (isMcpCallerError(error)) throw notFound()
			throw error
		}
	})
