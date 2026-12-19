import { readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { expect, test } from 'vitest'
import {
	createMissingBuiltAssetResponse,
	isBuiltClientAssetPathname,
	requestSkipsAssetProbe,
	shouldShortCircuitMissingBuiltAsset,
} from './static-asset-probe.ts'

const publicDirectory = join(import.meta.dirname, '../public')

function listPublicFiles(directory: string): Array<string> {
	const files: Array<string> = []
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const path = join(directory, entry.name)
		if (entry.isDirectory()) {
			files.push(...listPublicFiles(path))
			continue
		}
		files.push(path)
	}
	return files
}

test('route-owned prefixes skip the ASSETS probe', () => {
	const pathnames = [
		'/account',
		'/account/billing',
		'/@acme',
		'/@acme/-/jobs',
		'/@acme/-/repositories',
		'/mcp',
		'/api/me',
		'/oauth/authorize',
		'/oauth/callback',
		'/connectors/legacy',
		'/login',
		'/docs/llms.txt',
	]
	expect(
		pathnames.filter((pathname) => !requestSkipsAssetProbe(pathname)),
	).toEqual([])
})

test('public files and client bundles still probe ASSETS', () => {
	const publicPaths = listPublicFiles(publicDirectory)
		.map(
			(filePath) =>
				`/${relative(publicDirectory, filePath).split(sep).join('/')}`,
		)
		// Cloudflare reads `_headers` as response-header rules and never serves it.
		.filter((pathname) => pathname !== '/_headers')
	expect(publicPaths.length).toBeGreaterThan(10)
	const probedPaths = [
		...publicPaths,
		'/',
		'/styles.css',
		'/client-entry.js',
		'/assets/index-abc123.js',
		'/favicon.ico',
		'/favicon.svg',
		'/favicon-16x16.png',
		'/favicon-32x32.png',
		'/favicon-16x16-dark.png',
		'/favicon-32x32-dark.png',
		'/fonts/bricolage-grotesque-latin.woff2',
		'/images/kody-mark.png',
		'/images/brand/kody-mark-white.svg',
		'/images/brand/kody-mark-outlined.svg',
		'/images/brand/kody-mark-solid-dark.png',
		'/images/brand/kody-mark-outlined-solid-light.png',
		'/images/brand/kody-logo-outlined.svg',
		'/images/brand/kody-logo-outlined.png',
		'/bimi/kody-mark.svg',
	]
	expect(
		probedPaths.filter((pathname) => requestSkipsAssetProbe(pathname)),
	).toEqual([])
})

test.each([
	['/new-feature/page', true],
	['/@kent/-/activity', true],
	['/feature-scenes/packages.css', false],
	['/office-viewers/docx-123456789abc.js', false],
	['/office-preview/team/docx', true],
	['/file-assets/team/00000000-0000-4000-8000-000000000001', true],
] as const)('checks asset probing for %s', (request, expected) => {
	expect(requestSkipsAssetProbe(request)).toBe(expected)
})

test.each([
	['/assets/lab-Qf9pZks8.js', true],
	['/assets/lab-Qf9pZks8.js.map', true],
	['/assets/lab-Qf9pZks8.mjs', true],
	['/assets/lab-Qf9pZks8.mjs.map', true],
	['/assets/lab-Qf9pZks8.cjs', true],
	['/assets/lab-Qf9pZks8.cjs.map', true],
	['/assets/styles-abc123.css', true],
	['/assets/styles-abc123.css.map', true],
	['/assets/_app-Qf9pZks8.js', true],
	['/assets/$orgSlug-Qf9pZks8.js', true],
	// Malformed, noncanonical, or non-built-asset paths
	['/assets/', false],
	['/assets/.js', false],
	['/assets/..js', false],
	['/assets/foo..bar.js', false],
	['/assets/sub/chunk-abc123.js', false],
	['/assets//chunk-abc123.js', false],
	['/assets/chunk-abc123.js/', false],
	['/assets/%2e%2e/chunk-abc123.js', false],
	['/assets/chunk%2fabc.js', false],
	['/assets/chunk\\abc.js', false],
	['/ASSETS/lab-Qf9pZks8.js', false],
	['/assets/index.html', false],
	['/assets/logo.png', false],
	['/assets/manifest.json', false],
	['/assets/chunk.map', false],
	// Reserved dynamic / non-/assets/ namespaces
	['/images/blog/hero.png', false],
	['/og/default.png', false],
	['/@acme/demo/assets/logo.png', false],
	['/community/listing-1/assets/logo.png', false],
	['/file-assets/acme/00000000-0000-4000-8000-000000000001', false],
	['/shared-file-assets/acme/root/token/item', false],
	['/office-viewers/docx-123456789abc.js', false],
	['/robots.txt', false],
	['/client-entry.js', false],
	['/styles.css', false],
] as const)(
	'classifies built client asset pathname %s as %s',
	(pathname, expected) => {
		expect(isBuiltClientAssetPathname(pathname)).toBe(expected)
	},
)

test('short-circuits clear missing built asset subresource requests', () => {
	const cases = [
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js', {
			headers: {
				Accept: '*/*',
				'Sec-Fetch-Dest': 'script',
				'Sec-Fetch-Mode': 'cors',
			},
		}),
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js?v=1', {
			headers: {
				Accept: '*/*',
				'Sec-Fetch-Dest': 'script',
				'Sec-Fetch-Mode': 'no-cors',
			},
		}),
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js.map', {
			headers: { Accept: '*/*' },
		}),
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js.map', {
			headers: { 'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Mode': 'cors' },
		}),
		new Request('https://test.kody.dev/assets/styles-abc123.css', {
			headers: {
				Accept: 'text/css,*/*;q=0.1',
				'Sec-Fetch-Dest': 'style',
				'Sec-Fetch-Mode': 'no-cors',
			},
		}),
		new Request('https://test.kody.dev/assets/styles-abc123.css.map'),
		new Request('https://test.kody.dev/assets/worker-abc123.js', {
			headers: { 'Sec-Fetch-Dest': 'worker', 'Sec-Fetch-Mode': 'same-origin' },
		}),
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js', {
			method: 'HEAD',
			headers: { Accept: '*/*' },
		}),
	]
	for (const request of cases) {
		expect(shouldShortCircuitMissingBuiltAsset(request)).toBe(true)
	}
})

test('preserves document navigation, HTML/Markdown negotiation, and non-safe methods', () => {
	const preserved = [
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js', {
			headers: {
				Accept:
					'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
				'Sec-Fetch-Mode': 'navigate',
				'Sec-Fetch-Dest': 'document',
			},
		}),
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js', {
			headers: { Accept: '*/*', 'Sec-Fetch-Mode': 'navigate' },
		}),
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js', {
			headers: { Accept: '*/*', 'Sec-Fetch-Dest': 'document' },
		}),
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js', {
			headers: { Accept: '*/*', 'Sec-Fetch-Dest': 'iframe' },
		}),
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js', {
			headers: { Accept: 'text/html' },
		}),
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js', {
			headers: { Accept: 'application/xhtml+xml' },
		}),
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js', {
			headers: { Accept: 'text/markdown' },
		}),
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js', {
			headers: { Accept: 'text/markdown, */*;q=0.1' },
		}),
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js', {
			headers: { Accept: 'text/*' },
		}),
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js', {
			headers: { Accept: 'text/html;q=0, */*;q=0.8' },
		}),
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js', {
			method: 'POST',
			headers: { Accept: '*/*' },
		}),
	]
	for (const request of preserved) {
		expect(shouldShortCircuitMissingBuiltAsset(request)).toBe(false)
	}
})

test('builds deterministic no-store nosniff 404 responses with no body on HEAD', async () => {
	const getResponse = createMissingBuiltAssetResponse('GET')
	expect(getResponse.status).toBe(404)
	expect(getResponse.headers.get('Cache-Control')).toBe('no-store')
	expect(getResponse.headers.get('X-Content-Type-Options')).toBe('nosniff')
	expect(getResponse.headers.get('Content-Type')).toBe(
		'text/plain; charset=utf-8',
	)
	expect(await getResponse.text()).toBe('')

	const headResponse = createMissingBuiltAssetResponse('HEAD')
	expect(headResponse.status).toBe(404)
	expect(headResponse.headers.get('Cache-Control')).toBe('no-store')
	expect(headResponse.headers.get('X-Content-Type-Options')).toBe('nosniff')
	expect(headResponse.body).toBeNull()
})
