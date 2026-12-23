import { expect, test } from 'vitest'
import {
	collectYoutubeVideoIdsFromHrefs,
	mergeYoutubeWatchAllowlist,
	parseYoutubePlaylistIdList,
	parseYoutubeVideoId,
	parseYoutubeVideoIdList,
	parseYoutubeWatchSearch,
	stripYoutubeWatchSearch,
	youtubeNocookieEmbedUrl,
	youtubeStartSeconds,
	youtubeThumbPath,
	youtubeWatchHref,
} from './youtube-watch.ts'

const videoId = 'QA0xYMAMjEg'

test('only validated share times reach the privacy-enhanced player', () => {
	const base = 'https://youtu.be/' + videoId
	for (const suffix of ['?t=90', '?t=90s', '?start=90', '#t=1m30s']) {
		const startSeconds = youtubeStartSeconds(base + suffix)
		expect(startSeconds).toBe(90)
		const url = new URL(youtubeNocookieEmbedUrl(videoId, { startSeconds }))
		expect(url.searchParams.get('start')).toBe('90')
	}
	expect(youtubeStartSeconds(base + '?t=1h2m3s')).toBe(3723)
	for (const suffix of [
		'?t=0',
		'?t=-3',
		'?start=0.5',
		'?t=10%26list=abc',
		'?t=7seconds',
		'?t=1e9',
		'#t=',
		'?t=99999999999999',
	]) {
		expect(youtubeStartSeconds(base + suffix)).toBeUndefined()
	}
	for (const startSeconds of [0, -1, 1.5, NaN, Infinity]) {
		expect(youtubeNocookieEmbedUrl(videoId, { startSeconds })).not.toContain(
			'start=',
		)
	}
})

test('parseYoutubeVideoId accepts watch, short, embed, thumb, and raw ids and ignores non-YouTube hosts', () => {
	const accepted = [
		videoId,
		`https://www.youtube.com/watch?v=${videoId}&list=PLV5CVI1eNcJhP4nrJt85L7PxHjebFpDfY`,
		`https://youtu.be/${videoId}`,
		`https://www.youtube.com/embed/${videoId}`,
		`https://www.youtube-nocookie.com/embed/${videoId}?rel=0`,
		`https://www.youtube.com/shorts/${videoId}`,
		`/?youtubeId=${videoId}`,
		`/blog?youtubeId=${videoId}`,
		youtubeThumbPath(videoId),
		`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
	]
	expect(
		accepted.filter((input) => parseYoutubeVideoId(input) !== videoId),
	).toEqual([])
	const rejected = [
		'https://example.com/watch?v=nope',
		'not-a-video-id',
		`https://example.test/?video=${videoId}`,
		`https://example.test/?youtubeId=${videoId}`,
		`https://notyoutube.com/watch?v=${videoId}`,
		`https://kody.codes/?youtubeId=${videoId}`,
		`/?video=${videoId}`,
	]
	expect(
		rejected.filter((input) => parseYoutubeVideoId(input) !== null),
	).toEqual([])
})

test('watch search helpers read and strip only the youtubeId param', () => {
	expect(parseYoutubeWatchSearch(`?youtubeId=${videoId}&utm=1`)).toBe(videoId)
	expect(parseYoutubeWatchSearch('?utm=1')).toBeNull()
	expect(parseYoutubeWatchSearch(`?video=${videoId}`)).toBeNull()
	expect(stripYoutubeWatchSearch('/', `?youtubeId=${videoId}&utm=1`)).toBe(
		'/?utm=1',
	)
	expect(stripYoutubeWatchSearch('/blog', `?youtubeId=${videoId}`)).toBe(
		'/blog',
	)
})

test('playlist and extra-id lists ignore junk and treat none as empty', () => {
	expect(parseYoutubePlaylistIdList(undefined)).toEqual([])
	expect(parseYoutubePlaylistIdList('none')).toEqual([])
	expect(
		parseYoutubePlaylistIdList(
			'PLV5CVI1eNcJhP4nrJt85L7PxHjebFpDfY, not-a-list, PLV5CVI1eNcJhP4nrJt85L7PxHjebFpDfY',
		),
	).toEqual(['PLV5CVI1eNcJhP4nrJt85L7PxHjebFpDfY'])
	expect(parseYoutubeVideoIdList(`${videoId}, nope, ${videoId}`)).toEqual([
		videoId,
	])
})

test('allowlist merge includes playlist, extra ids, and YouTube hrefs', () => {
	expect(
		mergeYoutubeWatchAllowlist({
			playlistVideoIds: [videoId],
			extraVideoIds: ['dQw4w9wgvcQ'],
			hrefs: [
				youtubeWatchHref('oHg5SJYRHA0'),
				`https://youtu.be/${videoId}`,
				null,
			],
		}),
	).toEqual([videoId, 'dQw4w9wgvcQ', 'oHg5SJYRHA0'])
	expect(
		collectYoutubeVideoIdsFromHrefs([youtubeThumbPath(videoId), '/pricing']),
	).toEqual([videoId])
})
