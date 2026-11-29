import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { loadLandingHeroVideos } from '#app/landing-hero-videos.ts'
import { listDocWatchEmbeds } from '#universal/doc-youtube.ts'
import { landingHeroSourcePlaylistId } from '#universal/landing-hero-copy.ts'
import {
	mergeYoutubeWatchAllowlist,
	parseYoutubePlaylistFeedXml,
	parseYoutubePlaylistIdList,
	parseYoutubeVideoIdList,
	youtubePlaylistFeedCacheSeconds,
	youtubePlaylistFeedUrl,
	youtubeWatchSampleVideoId,
} from '#universal/youtube-watch.ts'
import { withAgentYoutubeVideoIds } from '#universal/with-agents.ts'
import { listBlogPosts } from '#worker/blog/catalog.ts'
import { guides } from '#worker/guides/catalog.ts'

export const resolveYoutubeWatchAllowedVideoIds = Effect.fn(
	'youtube-watch-allowlist.resolveYoutubeWatchAllowedVideoIds',
)(function* (input: {
	env: Env
	cache?: Cache
	/**
	 * Playlist Atom fetch plus the homepage hero chooser ids. Default true
	 * for thumbs and `?youtubeId=` SSR. Plain documents skip both: env extras
	 * and the sample id still allow Watch CTAs.
	 */
	loadPlaylists?: boolean
}): Effect.fn.Return<Array<string>, unknown> {
	const playlistIds = parseYoutubePlaylistIdList(
		input.env.YOUTUBE_ALLOWED_PLAYLIST_IDS,
	)
	const extraVideoIds = parseYoutubeVideoIdList(
		input.env.YOUTUBE_ALLOWED_VIDEO_IDS,
	)
	const loadPlaylists = input.loadPlaylists !== false
	const [playlistVideoIds, heroVideos] = yield* Effect.all(
		[
			loadPlaylists
				? loadPlaylistVideoIds({
						playlistIds,
						cache: input.cache ?? readDefaultCache(),
					})
				: Effect.succeed([]),
			loadPlaylists
				? legacy('landing-hero-videos.loadLandingHeroVideos', () =>
						loadLandingHeroVideos({
							env: input.env,
							playlistId: landingHeroSourcePlaylistId,
						}),
					)
				: Effect.succeed([]),
		],
		{ concurrency: 'unbounded' },
	)
	return mergeYoutubeWatchAllowlist({
		playlistVideoIds,
		extraVideoIds: [
			...extraVideoIds,
			youtubeWatchSampleVideoId,
			...bundledDocWatchVideoIds(),
			...withAgentYoutubeVideoIds(),
			...heroVideos.map((video) => video.videoId),
		],
		hrefs: [],
	})
})

/**
 * Video ids from first-party `> [!WATCH]` blocks in guides and blog posts.
 * Unlisted films are often missing from the public playlist Atom feed, and
 * the thumb proxy 404s without an allowlist hit.
 */
export function bundledDocWatchVideoIds(): Array<string> {
	const ids: Array<string> = []
	for (const { body } of [...guides, ...listBlogPosts()]) {
		for (const embed of listDocWatchEmbeds(body)) {
			ids.push(embed.videoId)
		}
	}
	return ids
}

export const loadPlaylistVideoIds = Effect.fn(
	'youtube-watch-allowlist.loadPlaylistVideoIds',
)(function* (input: {
	playlistIds: ReadonlyArray<string>
	cache?: Cache
}): Effect.fn.Return<Array<string>, unknown> {
	if (input.playlistIds.length === 0) return []
	const nested = yield* Effect.forEach(
		input.playlistIds,
		(playlistId) =>
			loadOnePlaylistVideoIds({
				playlistId,
				cache: input.cache,
			}),
		{ concurrency: 'unbounded' },
	)
	return nested.flat()
})

const loadOnePlaylistVideoIds = Effect.fn(
	'youtube-watch-allowlist.loadOnePlaylistVideoIds',
)(function* (input: {
	playlistId: string
	cache?: Cache
}): Effect.fn.Return<Array<string>, unknown> {
	const cacheRequest = new Request(
		`https://kody.codes/__cache/youtube-playlist/${input.playlistId}`,
	)
	if (input.cache) {
		const cached = yield* outbound(
			'youtube-watch-allowlist.loadOnePlaylistVideoIds.match',
			() => input.cache!.match(cacheRequest),
			{ timeout: '30 seconds' },
		)
			.pipe(Effect.mapError(outboundCause))
			.pipe(Effect.catch(() => Effect.succeed(undefined)))
		if (cached) {
			const xml = yield* outbound(
				'youtube-watch-allowlist.loadOnePlaylistVideoIds.text',
				() => cached.text(),
				{ timeout: '30 seconds' },
			).pipe(Effect.mapError(outboundCause))
			return parseYoutubePlaylistFeedXml(xml)
		}
	}

	return yield* Effect.gen(function* () {
		// workerd's `fetch` is not a bound function; call the global.
		const response = yield* outbound(
			'youtube-watch-allowlist.loadOnePlaylistVideoIds.fetch',
			(signal) => fetch(youtubePlaylistFeedUrl(input.playlistId), { signal }),
			{ timeout: 2_500 },
		).pipe(Effect.mapError(outboundCause))
		if (!response.ok) return []
		const xml = yield* outbound(
			'youtube-watch-allowlist.loadOnePlaylistVideoIds.text',
			() => response.text(),
			{ timeout: '30 seconds' },
		).pipe(Effect.mapError(outboundCause))
		if (input.cache) {
			yield* outbound(
				'youtube-watch-allowlist.loadOnePlaylistVideoIds.put',
				() =>
					input.cache!.put(
						cacheRequest,
						new Response(xml, {
							headers: {
								'Cache-Control': `public, max-age=${String(youtubePlaylistFeedCacheSeconds)}`,
								'Content-Type': 'application/atom+xml',
							},
						}),
					),
				{ timeout: '30 seconds' },
			)
				.pipe(Effect.mapError(outboundCause))
				.pipe(Effect.catch(() => Effect.succeed(undefined)))
		}
		return parseYoutubePlaylistFeedXml(xml)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				return []
			}),
		),
	)
})

function readDefaultCache(): Cache | undefined {
	return Result.match(
		Result.try(() => {
			if (typeof caches === 'undefined') return undefined
			const store = caches as CacheStorage & { default?: Cache }
			return store.default
		}),
		{
			onSuccess: (value) => value,
			onFailure: () => {
				return undefined
			},
		},
	)
}
