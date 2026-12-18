import { expect, test } from 'vitest'
import { http, HttpResponse } from 'msw'
import { withAgentYoutubeVideoIds } from '#universal/with-agents.ts'
import { youtubeWatchSampleVideoId } from '#universal/youtube-watch.ts'
import { createMswNodeServer } from '#worker/test-support/msw-node-server.ts'
import {
	bundledDocWatchVideoIds,
	loadPlaylistVideoIds,
	resolveYoutubeWatchAllowedVideoIds,
} from './youtube-watch-allowlist.ts'

const videoId = youtubeWatchSampleVideoId
const playlistId = 'PLV5CVI1eNcJhP4nrJt85L7PxHjebFpDfY'
const youtubePlaylistFeedPath = 'https://www.youtube.com/feeds/videos.xml'

test('loadPlaylistVideoIds parses the Atom feed and caches the xml', async () => {
	const store = new Map<string, Response>()
	const cache = {
		async match(request: Request) {
			return store.get(new URL(request.url).pathname)
		},
		async put(request: Request, response: Response) {
			store.set(new URL(request.url).pathname, response)
		},
	} as unknown as Cache
	let fetches = 0
	using _server = createMswNodeServer([
		http.get(youtubePlaylistFeedPath, () => {
			fetches += 1
			return new HttpResponse(
				`<feed><entry><yt:videoId>${videoId}</yt:videoId></entry><entry><yt:videoId>abcdefghijk</yt:videoId></entry></feed>`,
			)
		}),
	])

	const first = await loadPlaylistVideoIds({
		playlistIds: [playlistId],
		cache,
	})
	const second = await loadPlaylistVideoIds({
		playlistIds: [playlistId],
		cache,
	})
	expect(first).toEqual([videoId, 'abcdefghijk'])
	expect(second).toEqual([videoId, 'abcdefghijk'])
	expect(fetches).toBe(1)
})

test('loadPlaylistVideoIds fails open when YouTube is unreachable', async () => {
	using _server = createMswNodeServer([
		http.get(youtubePlaylistFeedPath, () => HttpResponse.error()),
	])
	await expect(
		loadPlaylistVideoIds({
			playlistIds: [playlistId],
		}),
	).resolves.toEqual([])
})

test('bundledDocWatchVideoIds includes watch blocks from guides and blog posts', async () => {
	const ids = await bundledDocWatchVideoIds()
	expect(ids).toContain('YTxilTb_wuw')
	expect(ids).toContain('m8I2p3nQtR4')
})

test('resolveYoutubeWatchAllowedVideoIds skips playlist fetch when loadPlaylists is false', async () => {
	using _server = createMswNodeServer([])
	const ids = await resolveYoutubeWatchAllowedVideoIds({
		env: {
			YOUTUBE_ALLOWED_PLAYLIST_IDS: playlistId,
			YOUTUBE_ALLOWED_VIDEO_IDS: videoId,
		} as unknown as Env,
		loadPlaylists: false,
	})
	expect(ids).toContain(videoId)
	expect(ids).toEqual(expect.arrayContaining(await bundledDocWatchVideoIds()))
	expect(ids).toEqual(expect.arrayContaining(withAgentYoutubeVideoIds()))
})
