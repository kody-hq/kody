import { expect, test } from 'vitest'
import { chatLinks, chatPreviewImageUrl } from './chat-links.ts'

test('a shared status or video only sends the public canonical ID to its provider', () => {
	const post = 'https://x.com/RoomReader/status/1234567890?a=abc&s=19'
	const video = 'https://youtu.be/QA0xYMAMjEg?si=abc#t=1m'
	const { links, previews } = chatLinks(
		'See ' +
			post +
			', https://mobile.twitter.com/RoomReader/status/1234567890/photo/1\n' +
			video +
			'.',
	)
	expect(links).toHaveLength(3)
	expect(previews).toEqual([
		{
			href: post,
			target: { kind: 'x', url: 'https://x.com/RoomReader/status/1234567890' },
		},
		{
			href: video,
			target: {
				kind: 'youtube',
				videoId: 'QA0xYMAMjEg',
				url: 'https://www.youtube.com/watch?v=QA0xYMAMjEg',
			},
		},
	])
})

test('the player and metadata follow the path on YouTube embeds, short links and live routes', () => {
	const id = 'QA0xYMAMjEg'
	const other = 'dQw4w9WgXcQ'
	for (const path of [
		'youtu.be/' + id,
		'www.youtube.com/embed/' + id,
		'www.youtube-nocookie.com/embed/' + id,
		'm.youtube.com/shorts/' + id + '/',
		'youtube.com/live/' + id,
	]) {
		const href = 'https://' + path + '?v=' + other + '&t=90'
		expect(chatLinks(href).previews).toEqual([
			{
				href,
				target: {
					kind: 'youtube',
					videoId: id,
					url: 'https://www.youtube.com/watch?v=' + id,
				},
			},
		])
	}
	expect(
		chatLinks('https://www.youtube.com/watch?v=' + other).previews[0]?.target
			.videoId,
	).toBe(other)
})

test('apostrophes inside a path survive while quotation marks stay outside', () => {
	const urls = [
		"https://en.wikipedia.org/wiki/O'Brien",
		'https://example.com/O’Brien',
	]
	const { links, previews } = chatLinks(
		"'" + urls[0] + "' and ‘" + urls[1] + '’.',
	)
	expect(links.map((link) => link.href)).toEqual(urls)
	expect(previews.map((item) => item.href)).toEqual(urls)
})

test('adjacent quoted URLs stay separate and keep the submitted offsets', () => {
	const first = "https://example.com/O'Brien_(author)"
	const second = 'https://example.com/O’Brien'
	for (const text of [
		`'${first}','${second}'`,
		`‘${first}’;‘${second}’.`,
		`'${first}''${second}'`,
	]) {
		const { links, previews } = chatLinks(text)
		expect(links.map(({ start, end }) => text.slice(start, end))).toEqual([
			first,
			second,
		])
		expect(previews.map(({ href }) => href)).toEqual([first, second])
	}
})

test('one status ID has one preview even with different authors, cases and share paths', () => {
	const first = 'https://twitter.com/RoomReader/status/123456/photo/2?s=20'
	const next = 'https://github.com/team/project'
	const { links, previews } = chatLinks(
		[
			first,
			'https://x.com/roomreader/status/123456',
			'https://x.com/i/status/123456',
			next,
		].join(' '),
	)
	expect(links).toHaveLength(4)
	expect(previews.map((item) => item.href)).toEqual([first, next])
})

test('balanced brackets, multiple links, query policy and ordinary mentions retain their positions', () => {
	const text =
		'@mira read (https://en.wikipedia.org/wiki/Meeting_(work))! See https://github.com/org/repo/pull/12#diff-x, https://example.com/.'
	const { links, previews } = chatLinks(text)
	expect(links.map(({ start, end }) => text.slice(start, end))).toEqual([
		'https://en.wikipedia.org/wiki/Meeting_(work)',
		'https://github.com/org/repo/pull/12#diff-x',
		'https://example.com/',
	])
	expect(previews.map(({ target }) => target)).toEqual([
		{ kind: 'web', url: links[0]?.href },
		{ kind: 'github', url: 'https://github.com/org/repo/pull/12' },
	])
	expect(
		chatLinks(
			'https://news.ycombinator.com/item?id=123&utm_campaign=private#comment',
		).previews[0]?.target.url,
	).toBe('https://news.ycombinator.com/item?id=123')
})

test('only explicit provider hosts and known paths get enhanced cards', () => {
	for (const href of [
		'https://x.com.evil.com/someone/status/123',
		'https://youtube.com.other.org/shorts/QA0xYMAMjEg',
		'https://github.com.evil.com/org/repo',
		'https://x.com/a/profile',
		'https://www.youtube.com/anywhere?v=QA0xYMAMjEg',
	]) {
		expect(chatLinks(href).previews[0]?.target.kind).toBe('web')
	}
	for (const path of [
		'watch?v=QA0xYMAMjEg',
		'live/QA0xYMAMjEg',
		'embed/QA0xYMAMjEg',
		'shorts/QA0xYMAMjEg',
	]) {
		expect(
			chatLinks('https://www.youtube.com/' + path).previews[0]?.target.kind,
		).toBe('youtube')
	}
})

test('a DNS root dot keeps excluded pages and images as plain links', () => {
	for (const hostPath of [
		'meet.google.com./abc-defg-hij',
		'team.zoom.us./j/123',
		'discord.gg./somewhere',
		'kody.codes./@my-org/-/chat',
		'www.kody.codes./@my-org/-/files',
	]) {
		const href = 'https://' + hostPath
		expect(chatLinks(href)).toEqual({
			links: [{ href, start: 0, end: href.length }],
			previews: [],
		})
		expect(chatPreviewImageUrl(new URL(href))).toBeUndefined()
	}
})

test('URLs with credentials, private hosts, meeting joins, signatures and one-time actions have no automatic previews', () => {
	for (const href of [
		'javascript:alert(0)',
		'https://name:pass@example.com/',
		'https://intranet/page',
		'http://example.com/',
		'https://example.com:8080/',
		'https://localhost/',
		'https://192.168.2.1/',
		'https://[::1]/',
		'https://example.com/%69nvite/abc',
		'https://example.com/callback?id=xyz',
		'https://example.com/%ZZ',
		'https://example.com/?token=password',
		'https://example.com/?X-Amz-Signature=example',
		'https://meet.google.com/abc-d',
		'https://kody.codes/@my-org/-/chat?room=abcd',
	])
		expect(chatLinks(href).previews).toEqual([])
	expect(chatLinks('https://name:pass@example.com/').links).toEqual([])
})
