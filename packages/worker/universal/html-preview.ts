import { workspaceDirectoryMediaType } from './workspace-media-types.ts'
import { htmlPreviewLoader } from './html-preview-loader.ts'

export const htmlPreviewMaxBytes = 65_536
export const htmlTimelineMaxBytes = 16 * 1024 * 1024

export const htmlPreviewPath = (orgSlug: string) =>
	`/html-preview/${encodeURIComponent(orgSlug)}`

export const htmlPreviewCsp = [
	"default-src 'none'",
	"script-src 'unsafe-inline' blob:",
	"style-src 'unsafe-inline' blob:",
	'img-src data: blob:',
	'font-src data: blob:',
	'media-src data: blob:',
	"connect-src 'none'",
	"frame-src 'none'",
	"worker-src 'none'",
	"object-src 'none'",
	"base-uri 'none'",
	"form-action 'none'",
	"frame-ancestors 'self'",
	'sandbox allow-scripts',
].join('; ')

export const htmlPreviewPermissions =
	'camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=(), display-capture=(), fullscreen=(), payment=(), usb=(), serial=(), hid=()'

const MAX_EXTERNAL_PREVIEW_URL_LENGTH = 8192

export function parseExternalPreviewUrl(rawUrl: string): string | null {
	const trimmed = rawUrl.trim()
	if (!trimmed || trimmed.length > MAX_EXTERNAL_PREVIEW_URL_LENGTH) return null
	let parsed: URL
	try {
		parsed = new URL(trimmed)
	} catch {
		return null
	}
	if (
		(parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
		parsed.href.length > MAX_EXTERNAL_PREVIEW_URL_LENGTH
	)
		return null
	return parsed.href
}

export function resolveRelativePreviewPath(
	rawPath: string,
): Array<string> | null {
	const path = rawPath.split(/[?#]/, 1)[0]!
	const unsafe = (segment: string) =>
		segment.includes('\\') ||
		Array.from(segment).some((char) => {
			const code = char.charCodeAt(0)
			return code < 32 || (code >= 127 && code <= 159)
		})
	if (
		!path.trim() ||
		/^[a-z][a-z0-9+.-]*:/i.test(path.trimStart()) ||
		unsafe(path)
	)
		return null
	const segments: Array<string> = []
	for (const encoded of path.split('/')) {
		let segment: string
		try {
			segment = decodeURIComponent(encoded)
		} catch {
			return null
		}
		if (
			!segment ||
			segment === '..' ||
			segment.includes('/') ||
			unsafe(segment)
		)
			return null
		if (segment !== '.') segments.push(segment)
	}
	return segments.length ? segments : null
}

export function resolveFolderPreviewFile<
	T extends {
		id: string
		name: string
		parentId?: string | null
		mediaType: string
		trashedAt?: string | null
	},
>(
	files: ReadonlyArray<T>,
	folderParentId: string | null | undefined,
	rawPath: string,
): T | null {
	const segments = resolveRelativePreviewPath(rawPath)
	if (!segments) return null
	let parentId = folderParentId ?? undefined
	for (const [index, name] of segments.entries()) {
		const last = index === segments.length - 1
		const match = files.find(
			(file) =>
				file.trashedAt == null &&
				(file.parentId ?? undefined) === parentId &&
				file.name === name &&
				(file.mediaType === workspaceDirectoryMediaType) !== last,
		)
		if (!match) return null
		if (last) return match
		parentId = match.id
	}
	return null
}

const htmlLinkBridge = `<script>(() => {
	document.currentScript?.remove()
	function decodeFragment(value) {
		return value.replace(/(?:%[0-9a-f]{2})+/gi, (seq) => {
			try {
				return decodeURIComponent(seq)
			} catch {
				return seq
			}
		})
	}
	function findTarget(name) {
		if (!name) return null
		const byId = document.getElementById(name)
		if (byId) return byId
		for (const el of document.getElementsByName(name)) {
			if (
				el.localName === 'a' &&
				el.namespaceURI === 'http://www.w3.org/1999/xhtml'
			)
				return el
		}
		return null
	}
	function parseExternalUrl(value) {
		if (!value || value.length > ${MAX_EXTERNAL_PREVIEW_URL_LENGTH}) return null
		try {
			const parsed = new URL(value)
			if (
				(parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
				parsed.href.length <= ${MAX_EXTERNAL_PREVIEW_URL_LENGTH}
			)
				return parsed.href
		} catch {}
		return null
	}
	function onClick(event) {
		if (
			event.defaultPrevented ||
			event.button !== 0 ||
			event.shiftKey ||
			event.altKey
		)
			return
		const hasOpenModifier = event.metaKey || event.ctrlKey
		let link = null
		let rawHref = null
		for (const node of event.composedPath()) {
			if (!(node instanceof Element)) continue
			const isHtmlLink =
				(node.localName === 'a' || node.localName === 'area') &&
				node.namespaceURI === 'http://www.w3.org/1999/xhtml'
			const isSvgLink =
				node.localName === 'a' &&
				node.namespaceURI === 'http://www.w3.org/2000/svg'
			if (!isHtmlLink && !isSvgLink) continue
			const href =
				node.getAttribute('href') ??
				(isSvgLink
					? node.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
					: null)
			if (href !== null) {
				link = node
				rawHref = href
				break
			}
		}
		if (!link || rawHref === null || link.hasAttribute('download')) return
		const trimmed = rawHref.trim()
		if (trimmed.startsWith('#')) {
			const targetAttr = (link.getAttribute('target') ?? '').trim().toLowerCase()
			if (hasOpenModifier || (targetAttr && targetAttr !== '_self')) return
			event.preventDefault()
			const fragment = trimmed.slice(1)
			if (!fragment) {
				try {
					if (location.hash) location.hash = ''
				} catch {}
				scrollTo(0, 0)
				return
			}
			const decoded = decodeFragment(fragment)
			const target =
				findTarget(fragment) ??
				(decoded !== fragment ? findTarget(decoded) : null)
			try {
				location.hash = '#' + fragment
			} catch {}
			if (target) {
				target.scrollIntoView()
			} else if (decoded.toLowerCase() === 'top') {
				scrollTo(0, 0)
			}
			return
		}
		const externalUrl = parseExternalUrl(trimmed)
		if (!externalUrl) return
		event.preventDefault()
		if (!event.isTrusted) return
		parent.postMessage(
			{ type: 'kody-preview-open-link', url: externalUrl },
			'*',
		)
	}
	function install() {
		removeEventListener('click', onClick)
		addEventListener('click', onClick)
	}
	install()
	addEventListener('DOMContentLoaded', () => queueMicrotask(install), {
		once: true,
	})
	addEventListener('load', () => queueMicrotask(install), { once: true })
})()</script>`

const htmlTimelineBridge = `<style>
	[data-kody-timeline-inactive] { opacity: 0 !important; pointer-events: none !important; }
</style><script>
		let target;
		let rendered;
		let animation;
		function render(time) {
			const timeline = window.__deckTimeline ?? window.__timelines?.deck
			timeline?.pause(time)
			const composition = document.querySelector('[data-composition-id][data-width][data-height]')
			for (const scene of composition?.children ?? []) {
				if (!scene.matches('[data-composition-id][data-start][data-duration]')) continue
				const start = Number(scene.dataset.start)
				const duration = Number(scene.dataset.duration)
				scene.toggleAttribute('data-kody-timeline-inactive', time < start || time >= start + duration)
			}
			rendered = time
		}
		addEventListener('message', (event) => {
			const time = event.data?.time
			if (event.source !== parent || event.data?.type !== 'kody-timeline-seek' ||
				typeof time !== 'number' || !Number.isFinite(time) || time < 0) return
			if (target === time) return
			const previousTarget = target
			target = time
			document.fonts.ready.then(() => {
				if (target !== time) return
				cancelAnimationFrame(animation)
				if (rendered === undefined || previousTarget >= time ||
					matchMedia('(prefers-reduced-motion: reduce)').matches) {
					render(time)
					return
				}
				const composition = document.querySelector('[data-composition-id][data-width][data-height]')
				const scene = Array.from(composition?.children ?? []).find((child) => {
					const start = Number(child.dataset.start)
					return start <= time && time < start + Number(child.dataset.duration)
				})
				const sceneStart = Number(scene?.dataset.start ?? 0)
				const start = Math.max(rendered, sceneStart, time - 6)
				const startedAt = performance.now()
				function play(now) {
					const current = Math.min(time, start + (now - startedAt) / 1000)
					render(current)
					if (current < time) animation = requestAnimationFrame(play)
				}
				animation = requestAnimationFrame(play)
			})
		})
	</script>`

/** The wrapper contains no untrusted executable markup. Its frame-src policy also
 * constrains navigations of the inner frame, including window.location changes. */
export function htmlPreviewBootstrap(origin: string) {
	const trustedOrigin = JSON.stringify(origin).replaceAll('<', '\\u003c')
	const linkBridge = JSON.stringify(htmlLinkBridge).replaceAll('<', '\\u003c')
	const timelineBridge = JSON.stringify(htmlTimelineBridge).replaceAll(
		'<',
		'\\u003c',
	)
	const loader = JSON.stringify(htmlPreviewLoader)
	return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0;background:white}</style></head><body><iframe title="Interactive HTML document" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe><script>
	const frame = document.querySelector('iframe');
	let time;
	let viewport;
	let hasAssets = false;
	let nextAssetId = 0;
	const pendingAssets = new Map();
	function fit() {
		if (!viewport) {
			frame.removeAttribute('style');
			return;
		}
		const {width, height} = viewport;
		const scale = Math.min(innerWidth / width, innerHeight / height);
		Object.assign(frame.style, {
			position: 'absolute', width: width + 'px', height: height + 'px',
			left: '50%', top: '50%', transform: 'translate(-50%, -50%) scale(' + scale + ')'
		});
	}
	addEventListener('resize', fit);
	function seek() {
		if (time !== undefined)
			frame.contentWindow.postMessage({ type: 'kody-timeline-seek', time }, '*');
	}
	frame.addEventListener('load', seek);
	addEventListener('message', (event) => {
		const data = event.data;
		if (event.source === frame.contentWindow) {
			if (data?.type === 'kody-preview-open-link' && typeof data.url === 'string') {
				parent.postMessage({ type: 'kody-preview-open-link', url: data.url }, ${trustedOrigin});
				return;
			}
			if (!hasAssets || data?.type !== 'kody-preview-asset' ||
				!Number.isSafeInteger(data.id) || typeof data.path !== 'string') return;
			const id = ++nextAssetId;
			pendingAssets.set(id, data.id);
			parent.postMessage({ type: 'kody-preview-asset', id, path: data.path }, ${trustedOrigin});
			return;
		}
		if (event.source !== parent || event.origin !== ${trustedOrigin}) return;
		if (data?.type === 'kody-preview-asset-response') {
			const id = pendingAssets.get(data.id);
			if (id === undefined) return;
			pendingAssets.delete(data.id);
			const {ok, bytes, mediaType} = data;
			frame.contentWindow.postMessage(
				{ type: 'kody-preview-asset-response', id, ok, bytes, mediaType },
				'*', bytes instanceof ArrayBuffer ? [bytes] : []);
			return;
		}
		if (data?.type === 'kody-timeline-seek') {
			if (typeof data.time !== 'number' || !Number.isFinite(data.time) || data.time < 0) return;
			time = data.time;
			seek();
			return;
		}
		if (data?.type !== 'kody-html-preview' || typeof data.content !== 'string' ||
			new TextEncoder().encode(data.content).byteLength >
			(data.timeline === true ? ${htmlTimelineMaxBytes} : ${htmlPreviewMaxBytes})) return;
		const size = data.viewport;
		viewport = data.timeline === true && Number.isInteger(size?.width) && Number.isInteger(size?.height) &&
			size.width > 0 && size.width <= 8192 && size.height > 0 && size.height <= 8192 ? size : undefined;
		fit();
		const content = data.content + ${linkBridge} + (data.timeline === true ? ${timelineBridge} : '');
		hasAssets = data.hasAssets === true;
		pendingAssets.clear();
		frame.srcdoc = hasAssets
			? '<!doctype html><meta charset="utf-8"><script>((content) => {' + ${loader} + '})(' +
				JSON.stringify(content).replaceAll('<', '\\\\u003c') + ');<' + '/script>'
			: content;
	});
</script></body></html>`
}
