import { isYoutubeVideoId } from './youtube-watch.ts'

export type ChatPreviewTarget = {
	kind: 'web' | 'github' | 'x' | 'youtube'
	url: string
	videoId?: string
}

export type ChatLinkMetadata = {
	title: string
	description?: string
	site?: string
	image?: string
}

export const maxChatPreviews = 2

type ChatLink = {
	start: number
	end: number
	href: string
}

const xHost = /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/
const youtubeHost =
	/^(?:(?:www|m|music)\.)?(?:youtube\.com|youtube-nocookie\.com|youtu\.be)$/
const actionPath =
	/(?:^|\/)(?:auth|oauth2?|api|sign-?in|login|log-?out|password|reset|invites?|confirm|verify|activate|redeem|unsubscribe|webhooks?|callbacks?|hooks?|join|accept|token|magic[-_]link)(?:\/|$)/i

function previewOrigin(url: URL) {
	return !(
		url.protocol !== 'https:' ||
		url.username ||
		url.password ||
		url.port ||
		!url.hostname.includes('.') ||
		/\.(?:\d+|test|example|invalid|local|localhost|internal|lan|onion|localdomain|arpa)\.?$/.test(
			url.hostname,
		)
	)
}

function automaticPreviewUrl(url: URL, kind: 'page' | 'image') {
	const hostname = url.hostname.replace(/\.$/, '')
	// Avoid automatically requesting invitations, action links, private
	// workspace routes, signed downloads, and opaque capability URLs.
	const path = decodeURIComponent(url.pathname)
	if (
		actionPath.test(path) ||
		/[a-z0-9_-]{48,}/i.test(path) ||
		/(?:^|\.)(?:meet\.google\.com|zoom\.us|discord\.gg)$/.test(hostname) ||
		(/(?:^|\.)kody\.codes$/.test(hostname) &&
			path.startsWith('/@') &&
			path.includes('/-/'))
	)
		return

	url.hash = ''
	const publicParams = new URLSearchParams()
	for (const [key, value] of url.searchParams) {
		if (/^(?:utm_.+|fbclid|gclid|mc_cid|mc_eid|ref_src)$/i.test(key)) continue
		const publicValue =
			/^(?:id|p|page|lang|v|article|story)$/i.test(key) &&
			/^[\w-]{1,32}$/.test(value)
		const dimension =
			kind === 'image' &&
			/^(?:x|y|width|height|w|h|q)$/i.test(key) &&
			/^\d{1,5}$/.test(value)
		if (!publicValue && !dimension) return
		publicParams.append(key, value)
	}
	url.search = publicParams.toString()
	return url
}

export function chatPreviewImageUrl(url: URL) {
	if (previewOrigin(url)) return automaticPreviewUrl(url, 'image')
}

// Recognition only. The Worker separately enforces its public HTTPS egress
// policy for both the page and its image. Always navigate to the original URL.
function previewTarget(url: URL): ChatPreviewTarget | undefined {
	const { hostname, pathname } = url
	if (!previewOrigin(url)) return
	if (xHost.test(hostname)) {
		const match =
			/^\/([a-z0-9_]{1,15})\/status\/(\d{1,22})(?:\/(?:photo|video)\/\d+)?\/?$/i.exec(
				pathname,
			)
		if (match)
			return {
				kind: 'x',
				url: 'https://x.com/' + match[1] + '/status/' + match[2],
			}
	}
	if (youtubeHost.test(hostname)) {
		// Only /watch uses the v parameter. Other routes identify the video
		// in the path, even if a shared link also includes a different v.
		const videoId = hostname.endsWith('youtu.be')
			? /^\/([^/]+)\/?$/.exec(pathname)?.[1]
			: pathname === '/watch'
				? url.searchParams.get('v')
				: /^\/(?:shorts|live|embed)\/([^/]+)\/?$/.exec(pathname)?.[1]
		if (videoId && isYoutubeVideoId(videoId))
			return {
				kind: 'youtube',
				url: 'https://www.youtube.com/watch?v=' + videoId,
				videoId,
			}
	}
	if (!automaticPreviewUrl(url, 'page')) return
	const github =
		hostname === 'github.com' &&
		/^\/[a-z0-9-]+\/[\w.-]+(?:\/(?:issues\/\d+|pull\/\d+|discussions\/\d+|commit\/[a-f0-9]{7,40}|releases\/tag\/[^/]+))?\/?$/i.test(
			pathname,
		)
	return { kind: github ? 'github' : 'web', url: url.href }
}

// Keep balanced parentheses in URLs such as Wikipedia articles, leaving
// surrounding prose, quotes and punctuation outside the clickable range.
function trimLink(raw: string) {
	let end = raw.length
	let excess = 0
	for (const char of raw) {
		if (char === '(') excess--
		if (char === ')') excess++
	}
	while (end) {
		const char = raw[end - 1]!
		if (char === ')' && excess > 0) excess--
		else if (!/[.,!?:;'’\]}…。，！？]/.test(char)) break
		end--
	}
	return raw.slice(0, end)
}

// Status IDs are global across author spellings, Twitter and /i/status links.
function samePreview(a: ChatPreviewTarget, b: ChatPreviewTarget) {
	if (a.kind === 'x' && b.kind === 'x')
		return (
			new URL(a.url).pathname.split('/').at(-1) ===
			new URL(b.url).pathname.split('/').at(-1)
		)
	return a.url === b.url
}

/** One tokenizer for web rendering and authorized server-side unfurling. */
export function chatLinks(text: string) {
	const links: Array<ChatLink> = []
	const previews: Array<{ href: string; target: ChatPreviewTarget }> = []
	if (!/https?:\/\//i.test(text)) return { links, previews }
	// An apostrophe can be part of a path (O'Brien), or open the next
	// single-quoted link in a pasted list without intervening whitespace.
	const pattern = /https?:\/\/(?:[^\s<>"“”‘'\x60]|'(?!https?:\/\/))+/gi
	for (const match of text.matchAll(pattern)) {
		if (match.index && /[\w@/]/.test(text[match.index - 1]!)) continue
		const href = trimLink(match[0])
		if (href.length > 2048 || /[\\\p{Cc}\p{Cf}]/u.test(href)) continue
		const url = URL.parse(href)
		if (!url || url.username || url.password || !url.hostname) continue
		links.push({ href, start: match.index, end: match.index + href.length })
		if (previews.length >= maxChatPreviews) continue
		let target: ChatPreviewTarget | undefined
		try {
			target = previewTarget(url)
		} catch {
			// Malformed percent escapes are left as ordinary links.
			continue
		}
		if (target && !previews.some((item) => samePreview(item.target, target)))
			previews.push({ href, target })
	}
	return { links, previews }
}
