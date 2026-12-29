import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import type { z } from 'zod'
import { chatMentions } from '@kody-internal/shared/chat-mentions.ts'
import type { ChatRoomPermission } from '@kody-internal/shared/org-permissions.ts'
import { defaultExecutionResponseLimitBytes } from '@kody-internal/shared/execution-result-limit.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import {
	workspaceBadgeRooms,
	workspaceBadgeLimit,
} from '#universal/chat-order.ts'
import { chatChunkBytes } from '#universal/chat-protocol.ts'
import type {
	ChatAction,
	ChatActionResult,
	ChatSnapshot,
	chatDownloadInput,
	chatStreamReadInput,
} from '#universal/kody-chat.ts'
import type { RoomRead } from './history.ts'
import { getApiTokenIssuedAtMs } from '#worker/api-tokens/service.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import {
	checkPermission,
	computeEffectivePermissions,
} from '#worker/authorization/authorize.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import {
	isMcpCallerError,
	McpCallerError,
} from '#worker/errors/caller-error.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	chatAccess,
	chatActor,
	chatCause,
	listChatRooms,
	requireActor,
	type ChatSession,
	type ChatViewer,
} from './access.ts'
import type { Recipients } from './commands.ts'
import {
	chatPerson,
	chatUsername,
	createChatRoom,
	inviteChatPerson,
} from './directory.ts'
import { chatTeamSlugs, resolveChatMentions } from './mentions.ts'
import { chatRoomRpc } from './room-client.ts'
import { roomActorId } from './actor-id.ts'
import { readChatLayout } from './sections.ts'
import { chatEnabled, requireChatEnabled } from './feature.ts'

export async function listChat(
	ctx: CapabilityContext,
	includeUnread = false,
	order?: Array<string>,
) {
	const { env, callerContext } = ctx
	const request = requireMcpRequest(callerContext)
	const [access] = await Promise.all([
		computeEffectivePermissions({ env, request }),
		requireChatEnabled(env.APP_DB, request),
	])
	const rooms = await listChatRooms(env, request, access)
	const layout = order
		? await readChatLayout(env.APP_DB, request, access, rooms)
		: undefined
	if (includeUnread) {
		const { userId } = requireActor(request)
		const orgId = request.org.id
		const cause = chatCause(ctx)
		// Only the visible part of a large directory needs live badges. Opening
		// any room always returns its full current count and preference.
		const targets = order
			? workspaceBadgeRooms(rooms, order, layout)
			: rooms.slice(0, workspaceBadgeLimit)
		await mapWithConcurrency(targets, 6, async (room) => {
			const actor = await chatActor(request, access, room.id, cause?.packageId)
			try {
				room.unreadCount = await withDeadline(
					{ label: 'chat_room.unread', timeoutMs: outboundTimeoutMs.http },
					() =>
						chatRoomRpc(env, orgId, room.id).unread({
							orgId,
							userId,
							actor,
							room,
						}),
				)
			} catch (error) {
				reportHandledError('chat-directory-unread', error)
			}
		})
	}
	return { rooms, ...(layout ? { layout } : {}) }
}

/** The directory has already filtered the selected room by grant, profile,
 * workspace and DM pair. The initial website snapshot can reuse that decision
 * for a passive read in the same request. */
export async function loadChatWorkspace(
	ctx: CapabilityContext,
	roomId?: string,
) {
	const request = requireMcpRequest(ctx.callerContext)
	const { userId } = requireActor(request)
	const [access, enabled] = await Promise.all([
		computeEffectivePermissions({ env: ctx.env, request }),
		chatEnabled(ctx.env.APP_DB, request),
	])
	if (!enabled)
		return {
			enabled: false as const,
			rooms: [],
			canCreate: false,
			canDirect: false,
			snapshot: null,
		}
	const canCreate = checkPermission(access, 'chat:create').allowed
	const canDirect = checkPermission(access, 'chat:dm').allowed
	const rooms = await listChatRooms(ctx.env, request, access)
	const layout = await readChatLayout(ctx.env.APP_DB, request, access, rooms)
	if (!roomId)
		return {
			enabled: true as const,
			layout,
			rooms,
			canCreate,
			canDirect,
			snapshot: null,
		}
	const room = rooms.find((item) => item.id === roomId)
	if (!room) throw new McpCallerError('Chat room unavailable.')
	const viewer: ChatViewer = {
		orgId: request.org.id,
		userId,
		room,
		actor: await chatActor(request, access, roomId),
	}
	const snapshot = await readRoom(ctx, viewer, {
		room_id: roomId,
		transcript: true,
	})
	return {
		enabled: true as const,
		rooms,
		layout,
		canCreate,
		canDirect,
		snapshot,
	}
}

export async function readChat(
	ctx: CapabilityContext,
	input: RoomRead,
	browser?: ChatSession,
) {
	const viewer = await chatAccess(ctx, input.room_id)
	return readRoom(ctx, viewer, input, browser)
}

// Only hold a request open when the original credential can be checked at
// delivery time. Other callers can still read a current snapshot.
function sessionProof(
	ctx: CapabilityContext,
	waitMs: number,
	browser?: ChatSession,
): ChatSession | undefined {
	const request = requireMcpRequest(ctx.callerContext)
	const { credential } = request
	if (credential.kind === 'session') {
		if (
			browser?.sessionId &&
			browser.request.actor?.userId === request.actor?.userId
		)
			return { ...browser, request }
		return undefined
	}
	const grant = ctx.callerContext.liveOAuthGrant
	if (credential.kind === 'cli' || credential.kind === 'mcp-oauth') {
		if (
			!grant?.id ||
			grant.userId !== request.actor?.userId ||
			grant.clientId !== credential.id
		)
			return undefined
		return {
			request,
			issuedAt: grant.issuedAt,
			expiresAt: grant.expiresAt,
			oauthGrantId: grant.id,
		}
	}
	if (credential.kind !== 'api-token' || !credential.id) return undefined
	return {
		request,
		issuedAt:
			ctx.openApiPrincipal?.kind === 'token'
				? getApiTokenIssuedAtMs(ctx.openApiPrincipal.token)
				: Date.now(),
		expiresAt: Date.now() + waitMs + 30_000,
	}
}

async function readRoom(
	ctx: CapabilityContext,
	viewer: ChatViewer,
	input: RoomRead,
	browser?: ChatSession,
) {
	const request = requireMcpRequest(ctx.callerContext)
	const room = chatRoomRpc(ctx.env, viewer.orgId, viewer.room.id)
	const proof = input.wait_ms
		? sessionProof(ctx, input.wait_ms, browser)
		: undefined
	const [snapshot, teamSlugs] = await Promise.all([
		withDeadline(
			{
				label: 'chat_room.read',
				timeoutMs: outboundTimeoutMs.http + (input.wait_ms ?? 0),
			},
			() => room.read(viewer, input, proof),
		),
		viewer.room.kind === 'room' &&
		viewer.room.actions.includes('mention_team') &&
		!input.wait_ms &&
		!input.before
			? chatTeamSlugs(ctx.env, request)
			: [],
	])
	const accountActorId =
		viewer.actor.kind === 'human'
			? viewer.actor.id
			: await roomActorId({
					orgId: viewer.orgId,
					roomId: viewer.room.id,
					userId: viewer.userId,
					source: 'website',
					id: null,
				})
	const result = { ...snapshot, teamSlugs, accountActorId }
	return ctx.openApiPrincipal?.kind === 'mcp'
		? mcpHistory(result, input.after !== undefined)
		: result
}

// The MCP api tool replaces oversized JSON with a truncation notice. Keep
// complete events in the requested direction so both resume cursors survive.
// Measure *after* hydration, which adds reactions, answers and the thread root.
function mcpHistory(snapshot: ChatSnapshot, forward: boolean) {
	const encoder = new TextEncoder()
	const size = (value: unknown) =>
		encoder.encode(JSON.stringify(value)).byteLength
	const cap = defaultExecutionResponseLimitBytes
	if (size(snapshot) <= cap) return snapshot
	const { events, ...metadata } = snapshot
	const omitted: Array<string> = []
	const result = { ...metadata, events: [] as ChatSnapshot['events'], omitted }
	const ordered = forward ? events : [...events].reverse()
	const first = ordered[0] ? size(ordered[0]) : 0
	// Only drop supplementary fields if even one event cannot fit. Keep
	// trust and the reader's identity intact, and name everything omitted.
	const extras = [
		'activeStreams',
		'threadTranscripts',
		'participants',
		'teamSlugs',
		'threadRoot',
	] as const
	const bySize = extras
		.map((key) => ({
			key,
			// Protect the newest caption until the other extras are exhausted.
			bytes: size(
				key === 'threadTranscripts' ? result[key]?.slice(0, -1) : result[key],
			),
		}))
		.sort((a, b) => b.bytes - a.bytes)
	for (const { key } of bySize) {
		if (size(result) + first <= cap) break
		if (key === 'threadTranscripts') {
			const parts = result.threadTranscripts
			if (!parts || parts.length < 2) continue
			omitted.push(key)
			let excess = size(result) + first - cap
			let start = 0
			while (excess > 0 && start < parts.length - 1)
				excess -= size(parts[start++]) + 1
			result.threadTranscripts = parts.slice(start)
			continue
		} else if (key === 'threadRoot') {
			if (!result.threadRoot) continue
			delete result.threadRoot
		} else {
			if (!result[key]?.length) continue
			result[key] = []
		}
		omitted.push(key)
	}
	if (size(result) + first > cap && result.threadTranscripts?.length) {
		result.threadTranscripts = []
		if (!omitted.includes('threadTranscripts'))
			omitted.push('threadTranscripts')
	}
	let remaining = cap - size(result)
	if (remaining < first)
		throw new McpCallerError(
			'This entry exceeds the MCP response limit. Read it with kody chat read or the HTTP API.',
		)
	for (const event of ordered) {
		remaining -= size(event) + Number(result.events.length > 0)
		if (remaining < 0) {
			result.hasMore = true
			if (forward) result.cursor = result.events.at(-1)!.sequence
			break
		}
		result.events.push(event)
	}
	if (!forward) result.events.reverse()
	return result
}

// The MCP api tool has a 100 KiB JSON limit. Leave room for base64 expansion
// and the file metadata so every successful result includes its nextOffset.
const mcpChunkBytes = 64 * 1024

export async function downloadChat(
	ctx: CapabilityContext,
	input: z.infer<typeof chatDownloadInput>,
) {
	const viewer = await chatAccess(ctx, input.room_id, 'chat:download')
	const maxLength =
		ctx.openApiPrincipal?.kind === 'mcp' ? mcpChunkBytes : chatChunkBytes
	return withDeadline(
		{ label: 'chat_room.download', timeoutMs: outboundTimeoutMs.durableObject },
		() =>
			chatRoomRpc(ctx.env, viewer.orgId, viewer.room.id).download(
				viewer,
				input.attachment_id,
				input.offset ?? 0,
				Math.min(input.length ?? maxLength, maxLength),
			),
	)
}

export async function readChatStream(
	ctx: CapabilityContext,
	input: z.infer<typeof chatStreamReadInput>,
	browser?: ChatSession,
) {
	const viewer = await chatAccess(ctx, input.room_id, 'chat:read_stream')
	const proof = input.wait_ms
		? sessionProof(ctx, input.wait_ms, browser)
		: undefined
	return withDeadline(
		{
			label: 'chat_room.stream_parts',
			timeoutMs: outboundTimeoutMs.http + (input.wait_ms ?? 0),
		},
		() =>
			chatRoomRpc(ctx.env, viewer.orgId, viewer.room.id).streamParts(
				viewer,
				input.stream_id,
				input.from ?? 0,
				input.limit ?? 50,
				input.wait_ms && proof ? { ms: input.wait_ms, proof } : false,
			),
	)
}

// The surface gate accepts alternatives. Here every required permission
// must hold on this exact room, including its profile and token limits.
function requiredPermissions(
	action: Exclude<ChatAction, { type: 'create' }>,
): Array<ChatRoomPermission> {
	switch (action.type) {
		case 'delete':
			return ['chat:delete']
		case 'invite':
			return ['chat:manage_access']
		case 'join':
			// A previously allowed bot may have to rejoin without announcing itself.
			return []
		case 'activity':
			return ['chat:presence', 'chat:activity']
		case 'subscribe':
			return action.mode === 'muted' ? [] : ['chat:subscribe']
		case 'seen':
			return []
		case 'upload':
			return ['chat:upload']
		case 'react':
			return ['chat:react']
		case 'answer':
			// The room chooses answer or approve from the original question.
			return []
		case 'stream':
			// The room also checks the stored stream type on an empty final part.
			if (action.archive) return ['chat:import', 'chat:upload']
			if (action.voice_targets) return ['chat:transcribe', 'chat:mention']
			if (action.cues) return ['chat:transcribe']
			return action.attachment_id ? ['chat:stream', 'chat:upload'] : []
		case 'edit':
		case 'send': {
			const needed: Array<ChatRoomPermission> = [
				action.thread_id ? 'chat:thread' : 'chat:write',
			]
			if (action.type === 'send' && action.attachments?.length)
				needed.push('chat:upload')
			if (action.type === 'send' && action.question)
				needed.push(
					action.question.approval ? 'chat:request_approval' : 'chat:ask',
				)
			const pins = action.type === 'send' && !!action.bot_mentions
			if (action.text?.includes('@') || pins) {
				// Authorize the text independently of the delivery batch size.
				// A question or an exact bot can change the space left in that batch.
				let mention = pins
				let team = false
				for (const token of chatMentions(action.text ?? '')) {
					if (token.team) team = true
					else mention = true
					if (mention && team) break
				}
				if (mention) needed.push('chat:mention')
				if (team) needed.push('chat:mention_team')
			}
			return needed
		}
		case 'control':
			if (action.action === 'pause') return ['chat:pause']
			if (action.action === 'trust') return ['chat:trust']
			// Only the original holder can release a pause. A person can always
			// mute, leave, withdraw trust, or stop their own agent. Controlling
			// anyone else's agent requires chat:moderate in the room.
			return []
	}
}

async function messageTargets(
	ctx: CapabilityContext,
	viewer: ChatViewer,
	action: Extract<ChatAction, { type: 'send' }>,
): Promise<Recipients> {
	const { env, callerContext } = ctx
	const request = requireMcpRequest(callerContext)
	const [mentions, questionTo] = await Promise.all([
		resolveChatMentions({
			env,
			request,
			roomId: viewer.room.id,
			text: action.text ?? '',
			botHandles: new Set(action.bot_mentions?.map((bot) => bot.handle)),
			directUserIds: viewer.directUserIds,
			questionTo: action.question?.to,
		}),
		action.question ? chatPerson(env.APP_DB, action.question.to) : undefined,
	])
	if (questionTo && !mentions.includes(questionTo))
		throw new McpCallerError(
			'Address the question to someone with access to this conversation.',
		)
	return { mentions, questionTo }
}

type Success = Exclude<ChatActionResult, { error: string }>
async function apply(
	ctx: CapabilityContext,
	action: ChatAction,
): Promise<Success> {
	if (action.type === 'create') return createChatRoom(ctx, action)
	const viewer = await chatAccess(
		ctx,
		action.room_id,
		requiredPermissions(action),
	)
	const room = chatRoomRpc(ctx.env, viewer.orgId, viewer.room.id)
	return withDeadline(
		{
			label: 'chat_room.' + action.type,
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		async () => {
			switch (action.type) {
				case 'upload':
					return room.upload(viewer, action)
				case 'invite': {
					const username = chatUsername(action.username)
					// The room orders this single-use RPC callback against stop and delete.
					// Keep the caller's authority and the standard grant writer here.
					return room.command(viewer, { ...action, username }, async () => {
						try {
							return {
								invitee: await inviteChatPerson(
									ctx,
									viewer,
									username,
									action.preset,
								),
							}
						} catch (error) {
							if (isMcpCallerError(error) && error instanceof Error)
								return { error: error.message }
							throw error
						}
					})
				}
				case 'send': {
					const question = action.question
						? { ...action.question, to: chatUsername(action.question.to) }
						: undefined
					const command = { ...action, question }
					if (action.client_id && (question || action.text?.includes('@'))) {
						return room.command(viewer, command, async () => {
							try {
								return await messageTargets(ctx, viewer, command)
							} catch (error) {
								if (isMcpCallerError(error) && error instanceof Error)
									return { error: error.message }
								throw error
							}
						})
					}
					return room.command(
						viewer,
						command,
						await messageTargets(ctx, viewer, command),
					)
				}
				default:
					return room.command(viewer, action)
			}
		},
	)
}

export async function writeChat(ctx: CapabilityContext, action: ChatAction) {
	const { env, callerContext } = ctx
	const request = requireMcpRequest(callerContext)
	return withAccountWriteLease({
		db: env.APP_DB,
		env,
		ownerId: request.org.id,
		holder: 'chat:' + action.type,
		write: () => runOnD1Primary(() => apply(ctx, action)),
	})
}
