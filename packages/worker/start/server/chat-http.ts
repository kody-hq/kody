import { getRequest } from '@tanstack/react-start/server'
import { z } from 'zod'
import { chatTranscriptType } from '#universal/kody-chat.ts'
import { chatAssetBody } from './chat-asset-body.ts'
import { parseFileRange } from '#universal/file-assets.ts'
import {
	getAuthSessionExpiresAtMs,
	readParsedAuthSession,
} from '../../src/app/auth-session.ts'
import { websiteCapabilityContext } from '../../src/app/website-capability.ts'
import { canReceiveChat, chatAccess } from '../../src/chat/access.ts'
import { chatRoomRpc } from '../../src/chat/room-client.ts'
import { withWebsiteRead } from './mutation-context.ts'

const roomScope = z.object({
	orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
	roomId: z.string().uuid(),
})
const assetScope = roomScope.extend({ attachmentId: z.string().uuid() })
const privateHeaders = {
	'Cache-Control': 'private, no-store',
	'X-Content-Type-Options': 'nosniff',
	'Referrer-Policy': 'no-referrer',
}

async function browserRoom(
	request: Request,
	{ orgSlug, roomId }: z.infer<typeof roomScope>,
) {
	return withWebsiteRead(
		{ scope: { orgSlug, requireMembership: false } },
		async (context) => {
			const [viewer, auth] = await Promise.all([
				chatAccess(websiteCapabilityContext(context), roomId),
				readParsedAuthSession(request),
			])
			if (!auth?.issuedAt) throw new Error('Session expired.')
			const session = {
				request: context.user.request,
				issuedAt: auth.issuedAt,
				expiresAt: getAuthSessionExpiresAtMs({
					rememberMe: auth.session.rememberMe,
					issuedAt: auth.issuedAt,
				}),
			}
			return {
				env: context.env,
				session,
				viewer,
				room: chatRoomRpc(context.env, viewer.orgId, roomId),
			}
		},
	)
}

export async function chatSocketHttp({
	params,
}: {
	params: z.infer<typeof roomScope>
}) {
	const request = getRequest()
	const url = new URL(request.url)
	const parsed = roomScope.safeParse(params)
	if (
		!parsed.success ||
		request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' ||
		request.headers.get('Origin') !== url.origin
	)
		return new Response('Invalid connection', { status: 403 })
	try {
		const { viewer, room, session } = await browserRoom(request, parsed.data)
		return await room.openSession(viewer, session)
	} catch {
		return new Response('Chat unavailable', {
			status: 403,
			headers: privateHeaders,
		})
	}
}

function unavailable() {
	return new Response('Attachment unavailable', {
		status: 404,
		headers: privateHeaders,
	})
}

export async function chatAssetHttp({
	params,
}: {
	params: z.infer<typeof assetScope>
}) {
	const request = getRequest()
	const parsed = assetScope.safeParse(params)
	if (!parsed.success) return unavailable()
	try {
		const { room, env, session, viewer } = await browserRoom(
			request,
			parsed.data,
		)
		const id = parsed.data.attachmentId
		const recording =
			new URL(request.url).searchParams.get('stream') === '1'
				? await room.streamParts(viewer, id, 0, 50)
				: undefined
		if (recording?.mediaType === chatTranscriptType) return unavailable()
		const live = recording && !recording.final
		const file = recording
			? {
					id,
					name: /^(audio|video)\/(webm|mp4|ogg|mpeg|wav)$/i.test(
						recording.mediaType,
					)
						? 'Recording.' + recording.mediaType.split('/')[1]
						: 'Context.bin',
					bytes: recording.bytes,
					mediaType: recording.mediaType,
				}
			: await room.info(viewer, id)
		if (!file) return unavailable()
		const range = live
			? null
			: parseFileRange(request.headers.get('Range'), file.bytes)
		const type = file.mediaType.toLowerCase()
		const inline =
			(!recording && /^image\/(?:png|jpeg|gif|webp|avif)$/.test(type)) ||
			/^(audio|video)\/[a-z0-9.+_-]+$/.test(type)
		const filename = encodeURIComponent(file.name).replaceAll("'", '%27')
		const headers = new Headers({
			...privateHeaders,
			'Accept-Ranges': live ? 'none' : 'bytes',
			'Cross-Origin-Resource-Policy': 'same-origin',
			'Content-Type': inline ? type : 'application/octet-stream',
			'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${filename}`,
		})
		if (range === false) {
			headers.set('Content-Range', `bytes */${file.bytes}`)
			return new Response(null, { status: 416, headers })
		}
		const offset = range?.offset ?? 0
		const length = range?.length ?? file.bytes
		const end = offset + length
		if (!live) headers.set('Content-Length', String(length))
		if (range)
			headers.set('Content-Range', `bytes ${offset}-${end - 1}/${file.bytes}`)
		const body =
			request.method === 'HEAD' || (!live && !length)
				? null
				: chatAssetBody({
						room,
						viewer,
						file,
						recording,
						offset,
						length,
						hasAccess: () => canReceiveChat(env, session, viewer.room.id),
					})
		return new Response(body, { status: range ? 206 : 200, headers })
	} catch {
		return unavailable()
	}
}
