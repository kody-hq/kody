import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import type { YoutubeWatchLoaderData } from '#universal/loader-data.ts'
import { resolveYoutubeWatchAllowedVideoIds } from '#app/youtube-watch-allowlist.ts'

export const loadYoutubeWatchLoaderData = Effect.fn(
	'youtube-watch-ssr.loadYoutubeWatchLoaderData',
)(function* (input: {
	env: Env
	loadPlaylists?: boolean
}): Effect.fn.Return<YoutubeWatchLoaderData, unknown> {
	return yield* Effect.gen(function* () {
		const allowedVideoIds = yield* resolveYoutubeWatchAllowedVideoIds({
			env: input.env,
			loadPlaylists: input.loadPlaylists,
		})
		return { allowedVideoIds }
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				const error = Cause.squash(cause)
				console.error('youtube watch allowlist load failed', error)
				return { allowedVideoIds: [] }
			}),
		),
	)
})
