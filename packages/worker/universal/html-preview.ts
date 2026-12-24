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
const MAX_SPOT_ELEMENT_ID_LENGTH = 200
const MAX_SPOT_IMAGE_PATH_LENGTH = 1024

export type HtmlPreviewSpotPick = {
	x: number
	y: number
	elementId?: string
	imagePath?: string
	clientX?: number
	clientY?: number
}

export type HtmlPreviewPinPosition = {
	id: string
	left: number
	top: number
	visible: boolean
}

function clamp01(value: number) {
	return Math.max(0, Math.min(1, value))
}

export function parseHtmlPreviewSpotAnchor(
	raw: unknown,
): HtmlPreviewSpotPick | null {
	if (!raw || typeof raw !== 'object') return null
	const record = raw as Record<string, unknown>
	if (
		typeof record.x !== 'number' ||
		!Number.isFinite(record.x) ||
		typeof record.y !== 'number' ||
		!Number.isFinite(record.y)
	)
		return null
	let elementId: string | undefined
	if (typeof record.elementId === 'string') {
		let stripped = ''
		for (const ch of record.elementId) {
			const code = ch.charCodeAt(0)
			if (code >= 32 && code !== 127) stripped += ch
		}
		const cleaned = stripped.trim()
		if (cleaned.length > 0 && cleaned.length <= MAX_SPOT_ELEMENT_ID_LENGTH) {
			elementId = cleaned
		}
	}
	let imagePath: string | undefined
	if (typeof record.imagePath === 'string') {
		const segments = resolveRelativePreviewPath(record.imagePath)
		const normalized = segments?.join('/')
		if (normalized && normalized.length <= MAX_SPOT_IMAGE_PATH_LENGTH) {
			imagePath = normalized
		}
	}
	const clientX =
		typeof record.clientX === 'number' && Number.isFinite(record.clientX)
			? record.clientX
			: undefined
	const clientY =
		typeof record.clientY === 'number' && Number.isFinite(record.clientY)
			? record.clientY
			: undefined
	return {
		x: clamp01(record.x),
		y: clamp01(record.y),
		...(elementId ? { elementId } : {}),
		...(imagePath ? { imagePath } : {}),
		...(clientX !== undefined && clientY !== undefined
			? { clientX, clientY }
			: {}),
	}
}

export function parseHtmlPreviewPinPositions(
	raw: unknown,
	allowedIds: ReadonlySet<string>,
): Array<HtmlPreviewPinPosition> | null {
	if (!Array.isArray(raw)) return null
	const positions: Array<HtmlPreviewPinPosition> = []
	const seen = new Set<string>()
	for (const entry of raw) {
		if (!entry || typeof entry !== 'object') continue
		const record = entry as Record<string, unknown>
		if (
			typeof record.id !== 'string' ||
			!allowedIds.has(record.id) ||
			seen.has(record.id) ||
			typeof record.left !== 'number' ||
			!Number.isFinite(record.left) ||
			typeof record.top !== 'number' ||
			!Number.isFinite(record.top) ||
			typeof record.visible !== 'boolean'
		)
			continue
		seen.add(record.id)
		positions.push({
			id: record.id,
			left: record.left,
			top: record.top,
			visible: record.visible,
		})
	}
	return positions
}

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
	let spotCommentsEnabled = false
	let spotPinMode = false
	let spotPins = []
	let pinReportFrame = 0
	function normalizeRelativePath(value) {
		if (typeof value !== 'string') return ''
		const trimmed = value.split(/[?#]/, 1)[0].trim()
		if (!trimmed || /^[a-z][a-z0-9+.-]*:|^[/\\\\]/i.test(trimmed)) return ''
		const segments = []
		for (const rawSegment of trimmed.split('/')) {
			let segment
			try {
				segment = decodeURIComponent(rawSegment)
			} catch {
				return ''
			}
			if (!segment || segment === '.') continue
			if (segment === '..' || segment.includes('/') || segment.includes('\\\\')) {
				if (segment === '..' && segments.length) {
					segments.pop()
					continue
				}
				return ''
			}
			segments.push(segment)
		}
		return segments.join('/')
	}
	function srcsetNodes(img) {
		const nodes = [img]
		if (img.parentElement?.localName === 'picture') {
			for (const child of img.parentElement.children) {
				if (child.localName === 'source') nodes.push(child)
			}
		}
		return nodes
	}
	function readSrcsetMap(node) {
		const raw = node.getAttribute('data-kody-srcset-paths')
		if (!raw) return null
		try {
			const parsed = JSON.parse(raw)
			return parsed && typeof parsed === 'object' ? parsed : null
		} catch {
			return null
		}
	}
	function parseRawSrcsetPaths(node) {
		const out = []
		const saved = node.getAttribute('data-kody-srcset-candidates')
		if (saved) {
			try {
				const parsed = JSON.parse(saved)
				if (Array.isArray(parsed)) {
					for (const candidate of parsed) {
						const normalized = normalizeRelativePath(candidate)
						if (normalized) out.push(normalized)
					}
				}
			} catch {}
		}
		const raw = node.getAttribute('srcset')
		if (!raw) return out
		let remaining = raw
		while ((remaining = remaining.replace(/^[\\s,]+/, ''))) {
			const match = remaining.match(/^\\S+/)
			if (!match) break
			const token = match[0]
			remaining = remaining.slice(token.length)
			const candidate = token.replace(/,+$/, '')
			const descriptor = token === candidate ? remaining.split(',', 1)[0] : ''
			remaining = remaining.slice(descriptor.length)
			const normalized = normalizeRelativePath(candidate)
			if (normalized) out.push(normalized)
		}
		return out
	}
	function imageAssetPath(img) {
		const current = typeof img.currentSrc === 'string' ? img.currentSrc : ''
		if (/^data:/i.test(current)) return ''
		if (current) {
			for (const node of srcsetNodes(img)) {
				const map = readSrcsetMap(node)
				if (map && typeof map[current] === 'string') {
					const mapped = normalizeRelativePath(map[current])
					if (mapped) return mapped
				}
			}
		}
		const direct = normalizeRelativePath(
			img.getAttribute('data-kody-asset-path') ?? img.getAttribute('src') ?? '',
		)
		if (direct) return direct
		for (const node of srcsetNodes(img)) {
			const map = readSrcsetMap(node)
			if (map) {
				for (const val of Object.values(map)) {
					const normalized = normalizeRelativePath(val)
					if (normalized) return normalized
				}
			}
			const rawCandidates = parseRawSrcsetPaths(node)
			if (rawCandidates.length) return rawCandidates[0]
		}
		return ''
	}
	function imageMatchesPath(img, expected) {
		if (imageAssetPath(img) === expected) return true
		const direct = normalizeRelativePath(
			img.getAttribute('data-kody-asset-path') ?? img.getAttribute('src') ?? '',
		)
		if (direct === expected) return true
		for (const node of srcsetNodes(img)) {
			const map = readSrcsetMap(node)
			if (map) {
				for (const val of Object.values(map)) {
					if (normalizeRelativePath(val) === expected) return true
				}
			}
			for (const candidate of parseRawSrcsetPaths(node)) {
				if (candidate === expected) return true
			}
		}
		return false
	}
	function resolveSpot(event) {
		const target = event.target instanceof Element ? event.target : null
		if (!target) return null
		const img =
			target.localName === 'img' &&
			target.namespaceURI === 'http://www.w3.org/1999/xhtml'
				? target
				: target.closest('img')
		const idEl = (img ?? target).closest('[id]')
		const elementId = idEl?.getAttribute('id')?.trim() || undefined
		const imagePath = img ? imageAssetPath(img) || undefined : undefined
		const anchorEl = (imagePath ? img : null) ?? idEl ?? document.documentElement
		const rect = anchorEl.getBoundingClientRect()
		const width = rect.width > 0 ? rect.width : innerWidth || 1
		const height = rect.height > 0 ? rect.height : innerHeight || 1
		const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / width))
		const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / height))
		return {
			x,
			y,
			...(elementId ? { elementId } : {}),
			...(imagePath ? { imagePath } : {}),
			clientX: event.clientX,
			clientY: event.clientY,
		}
	}
	function findPinTarget(pin) {
		if (pin.imagePath) {
			const expected = normalizeRelativePath(pin.imagePath)
			let fallback = null
			for (const img of document.querySelectorAll('img')) {
				if (!imageMatchesPath(img, expected)) continue
				if (pin.elementId) {
					const nearestId = img.closest('[id]')?.getAttribute('id')?.trim()
					if (nearestId === pin.elementId) return img
					if (!fallback) fallback = img
				} else {
					return img
				}
			}
			if (fallback) return fallback
		}
		if (pin.elementId) {
			const byId = document.getElementById(pin.elementId)
			if (byId) return byId
		}
		return document.documentElement
	}
	function reportPinPositions() {
		pinReportFrame = 0
		if (!spotPins.length) {
			parent.postMessage(
				{ type: 'kody-preview-pin-positions', positions: [] },
				'*',
			)
			return
		}
		const positions = []
		for (const pin of spotPins) {
			const target = findPinTarget(pin)
			const rect = target.getBoundingClientRect()
			const left = rect.left + pin.x * rect.width
			const top = rect.top + pin.y * rect.height
			const visible =
				rect.width > 0 &&
				rect.height > 0 &&
				left >= 0 &&
				left <= innerWidth &&
				top >= 0 &&
				top <= innerHeight
			positions.push({ id: pin.id, left, top, visible })
		}
		parent.postMessage({ type: 'kody-preview-pin-positions', positions }, '*')
	}
	function schedulePinReport() {
		if (!spotCommentsEnabled || pinReportFrame) return
		pinReportFrame = requestAnimationFrame(reportPinPositions)
	}
	addEventListener(
		'click',
		(event) => {
			if (!spotCommentsEnabled || !spotPinMode) return
			if (!event.isTrusted || event.button !== 0) return
			const spot = resolveSpot(event)
			if (!spot) return
			event.preventDefault()
			event.stopPropagation()
			parent.postMessage({ type: 'kody-preview-spot-pick', ...spot }, '*')
		},
		true,
	)
	addEventListener(
		'contextmenu',
		(event) => {
			if (!spotCommentsEnabled || !event.isTrusted) return
			const spot = resolveSpot(event)
			if (!spot) return
			event.preventDefault()
			parent.postMessage(
				{ type: 'kody-preview-spot-contextmenu', ...spot },
				'*',
			)
		},
		true,
	)
	addEventListener('message', (event) => {
		if (event.source !== parent) return
		const data = event.data
		if (data?.type === 'kody-preview-spot-config') {
			spotCommentsEnabled = data.enabled === true
			spotPinMode = data.pinMode === true
			spotPins = Array.isArray(data.pins) ? data.pins : []
			document.documentElement.style.cursor =
				spotCommentsEnabled && spotPinMode ? 'crosshair' : ''
			schedulePinReport()
			return
		}
		if (data?.type === 'kody-preview-scroll-to-pin' && typeof data.id === 'string') {
			const pin = spotPins.find((item) => item.id === data.id)
			if (!pin) return
			const target = findPinTarget(pin)
			for (let el = target.parentElement; el && el !== document.documentElement; el = el.parentElement) {
				const style = getComputedStyle(el)
				const canScrollY =
					(style.overflowY === 'auto' || style.overflowY === 'scroll') &&
					el.scrollHeight > el.clientHeight
				const canScrollX =
					(style.overflowX === 'auto' || style.overflowX === 'scroll') &&
					el.scrollWidth > el.clientWidth
				if (!canScrollY && !canScrollX) continue
				const tRect = target.getBoundingClientRect()
				const eRect = el.getBoundingClientRect()
				if (canScrollY) {
					const pinY = tRect.top + pin.y * tRect.height
					el.scrollTop += pinY - (eRect.top + el.clientHeight / 2)
				}
				if (canScrollX) {
					const pinX = tRect.left + pin.x * tRect.width
					el.scrollLeft += pinX - (eRect.left + el.clientWidth / 2)
				}
			}
			const rect = target.getBoundingClientRect()
			const pinTop = scrollY + rect.top + pin.y * rect.height
			const pinLeft = scrollX + rect.left + pin.x * rect.width
			scrollTo({
				top: Math.max(0, pinTop - innerHeight / 2),
				left: Math.max(0, pinLeft - innerWidth / 2),
				behavior: 'auto',
			})
			schedulePinReport()
		}
	})
	addEventListener('scroll', schedulePinReport, true)
	addEventListener('resize', schedulePinReport)
	addEventListener('load', schedulePinReport, true)
	if (typeof ResizeObserver !== 'undefined') {
		const ro = new ResizeObserver(schedulePinReport)
		ro.observe(document.documentElement)
	}
	install()
	addEventListener('DOMContentLoaded', () => queueMicrotask(install), {
		once: true,
	})
	addEventListener('load', () => {
		queueMicrotask(install)
		schedulePinReport()
	}, { once: true })
	parent.postMessage({ type: 'kody-preview-spot-ready' }, '*')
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
	let spotConfig = null;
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
	function syncSpotConfig() {
		if (spotConfig)
			frame.contentWindow.postMessage({ type: 'kody-preview-spot-config', ...spotConfig }, '*');
	}
	frame.addEventListener('load', () => {
		seek();
		syncSpotConfig();
	});
	addEventListener('message', (event) => {
		const data = event.data;
		if (event.source === frame.contentWindow) {
			if (data?.type === 'kody-preview-spot-ready') {
				syncSpotConfig();
				return;
			}
			if (data?.type === 'kody-preview-open-link' && typeof data.url === 'string') {
				parent.postMessage({ type: 'kody-preview-open-link', url: data.url }, ${trustedOrigin});
				return;
			}
			if (data?.type === 'kody-preview-spot-pick' || data?.type === 'kody-preview-spot-contextmenu') {
				parent.postMessage(
					{
						type: data.type,
						x: data.x,
						y: data.y,
						elementId: data.elementId,
						imagePath: data.imagePath,
						clientX: data.clientX,
						clientY: data.clientY,
					},
					${trustedOrigin},
				);
				return;
			}
			if (data?.type === 'kody-preview-pin-positions' && Array.isArray(data.positions)) {
				parent.postMessage({ type: 'kody-preview-pin-positions', positions: data.positions }, ${trustedOrigin});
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
		if (data?.type === 'kody-preview-spot-config') {
			spotConfig = {
				enabled: data.enabled === true,
				pinMode: data.pinMode === true,
				pins: Array.isArray(data.pins) ? data.pins : [],
			};
			syncSpotConfig();
			return;
		}
		if (data?.type === 'kody-preview-scroll-to-pin' && typeof data.id === 'string') {
			frame.contentWindow.postMessage({ type: 'kody-preview-scroll-to-pin', id: data.id }, '*');
			return;
		}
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
