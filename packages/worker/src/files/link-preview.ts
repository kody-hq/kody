import { decodeHTML, decodeHTMLAttribute } from 'entities'
import { readBoundedBodyBytes } from '#mcp/capabilities/integrations/read-bounded-body.ts'
import { assertPublicHttpsUrl } from '#mcp/events/ssrf.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

const maxPreviewBytes = 128 * 1024
const previewFields = new Set([
	'og:title',
	'og:description',
	'og:site_name',
	'og:image',
	'og:image:url',
	'og:image:secure_url',
	'twitter:title',
	'twitter:description',
	'twitter:site',
	'twitter:image',
	'twitter:image:src',
	'description',
])

/** Every preview request starts fresh, including requests for page-supplied images. */
async function fetchPreviewResponse(
	url: URL,
	accept: ReadonlyArray<string>,
	signal: AbortSignal,
	maxBytes?: number,
) {
	if (
		!Cloudflare.compatibilityFlags.global_fetch_strictly_public ||
		signal.aborted ||
		url.port ||
		url.href.length > 4096
	)
		return null
	const publicUrl = assertPublicHttpsUrl(
		url.href,
		'preview',
		() => new Error('Invalid preview URL'),
	)
	const response = await fetch(publicUrl, {
		headers: { accept: accept.join(', ') },
		redirect: 'manual',
		signal,
	})
	const contentType = response.headers
		.get('content-type')
		?.split(';', 1)[0]
		?.trim()
		.toLowerCase()
	if (
		!response.ok ||
		response.type === 'opaqueredirect' ||
		!response.body ||
		!contentType ||
		!accept.includes(contentType) ||
		(maxBytes !== undefined &&
			Number(response.headers.get('content-length')) > maxBytes)
	) {
		await response.body?.cancel()
		return null
	}
	return { response, contentType, body: response.body }
}

/** JSON and image responses have to fit in their entirety. */
export async function fetchPreviewBytes(
	url: URL,
	accept: ReadonlyArray<string>,
	signal: AbortSignal,
	maxBytes: number,
) {
	const upstream = await fetchPreviewResponse(url, accept, signal, maxBytes)
	if (!upstream) return null
	return {
		contentType: upstream.contentType,
		bytes: await readBoundedBodyBytes(upstream.response, maxBytes, signal),
	}
}

/** Read just the first 128 KiB, even on a much larger page. */
export async function fetchWebsiteMetadata(url: URL, signal: AbortSignal) {
	const page = await fetchPreviewResponse(url, ['text/html'], signal)
	if (!page) return null
	const reader = page.body.getReader()
	let remaining = maxPreviewBytes
	const bounded = new ReadableStream<Uint8Array>({
		async pull(controller) {
			const chunk = await reader.read()
			if (chunk.done) {
				controller.close()
				return
			}
			const value = chunk.value.subarray(0, remaining)
			controller.enqueue(value)
			remaining -= value.byteLength
			if (!remaining) {
				controller.close()
				await reader.cancel()
			}
		},
		cancel: (reason) => reader.cancel(reason),
	})
	const meta = new Map<string, string>()
	let title = ''
	let titleComplete = false
	await new HTMLRewriter()
		.on('meta', {
			element(element) {
				const key = (
					element.getAttribute('property') || element.getAttribute('name')
				)
					?.trim()
					.toLowerCase()
				if (!key || !previewFields.has(key) || meta.has(key)) return
				const value = decodeHTMLAttribute(
					element.getAttribute('content') ?? '',
				).trim()
				if (value) meta.set(key, value)
			},
		})
		.on('title', {
			element(element) {
				// Later titles often label inline SVG icons.
				element.onEndTag(() => {
					titleComplete ||= Boolean(title.trim())
				})
			},
			text(chunk) {
				if (!titleComplete) title += chunk.text
			},
		})
		.transform(
			new Response(bounded, { headers: { 'content-type': 'text/html' } }),
		)
		.body?.pipeTo(new WritableStream(), { signal })
	return { meta, title: decodeHTML(title).trim() }
}

export async function fetchLinkPreviewTitle(input: string) {
	try {
		const url = new URL(input)
		url.hash = ''
		const page = await fetchWebsiteMetadata(url, AbortSignal.timeout(4000))
		if (!page) return null
		const value = page.meta.get('og:title') || page.title
		return value.replace(/\s+/g, ' ').slice(0, 300) || null
	} catch {
		// Fetch and parser errors may include the URL or contents of a private link.
		reportHandledError('fetch-link-preview-title-fetch', 'Preview unavailable')
		return null
	}
}
