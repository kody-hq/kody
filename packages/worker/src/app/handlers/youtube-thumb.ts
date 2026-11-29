// effect-edge: framework callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	isYoutubeVideoId,
	youtubeThumbnailSourceUrls,
} from '#universal/youtube-watch.ts'
import { resolveYoutubeWatchAllowedVideoIds } from '#app/youtube-watch-allowlist.ts'

const thumbCacheControl = 'public, max-age=86400, stale-while-revalidate=604800'

export function createYoutubeThumbHandler(env: Env) {
	return ({
		params,
		request,
	}: {
		params: { videoId: string }
		request: Request
	}) =>
		runEdge(
			Effect.gen(function* () {
				if (request.method !== 'GET' && request.method !== 'HEAD') {
					return new Response('Method not allowed', { status: 405 as const })
				}
				const videoId = params.videoId
				if (!isYoutubeVideoId(videoId)) {
					return notFound()
				}
				const allowed = yield* legacy(
					'youtube-thumb.createYoutubeThumbHandler.resolveYoutubeWatchAllowedVideoIds',
					() => resolveYoutubeWatchAllowedVideoIds({ env }),
				)
				if (!allowed.includes(videoId)) {
					return notFound()
				}

				return yield* Effect.gen(function* () {
					const upstream = yield* fetchFirstYoutubeThumbnail(videoId)
					if (!upstream) return notFound()
					const bytes = yield* outbound(
						'youtube-thumb.createYoutubeThumbHandler.arrayBuffer',
						() => upstream.arrayBuffer(),
						{ timeout: 5_000 },
					).pipe(Effect.mapError(outboundCause))
					const contentType =
						upstream.headers.get('Content-Type') ?? 'image/jpeg'
					return new Response(request.method === 'HEAD' ? null : bytes, {
						headers: {
							'Cache-Control': thumbCacheControl,
							'Content-Length': String(bytes.byteLength),
							'Content-Type': contentType,
							'X-Content-Type-Options': 'nosniff',
						},
					})
				}).pipe(
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							if (Cause.hasInterrupts(cause))
								return yield* Effect.failCause(cause)
							return notFound()
						}),
					),
				)
			}),
		)
}

const fetchFirstYoutubeThumbnail = Effect.fn(
	'youtube-thumb.fetchFirstYoutubeThumbnail',
)(function* (videoId: string): Effect.fn.Return<Response | null, unknown> {
	const deadline = (yield* Clock.currentTimeMillis) + 2_500
	for (const url of youtubeThumbnailSourceUrls(videoId)) {
		const remaining = deadline - (yield* Clock.currentTimeMillis)
		if (remaining <= 0) return null
		const upstream = yield* outbound(
			'youtube-thumb.fetchFirstYoutubeThumbnail.fetch',
			(signal) => fetch(url, { signal }),
			{ timeout: remaining },
		).pipe(Effect.mapError(outboundCause))
		if (upstream.ok) return upstream
	}
	return null
})

function notFound() {
	return new Response('Not found', {
		status: 404,
		headers: {
			'Cache-Control': 'no-store',
			'X-Content-Type-Options': 'nosniff',
		},
	})
}
