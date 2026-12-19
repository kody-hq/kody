import { prefersMarkdown } from '#app/markdown-negotiation.ts'

/** Public asset namespaces plus Vite's generated bundle directory. */
const assetDirectories = new Set([
	'fonts',
	'images',
	'og',
	'feature-scenes',
	'assets',
	'office-viewers',
	'hyperframes',
	// BIMI logo (default._bimi TXT points at /bimi/kody-mark.svg).
	'bimi',
])

/**
 * Canonical top-level `/assets/<file>` paths for Vite-built client scripts,
 * stylesheets, and their sourcemaps. Rejects nested segments, trailing or
 * double slashes, percent-encoding, backslashes, hidden files, and non-asset
 * extensions.
 */
const builtClientAssetPathnamePattern =
	/^\/assets\/[A-Za-z0-9_$-][A-Za-z0-9._$-]*\.(?:(?:m|c)?js|css)(?:\.map)?$/

const subresourceFetchModes = new Set(['cors', 'no-cors', 'same-origin'])
const subresourceFetchDests = new Set([
	'script',
	'style',
	'worker',
	'sharedworker',
	'serviceworker',
	'empty',
])

/**
 * Asset probing is based on asset layout, not a second application route table.
 * Root files (including robots.txt) may have dynamic fallbacks after an asset
 * miss. Documents outside these asset namespaces go directly to Start.
 * The inventory test checks every public file so new asset folders are explicit.
 */
export function requestSkipsAssetProbe(pathname: string) {
	if (pathname === '/') return false
	const segments = pathname.split('/').filter(Boolean)
	const root = segments[0] ?? ''
	if (assetDirectories.has(root)) return false
	return !(segments.length === 1 && root.includes('.') && !root.startsWith('@'))
}

export function isBuiltClientAssetPathname(pathname: string): boolean {
	if (pathname.includes('..')) return false
	return builtClientAssetPathnamePattern.test(pathname)
}

function acceptRequestsDocumentOrMarkdown(accept: string): boolean {
	for (const entry of accept.split(',')) {
		const [rawType, ...params] = entry.trim().split(';')
		const type = rawType?.trim().toLowerCase()
		if (!type) continue
		if (
			type !== 'text/html' &&
			type !== 'application/xhtml+xml' &&
			type !== 'text/markdown' &&
			type !== 'text/*'
		) {
			continue
		}
		let quality = 1
		for (const param of params) {
			const [rawKey, rawValue] = param.split('=')
			const key = rawKey?.trim().toLowerCase()
			const value = rawValue?.trim()
			if (key === 'q' && value !== undefined && value !== '') {
				const parsed = Number(value)
				if (Number.isFinite(parsed)) quality = parsed
			}
		}
		if (quality > 0) return true
	}
	return false
}

/**
 * True when an authoritative `ASSETS` 404 for a `GET`/`HEAD` request is a
 * clear subresource miss for a built client script, stylesheet, or sourcemap
 * under `/assets/`, so origin can return a deterministic 404 without invoking
 * the application router. Document navigations, HTML/Markdown negotiation,
 * and ambiguous or noncanonical paths return `false`.
 */
export function shouldShortCircuitMissingBuiltAsset(
	request: Request,
	pathname = new URL(request.url).pathname,
): boolean {
	if (request.method !== 'GET' && request.method !== 'HEAD') return false
	if (!isBuiltClientAssetPathname(pathname)) return false

	const secFetchMode = request.headers
		.get('Sec-Fetch-Mode')
		?.trim()
		.toLowerCase()
	if (secFetchMode && !subresourceFetchModes.has(secFetchMode)) return false

	const secFetchDest = request.headers
		.get('Sec-Fetch-Dest')
		?.trim()
		.toLowerCase()
	if (secFetchDest && !subresourceFetchDests.has(secFetchDest)) return false

	if (prefersMarkdown(request)) return false
	const accept = request.headers.get('Accept')
	if (accept && acceptRequestsDocumentOrMarkdown(accept)) return false

	return true
}

export function createMissingBuiltAssetResponse(method: string): Response {
	return new Response(method === 'HEAD' ? null : '', {
		status: 404,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
			'X-Content-Type-Options': 'nosniff',
		},
	})
}
