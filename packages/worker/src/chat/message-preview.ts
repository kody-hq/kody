import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { chatLinks, type ChatLinkMetadata } from '#universal/chat-links.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { checkRateLimit } from '#worker/rate-limit.ts'
import { fetchChatLinkPreview } from './link-preview.ts'
import { readChat } from './service.ts'

// Always resolve the selected link from a current, authorized history read.
// Key the cache by the selected URL's SHA-256 digest, not the raw URL or any
// message, credential or room identifier.
export async function readMessagePreview(
	ctx: Parameters<typeof readChat>[0],
	userId: string,
	{
		room_id,
		sequence,
		slot,
		revision = 0,
	}: { room_id: string; sequence: number; slot: number; revision?: number },
) {
	const { events } = await readChat(ctx, {
		room_id,
		after: sequence - 1,
		transcript: true,
		limit: 1,
	})
	const event = events[0]
	if (event?.type !== 'message' || event.sequence !== sequence) return null
	// The sequence, revision and slot identify one saved link without
	// exposing its URL in the request. Older clients only know the original.
	if ((event.revision ?? 0) !== revision) return null
	const link = chatLinks(event.text).previews[slot]
	if (!link) return null
	const key = 'https://chat-links.local/' + (await sha256Hex(link.target.url))
	let cache: Cache | undefined
	try {
		if (typeof caches !== 'undefined') {
			cache = await caches.open('kody-chat-public-metadata-v1')
			const hit = await cache.match(key)
			if (hit?.ok) return await hit.json<ChatLinkMetadata | null>()
		}
	} catch (error) {
		reportHandledError('chat-preview-cache-read', error)
	}
	const limit = await checkRateLimit(
		ctx.env.APP_DB,
		'chat-link-preview:' + userId,
		{
			maxRequests: 30,
			windowSeconds: 60,
		},
	)
	if (!limit.allowed) return null
	const metadata = await fetchChatLinkPreview(link.target, ctx.env.IMAGES)
	try {
		await cache?.put(
			key,
			Response.json(metadata, {
				headers: {
					'cache-control': metadata
						? 'public, max-age=900'
						: 'public, max-age=60',
				},
			}),
		)
	} catch (error) {
		reportHandledError('chat-preview-cache-write', error)
	}
	return metadata
}
