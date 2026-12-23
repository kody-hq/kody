import { truncateToUtf8Bytes } from '@kody-internal/shared/backup-restore-safety.ts'
import { bytesToBase64 } from '@kody-internal/shared/base64.ts'
import { isRecord } from '@kody-internal/shared/is-record.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import { decodeHTML } from 'entities'
import { readBoundedBodyBytes } from '#mcp/capabilities/integrations/read-bounded-body.ts'
import {
	chatLinks,
	chatPreviewImageUrl,
	type ChatLinkMetadata,
	type ChatPreviewTarget,
} from '#universal/chat-links.ts'
import { youtubeThumbnailSourceUrls } from '#universal/youtube-watch.ts'
import {
	readJpegDimensions,
	readPngDimensions,
	readWebpDimensions,
} from '#worker/community/community-icon.ts'
import { uint8ArrayToStream } from '#worker/community/icon-fit.ts'
import {
	fetchPreviewBytes,
	fetchWebsiteMetadata,
} from '#worker/files/link-preview.ts'
import {
	parseJsonText,
	reportHandledError,
} from '#worker/outbound/typed-failure.ts'

const maxOEmbedBytes = 32 * 1024
const maxImageBytes = 1024 * 1024
const maxThumbnailBytes = 48 * 1024
const thumbnailSize = { width: 480, height: 320 }

function previewText(value: unknown, bytes: number) {
	if (typeof value !== 'string') return ''
	return truncateToUtf8Bytes(
		value
			.replace(/[\s\p{Cc}]+/gu, ' ')
			.replace(/\p{Bidi_Control}/gu, '')
			.trim(),
		bytes,
	)
}

/** Only the paragraphs contain post text. Attribution and dates are outside. */
async function readPostText(html: string) {
	const withoutScripts = new HTMLRewriter()
		.on('script, style, iframe, template, noscript', {
			element(element) {
				element.remove()
			},
		})
		.transform(new Response(html, { headers: { 'content-type': 'text/html' } }))
	let post = ''
	await new HTMLRewriter()
		.on('p', {
			element() {
				post += ' '
			},
			text(chunk) {
				post += chunk.text
			},
		})
		.on('p br', {
			element() {
				post += ' '
			},
		})
		.transform(withoutScripts)
		.body?.pipeTo(new WritableStream())
	return previewText(decodeHTML(post), 500)
}

async function fetchOEmbed(
	target: ChatPreviewTarget,
	signal: AbortSignal,
): Promise<ChatLinkMetadata | null> {
	const isPost = target.kind === 'x'
	const endpoint = new URL(
		isPost ? 'https://publish.x.com/oembed' : 'https://www.youtube.com/oembed',
	)
	endpoint.searchParams.set('url', target.url)
	endpoint.searchParams.set('format', 'json')
	if (isPost) {
		endpoint.searchParams.set('omit_script', 'true')
		endpoint.searchParams.set('dnt', 'true')
	}
	try {
		const result = await fetchPreviewBytes(
			endpoint,
			['application/json'],
			signal,
			maxOEmbedBytes,
		)
		if (!result) return null
		const parsed = parseJsonText(new TextDecoder().decode(result.bytes))
		if (parsed.kind !== 'ok' || !isRecord(parsed.value)) return null
		const { author_name, title, html } = parsed.value
		const author = previewText(author_name, 300)
		if (isPost) {
			if (!author || typeof html !== 'string') return null
			const description = await readPostText(html)
			return description ? { title: author, description, site: 'X' } : null
		}
		const videoTitle = previewText(title, 300)
		return videoTitle
			? {
					title: videoTitle,
					...(author && { description: author }),
					site: 'YouTube',
				}
			: null
	} catch {
		reportHandledError('chat-link-oembed', 'Embed unavailable')
		return null
	}
}

async function readPreview(
	target: ChatPreviewTarget,
	url: URL,
	signal: AbortSignal,
) {
	let thumbnail: string | undefined
	if (target.kind === 'x' || target.kind === 'youtube') {
		// Only canonical public identifiers may cross the oEmbed service boundary.
		const canonical = chatLinks(target.url).previews[0]?.target
		if (
			canonical?.kind !== target.kind ||
			canonical.url !== target.url ||
			(target.videoId !== undefined && target.videoId !== canonical.videoId)
		)
			return null
		// The first-party thumbnail route is restricted to the site's watch list.
		if (canonical.videoId)
			thumbnail = youtubeThumbnailSourceUrls(canonical.videoId).at(-1)
		const metadata = await fetchOEmbed(
			canonical,
			AbortSignal.any([signal, AbortSignal.timeout(1800)]),
		)
		if (metadata) return { metadata, thumbnail }
	}

	// The video ID already tells us which poster to request. Leave time for it
	// even when the provider has no title or the watch page is unavailable.
	const page = thumbnail
		? await fetchWebsiteMetadata(
				url,
				AbortSignal.any([signal, AbortSignal.timeout(1000)]),
			).catch(() => {
				reportHandledError(
					'chat-link-video-title',
					'Video metadata unavailable',
				)
				return null
			})
		: await fetchWebsiteMetadata(url, signal)
	if (!page) return thumbnail ? { metadata: null, thumbnail } : null
	const { meta } = page
	thumbnail ??=
		meta.get('og:image:secure_url') ??
		meta.get('og:image') ??
		meta.get('og:image:url') ??
		meta.get('twitter:image') ??
		meta.get('twitter:image:src')
	const title = previewText(
		meta.get('og:title') ||
			meta.get('twitter:title') ||
			page.title ||
			(thumbnail && url.hostname),
		300,
	)
	if (!title) return null
	const description = previewText(
		meta.get('og:description') ||
			meta.get('twitter:description') ||
			meta.get('description'),
		500,
	)
	const site = previewText(
		meta.get('og:site_name') || meta.get('twitter:site'),
		80,
	)
	return {
		metadata: {
			title,
			...(description && { description }),
			...(site && { site }),
		},
		thumbnail,
	}
}

async function fetchThumbnail(
	url: URL,
	images: ImagesBinding,
	signal: AbortSignal,
) {
	const target = chatPreviewImageUrl(url)
	if (!target) return null
	const source = await fetchPreviewBytes(
		target,
		['image/jpeg', 'image/png', 'image/webp'],
		signal,
		maxImageBytes,
	)
	if (!source) return null
	const { bytes } = source
	const { width, height } =
		source.contentType === 'image/jpeg'
			? readJpegDimensions(bytes)
			: source.contentType === 'image/png'
				? readPngDimensions(bytes)
				: readWebpDimensions(bytes)
	if (width < 1 || height < 1 || width > 4096 || height > 4096) return null

	// Re-encode the thumbnail as a still WebP instead of returning the source.
	const result = await images
		.input(uint8ArrayToStream(bytes))
		.transform({ ...thumbnailSize, fit: 'scale-down' })
		.output({ format: 'image/webp', quality: 75, anim: false })
	if (result.contentType() !== 'image/webp') return null
	const output = await readBoundedBodyBytes(
		result.response(),
		maxThumbnailBytes,
		signal,
	)
	const size = readWebpDimensions(output)
	if (size.width > thumbnailSize.width || size.height > thumbnailSize.height)
		return null
	return `data:image/webp;base64,${bytesToBase64(output)}`
}

export async function fetchChatLinkPreview(
	target: ChatPreviewTarget,
	images?: ImagesBinding,
): Promise<ChatLinkMetadata | null> {
	let metadata: ChatLinkMetadata | null = null
	try {
		return await withDeadline(
			{ label: 'chat.link-preview', timeoutMs: 4000 },
			async (signal) => {
				const url = new URL(target.url)
				// Files also supports explicit title lookups on custom HTTPS ports.
				// Automatic Chat requests use the default HTTPS port for both assets.
				if (url.port) return null
				const preview = await readPreview(target, url, signal)
				if (!preview) return null
				metadata = preview.metadata
				if (images && preview.thumbnail && preview.thumbnail.length <= 4096) {
					const image = await fetchThumbnail(
						new URL(preview.thumbnail, url),
						images,
						signal,
					)
					if (image)
						return {
							...(metadata ?? { title: 'YouTube video', site: 'YouTube' }),
							image,
						}
				}
				return metadata
			},
		)
	} catch {
		// A failed or slow image still leaves a useful text preview. Drop upstream details.
		reportHandledError('chat-link-preview', 'Preview request failed')
		return metadata
	}
}
