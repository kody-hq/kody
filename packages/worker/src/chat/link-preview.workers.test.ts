import { env } from 'cloudflare:workers'
import { expect, test, vi } from 'vitest'
import { base64ToBytes } from '@kody-internal/shared/base64.ts'
import { uint8ArrayToStream } from '#worker/community/icon-fit.ts'
import { consoleInfo } from '#worker/test-support/console-spies.ts'
import {
	createFakeImagesBinding,
	tinyPngBytes,
	tinyWebpBytes,
} from '#worker/test-support/images-binding.ts'
import { fetchChatLinkPreview } from './link-preview.ts'

function mockFetch() {
	return vi
		.spyOn(globalThis, 'fetch')
		.mockRejectedValue(new Error('Unexpected request'))
}

function html(body: string) {
	return new Response(body, {
		headers: { 'content-type': 'text/html; charset=utf-8' },
	})
}

const article = { kind: 'web', url: 'https://example.com/posts/notes' } as const
const post = { kind: 'x', url: 'https://x.com/reader_7/status/123456' } as const
const video = {
	kind: 'youtube',
	url: 'https://www.youtube.com/watch?v=12345abcde_',
	videoId: '12345abcde_',
} as const

test('GitHub uses the first Open Graph values and a bounded still from a relative image', async () => {
	const url = 'https://github.com/team/project/pull/5'
	using upstream = mockFetch()
		.mockResolvedValueOnce(
			html(`
			<title>Fallback</title>
			<meta name="twitter:title" content="Other card">
			<meta property="og:title" content="One &amp; Two &amp;amp;">
			<meta property="og:title" content="Duplicate">
			<meta property="og:description" content="  Review   these changes. ">
			<meta property="og:site_name" content="GitHub">
			<meta property="og:image" content="../poster.png?x=1&amp;y=2#part">
			<script>fetch('/should-never-run')</script>
		`),
		)
		.mockResolvedValueOnce(
			new Response(tinyPngBytes, { headers: { 'content-type': 'image/png' } }),
		)
	const images = createFakeImagesBinding()
	const preview = await fetchChatLinkPreview({ kind: 'github', url }, images)
	expect(preview).toEqual({
		title: 'One & Two &amp;',
		description: 'Review these changes.',
		site: 'GitHub',
		image:
			'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA',
	})
	expect(images.calls).toEqual([
		{
			inputBytes: tinyPngBytes,
			transform: { width: 480, height: 320, fit: 'scale-down' },
			output: { format: 'image/webp', quality: 75, anim: false },
		},
	])
	const signal = upstream.mock.calls[0]?.[1]?.signal
	expect(signal).toBeInstanceOf(AbortSignal)
	expect(upstream.mock.calls).toEqual([
		[
			new URL(url),
			{ headers: { accept: 'text/html' }, redirect: 'manual', signal },
		],
		[
			new URL('https://github.com/team/project/poster.png?x=1&y=2'),
			{
				headers: { accept: 'image/jpeg, image/png, image/webp' },
				redirect: 'manual',
				signal,
			},
		],
	])
})

test('an image-only Open Graph card uses the original site as its label', async () => {
	using upstream = mockFetch()
		.mockResolvedValueOnce(
			html('<meta property="og:image" content="/preview.png">'),
		)
		.mockResolvedValueOnce(
			new Response(tinyPngBytes, { headers: { 'content-type': 'image/png' } }),
		)
	await expect(
		fetchChatLinkPreview(article, createFakeImagesBinding()),
	).resolves.toMatchObject({
		title: 'example.com',
		image: expect.stringMatching(/^data:image\/webp;base64,/),
	})
	expect(upstream).toHaveBeenCalledTimes(2)
})

test('Twitter metadata falls back to page text and stays byte-bounded without Images', async () => {
	using upstream = mockFetch()
		.mockResolvedValueOnce(
			html(`
			<title>Other title</title>
			<meta name="twitter:title" content="${'😀'.repeat(80)}">
			<meta name="twitter:description" content="${'界'.repeat(180)}">
			<meta name="twitter:site" content="${'a'.repeat(100)}">
			<meta name="twitter:image" content="https://cdn.example.com/card.png">
		`),
		)
		.mockResolvedValueOnce(
			html(
				'<title>Title &amp;  more</title><meta name="description" content="Details"><svg><title>Icon</title></svg>',
			),
		)
		.mockResolvedValueOnce(html('<meta name="description" content="No title">'))
	await expect(fetchChatLinkPreview(article)).resolves.toEqual({
		title: '😀'.repeat(75),
		description: '界'.repeat(166),
		site: 'a'.repeat(80),
	})
	await expect(fetchChatLinkPreview(article)).resolves.toEqual({
		title: 'Title & more',
		description: 'Details',
	})
	await expect(fetchChatLinkPreview(article)).resolves.toBeNull()
	expect(upstream).toHaveBeenCalledTimes(3)
})

test('X oEmbed returns only author and post text, without markup, scripts or attribution', async () => {
	using upstream = mockFetch().mockResolvedValueOnce(
		Response.json({
			author_name: '  Sam   Lee ',
			html: '<blockquote class="twitter-tweet"><p>Alpha &amp; <a href="https://example.com/">Beta</a><br>Next<script>unwanted()</script><style>hidden</style></p>— Sam Lee, Tuesday</blockquote><script src="/tracker"></script>',
			thumbnail_url: 'https://tracker.example.com/pixel',
		}),
	)
	await expect(fetchChatLinkPreview(post, env.IMAGES)).resolves.toEqual({
		title: 'Sam Lee',
		site: 'X',
		description: 'Alpha & Beta Next',
	})
	expect(upstream).toHaveBeenCalledExactlyOnceWith(
		new URL(
			'https://publish.x.com/oembed?url=https%3A%2F%2Fx.com%2Freader_7%2Fstatus%2F123456&format=json&omit_script=true&dnt=true',
		),
		{
			headers: { accept: 'application/json' },
			redirect: 'manual',
			signal: expect.any(AbortSignal),
		},
	)
})

test('X falls back to the canonical page on unavailable, oversized or unusable oEmbed data', async () => {
	using upstream = mockFetch()
	for (const response of [
		Response.redirect('https://tracker.example.com/'),
		new Response('not json', {
			headers: { 'content-type': 'application/json' },
		}),
		Response.json({
			author_name: 'Author',
			html: '<p>' + 'a'.repeat(32768) + '</p>',
		}),
		Response.json({ author_name: 'Author', html: '<script>alert(1)</script>' }),
	]) {
		upstream
			.mockResolvedValueOnce(response)
			.mockResolvedValueOnce(
				html(
					'<meta property="og:title" content="Public post"><meta name="twitter:description" content="Another day">',
				),
			)
		await expect(fetchChatLinkPreview(post)).resolves.toEqual({
			title: 'Public post',
			description: 'Another day',
		})
		expect(upstream).toHaveBeenLastCalledWith(
			new URL(post.url),
			expect.objectContaining({ redirect: 'manual' }),
		)
	}
	expect(upstream).toHaveBeenCalledTimes(8)
})

test('YouTube ignores provider-supplied image URLs and scales the known thumbnail to WebP', async () => {
	const jpeg = await env.IMAGES.input(uint8ArrayToStream(tinyPngBytes))
		.transform({ fit: 'squeeze', width: 800, height: 400 })
		.output({ format: 'image/jpeg' })
	using upstream = mockFetch()
		.mockResolvedValueOnce(
			Response.json({
				title: 'A video',
				author_name: 'A channel',
				html: '<iframe src="https://example.com"></iframe>',
				thumbnail_url: 'https://tracker.example.com/pixel',
			}),
		)
		.mockResolvedValueOnce(jpeg.response())
	const preview = await fetchChatLinkPreview(video, env.IMAGES)
	expect(preview).toEqual({
		title: 'A video',
		description: 'A channel',
		site: 'YouTube',
		image: expect.stringMatching(/^data:image\/webp;base64,/),
	})
	const bytes = base64ToBytes(preview!.image!.split(',')[1]!)
	expect(bytes.length).toBeLessThanOrEqual(48 * 1024)
	await expect(
		env.IMAGES.info(uint8ArrayToStream(bytes)),
	).resolves.toMatchObject({ format: 'image/webp', width: 480, height: 240 })
	expect(upstream.mock.calls.map(([url]) => String(url))).toEqual([
		'https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D12345abcde_&format=json',
		'https://i.ytimg.com/vi/12345abcde_/hqdefault.jpg',
	])
})

test('a YouTube poster remains available when the provider cannot supply text', async () => {
	using upstream = mockFetch()
		.mockResolvedValueOnce(new Response(null, { status: 503 }))
		.mockResolvedValueOnce(new Response(null, { status: 503 }))
		.mockResolvedValueOnce(
			new Response(tinyPngBytes, { headers: { 'content-type': 'image/png' } }),
		)
	await expect(
		fetchChatLinkPreview(video, createFakeImagesBinding()),
	).resolves.toMatchObject({
		title: 'YouTube video',
		site: 'YouTube',
		image: expect.stringMatching(/^data:image\/webp;base64,/),
	})
	expect(String(upstream.mock.calls[2]?.[0])).toBe(
		'https://i.ytimg.com/vi/12345abcde_/hqdefault.jpg',
	)
})

test('an animated WebP becomes a still before it reaches Chat', async () => {
	// Two solid-colour 1px frames.
	const animated =
		'UklGRsYAAABXRUJQVlA4WAoAAAACAAAAAAAAAAAAQU5JTQYAAAD/////AABBTk1GSAAAAAAAAAAAAAAAAAAAAGQAAAJWUDggMAAAANABAJ0BKgEAAQABQCYloAJ0ugH4AAOwAP7y63/82BXNc+/3/9Lg/S4P0uD/0pAAAEFOTUZKAAAAAAAAAAAAAAAAAAAAZAAAAFZQOCAyAAAA1AEAnQEqAQABAAAAJiWgAnS6AfgAA7AA/ukiH/vPn7nz9z5/0Z//lP3yOP5HH/ygQAA='
	using upstream = mockFetch()
		.mockResolvedValueOnce(
			html(
				'<title>Post</title><meta name="twitter:image" content="//cdn.example.com/animation.webp">',
			),
		)
		.mockResolvedValueOnce(
			new Response(base64ToBytes(animated), {
				headers: { 'content-type': 'image/webp' },
			}),
		)
	const preview = await fetchChatLinkPreview(article, env.IMAGES)
	expect(upstream).toHaveBeenLastCalledWith(
		new URL('https://cdn.example.com/animation.webp'),
		expect.objectContaining({ redirect: 'manual' }),
	)
	expect(preview?.image).toMatch(/^data:image\/webp;base64,/)
	expect(atob(animated)).toContain('ANIM')
	expect(atob(preview!.image!.split(',')[1]!)).not.toContain('ANIM')
})

test('a public status or watch URL must be canonical before it can leave the Worker', async () => {
	using upstream = mockFetch()
	for (const target of [
		{ ...post, url: post.url + '?s=20' },
		{ ...post, url: 'https://x.com/reader_7/settings' },
		{ ...post, url: 'https://example.com/reader_7/status/123456' },
		{ ...video, videoId: 'different12' },
		{ ...video, url: video.url + '&list=hidden' },
	]) {
		await expect(fetchChatLinkPreview(target)).resolves.toBeNull()
	}
	expect(upstream).not.toHaveBeenCalled()
})

test('private, insecure, credentialed or nonstandard-port pages and images are never requested', async () => {
	using upstream = mockFetch()
	const blocked = [
		'http://example.com/a',
		'https://localhost/',
		'https://metadata.internal/',
		'https://[::1]/',
		'https://169.254.169.254/',
		'https://user:private@example.com/a',
		'https://example.com:8888/a',
		'data:image/png;base64,abcd',
	]
	for (const url of blocked) {
		await expect(fetchChatLinkPreview({ kind: 'web', url })).resolves.toBeNull()
		upstream.mockResolvedValueOnce(
			html(`<title>Article</title><meta property="og:image" content="${url}">`),
		)
		await expect(fetchChatLinkPreview(article, env.IMAGES)).resolves.toEqual({
			title: 'Article',
		})
	}
	expect(upstream.mock.calls.map(([url]) => String(url))).toEqual(
		blocked.map(() => article.url),
	)
})

test('Chat applies automatic request exclusions before loading page-supplied thumbnails', async () => {
	using upstream = mockFetch()
	const images = createFakeImagesBinding()
	const blocked = [
		'/unsubscribe/photo.png',
		'https://cdn.example.com/%69nvite/photo.png',
		'https://example.com/@someone/-/private.png?signature=private',
		'https://kody.codes/@studio/-/files/thumbnail',
		'https://cdn.example.com/' + 'x'.repeat(48) + '/poster.png',
		'https://example.com/image?access_token=private',
		'https://example.com/card.png?next=other',
	]
	for (const url of blocked) {
		upstream.mockResolvedValueOnce(
			html(`<title>Story</title><meta property="og:image" content="${url}">`),
		)
		await expect(fetchChatLinkPreview(article, images)).resolves.toEqual({
			title: 'Story',
		})
	}
	expect(upstream.mock.calls.map(([url]) => String(url))).toEqual(
		blocked.map(() => article.url),
	)
	expect(images.calls).toEqual([])
})

test('disabled strictly public egress prevents page and provider requests', async () => {
	using upstream = mockFetch()
	vi.stubGlobal('Cloudflare', {
		compatibilityFlags: { global_fetch_strictly_public: false },
	})
	try {
		await expect(fetchChatLinkPreview(article)).resolves.toBeNull()
		await expect(fetchChatLinkPreview(post)).resolves.toBeNull()
		await expect(fetchChatLinkPreview(video)).resolves.toBeNull()
		expect(upstream).not.toHaveBeenCalled()
	} finally {
		vi.unstubAllGlobals()
	}
})

test('bad or oversized thumbnails are discarded and the page survives', async () => {
	const images = createFakeImagesBinding()
	const cancel = vi.fn()
	const png = { 'content-type': 'image/png' }
	const huge = tinyPngBytes.slice()
	new DataView(huge.buffer).setUint32(16, 65535)
	const responses = [
		Response.redirect('https://tracker.example.com/'),
		new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }),
		new Response('<svg/>', { headers: png }),
		new Response(tinyWebpBytes, { headers: png }),
		new Response(huge, { headers: png }),
		new Response(new ReadableStream<Uint8Array>({ cancel }), {
			headers: { ...png, 'content-length': '1048577' },
		}),
		new Response(
			new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(tinyPngBytes)
					controller.enqueue(new Uint8Array(1024 * 1024))
				},
				cancel,
			}),
			{ headers: png },
		),
	]
	using upstream = mockFetch()
	for (const response of responses) {
		upstream
			.mockResolvedValueOnce(
				html(
					'<title>Article</title><meta name="twitter:image" content="/card">',
				),
			)
			.mockResolvedValueOnce(response)
		await expect(fetchChatLinkPreview(article, images)).resolves.toEqual({
			title: 'Article',
		})
	}
	expect(cancel).toHaveBeenCalledTimes(2)
	expect(images.calls).toHaveLength(0)
	expect(upstream).toHaveBeenCalledTimes(2 * responses.length)
})

test('even a small source cannot return more than 48 KiB of transformed image bytes', async () => {
	using upstream = mockFetch()
		.mockResolvedValueOnce(
			html('<title>News</title><meta property="og:image" content="/cover">'),
		)
		.mockResolvedValueOnce(
			new Response(tinyPngBytes, { headers: { 'content-type': 'image/png' } }),
		)
	const images = createFakeImagesBinding()
	const transformer = images.input(uint8ArrayToStream(tinyPngBytes))
	const oversized = new Uint8Array(48 * 1024 + 1)
	oversized.set(tinyWebpBytes)
	using _input = vi.spyOn(images, 'input').mockReturnValue(transformer)
	using output = vi.spyOn(transformer, 'output').mockResolvedValue({
		contentType: () => 'image/webp',
		image: () => uint8ArrayToStream(oversized),
		response: () => new Response(oversized),
	})
	await expect(fetchChatLinkPreview(article, images)).resolves.toEqual({
		title: 'News',
	})
	expect(upstream).toHaveBeenCalledTimes(2)
	expect(output).toHaveBeenCalledOnce()
})

test('a timed-out image leaves the text and cancels its download within the page deadline', async () => {
	const started = Promise.withResolvers<void>()
	const cancel = vi.fn()
	using upstream = mockFetch()
		.mockResolvedValueOnce(
			html(
				'<title>Article</title><meta property="og:image" content="/poster.webp">',
			),
		)
		.mockImplementationOnce(async () => {
			started.resolve()
			return new Response(new ReadableStream<Uint8Array>({ cancel }), {
				headers: { 'content-type': 'image/webp' },
			})
		})
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
	try {
		const preview = fetchChatLinkPreview(article, env.IMAGES)
		await started.promise
		await vi.advanceTimersByTimeAsync(4000)
		await expect(preview).resolves.toEqual({ title: 'Article' })
		expect(cancel).toHaveBeenCalledOnce()
		expect(upstream.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
	} finally {
		vi.useRealTimers()
	}
})

test('upstream errors leave no URL or response content in logs', async () => {
	using upstream = mockFetch().mockRejectedValueOnce(
		new Error(article.url + ' private upstream text'),
	)
	await expect(fetchChatLinkPreview(article)).resolves.toBeNull()
	expect(upstream).toHaveBeenCalledOnce()
	expect(consoleInfo).toHaveBeenCalledWith(
		expect.stringContaining('chat-link-preview'),
	)
	expect(JSON.stringify(consoleInfo.mock.calls)).not.toContain(article.url)
	expect(JSON.stringify(consoleInfo.mock.calls)).not.toContain(
		'private upstream text',
	)
})
