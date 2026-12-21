import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { afterEach, expect, test, vi } from 'vitest'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import type { FetchGatewayProps } from '#worker/fetch-gateway-props.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import {
	matchPackageAppSelfAssetRequest,
	type PackageAppSelfAssets,
} from './package-app-self-assets.ts'

const liveSource = vi.hoisted(() => ({
	current: {
		published_commit: 'commit-1',
		serving_commit: 'commit-1',
		assets_manifest_digest: 'digest-1',
	} as Record<string, unknown>,
	reads: 0,
}))

vi.mock('#worker/package-invocations/module-artifacts.ts', () => ({
	loadInvokeManifestSource: async () => {
		liveSource.reads++
		return liveSource.current as unknown as EntitySourceRow
	},
}))

const { runKodyGatewayFetch } = await import('#mcp/fetch-gateway.ts')

const overloaded = () =>
	new Error(
		'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
	)

function selfAssets(
	input: Partial<Pick<PackageAppSelfAssets, 'origin' | 'appBasePath'>> = {},
): PackageAppSelfAssets {
	return {
		origin: input.origin ?? 'https://site.example',
		appBasePath: input.appBasePath ?? '',
		ownerId: 'owner',
		baseUrl: 'https://kody.example',
		savedPackage: {
			id: 'pkg',
			kodyId: 'website',
			sourceId: 'src',
			publishedCommit: 'commit-1',
			manifestPath: 'package.json',
			sourceRoot: '/',
			assetsDigest: 'digest-1',
		},
		manifest: parseAuthoredPackageJson({
			content: JSON.stringify({
				name: '@site/website',
				kody: {
					description: 'Self asset fixture',
					app: {
						entry: './app.ts',
						assets: { directory: 'public', immutable: ['assets'] },
					},
				},
			}),
		}),
	}
}

/**
 * R2 with one asset release per digest. D1 answers only the cached
 * public-release check; every other query fails as overloaded.
 */
function fixture() {
	const files: Record<string, Record<string, string>> = {
		'digest-1': { 'index.html': '<h1>home</h1>', 'images/a.jpg': 'jpeg-1' },
		'digest-2': { 'index.html': '<h1>new home</h1>' },
	}
	const sha = (digest: string, path: string) =>
		`${digest}-${path}`.replace(/[^a-z0-9-]/gi, '_')
	const r2Get = vi.fn(async (key: string) => {
		const manifest = /manifests\/(.+)$/.exec(key)?.[1]
		if (manifest) {
			const release = files[manifest]
			if (!release) return null
			return {
				json: async () => ({
					immutable: ['assets'],
					files: Object.entries(release).map(([path, body]) => ({
						path,
						sha256: sha(manifest, path),
						bytes: body.length,
						type: path.endsWith('.html')
							? 'text/html; charset=utf-8'
							: 'image/jpeg',
					})),
				}),
			}
		}
		for (const [digest, release] of Object.entries(files)) {
			for (const [path, body] of Object.entries(release)) {
				if (key.endsWith('/' + sha(digest, path)))
					return { body: new Response(body).body }
			}
		}
		return null
	})
	const prepare = vi.fn((sql: string) => {
		if (!sql.includes('s.assets_manifest_digest=?')) throw overloaded()
		return { bind: () => ({ first: async () => ({ 1: 1 }) }) }
	})
	const upstream = vi.fn(async () => new Response('from network'))
	vi.stubGlobal('fetch', upstream)
	const env = {
		APP_DB: { prepare },
		REPO_SESSION_BLOBS: { get: r2Get },
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
		SENTRY_ENVIRONMENT: 'test',
	} as unknown as Env
	const props = (assets: PackageAppSelfAssets | null): FetchGatewayProps => ({
		baseUrl: 'https://kody.example',
		userId: ownerIdFromStored('owner'),
		email: null,
		request: null,
		storageContext: null,
		packageAppSelfAssets: assets,
	})
	return { env, props, prepare, upstream, r2Get }
}

afterEach(() => {
	vi.unstubAllGlobals()
	liveSource.current = {
		published_commit: 'commit-1',
		serving_commit: 'commit-1',
		assets_manifest_digest: 'digest-1',
	}
	liveSource.reads = 0
})

test('matches only GET/HEAD reads of this mount’s own _assets on its own origin', () => {
	const custom = selfAssets()
	const match = (url: string, method = 'GET', assets = custom) =>
		matchPackageAppSelfAssetRequest(assets, new Request(url, { method }))
	expect(match('https://site.example/_assets/index.html')).toBe('index.html')
	expect(match('https://site.example/_assets/blog/index.html', 'HEAD')).toBe(
		'blog/index.html',
	)
	expect(match('https://site.example/_assets/images/a%20b.jpg')).toBe(
		'images/a b.jpg',
	)
	expect(match('https://site.example/_assets/x', 'POST')).toBeNull()
	expect(match('https://site.example/index.html')).toBeNull()
	expect(match('https://site.example/_assets/')).toBeNull()
	expect(match('https://other.example/_assets/index.html')).toBeNull()
	expect(match('http://site.example/_assets/index.html')).toBeNull()
	const mounted = selfAssets({
		origin: 'https://acme.kody.run',
		appBasePath: '/website',
	})
	expect(
		match('https://acme.kody.run/website/_assets/a.css', 'GET', mounted),
	).toBe('a.css')
	expect(
		match('https://acme.kody.run/other/_assets/a.css', 'GET', mounted),
	).toBeNull()
	expect(
		match('https://acme.kody.run/_assets/a.css', 'GET', mounted),
	).toBeNull()
})

test('an app reading its own assets stays off the network and takes one cached release check while D1 is overloaded', async () => {
	const { env, props, prepare, upstream } = fixture()
	const fetchAsset = (path: string, init?: RequestInit) =>
		runKodyGatewayFetch({
			env,
			props: props(selfAssets()),
			request: new Request(`https://site.example/_assets/${path}`, init),
		})
	const page = await fetchAsset('index.html')
	expect(page.status).toBe(200)
	await expect(page.text()).resolves.toBe('<h1>home</h1>')
	const image = await fetchAsset('images/a.jpg')
	await expect(image.text()).resolves.toBe('jpeg-1')
	const head = await fetchAsset('index.html', { method: 'HEAD' })
	expect(head.status).toBe(200)
	// A scanner probe the app turns into a 404 stays in process too.
	expect((await fetchAsset('.env/index.html')).status).toBe(404)
	expect((await fetchAsset('wp-login.php')).status).toBe(404)
	// One release check for every read above: it is cached per isolate.
	expect(prepare).toHaveBeenCalledTimes(1)
	expect(upstream).not.toHaveBeenCalled()
})

test('a burst of self-asset reads costs at most one D1 query', async () => {
	const { env, props, prepare, upstream } = fixture()
	const paths = ['index.html', 'images/a.jpg', 'missing.html', '@vite/env']
	const responses = await Promise.all(
		Array.from({ length: 200 }, (_, index) =>
			runKodyGatewayFetch({
				env,
				props: props(selfAssets()),
				request: new Request(
					`https://site.example/_assets/${paths[index % paths.length]}`,
				),
			}),
		),
	)
	expect(responses.filter((response) => response.status >= 500)).toEqual([])
	expect(prepare.mock.calls.length).toBeLessThanOrEqual(1)
	expect(upstream).not.toHaveBeenCalled()
})

test('a new asset release at the same commit is served from the live source row', async () => {
	const { env, props } = fixture()
	liveSource.current = {
		...liveSource.current,
		assets_manifest_digest: 'digest-2',
	}
	const response = await runKodyGatewayFetch({
		env,
		props: props(selfAssets()),
		request: new Request('https://site.example/_assets/index.html'),
	})
	await expect(response.text()).resolves.toBe('<h1>new home</h1>')
	// A newer serving commit belongs to a new build: keep this build's release.
	liveSource.current = {
		published_commit: 'commit-2',
		serving_commit: 'commit-2',
		assets_manifest_digest: 'digest-2',
	}
	const pinned = await runKodyGatewayFetch({
		env,
		props: props(selfAssets()),
		request: new Request('https://site.example/_assets/index.html'),
	})
	await expect(pinned.text()).resolves.toBe('<h1>home</h1>')
})

test('other hosts and apps without self assets keep the outbound path', async () => {
	const { env, props, upstream } = fixture()
	// Usage metering on the outbound path warns that D1 is down.
	consoleWarn.mockImplementation(() => {})
	const other = await runKodyGatewayFetch({
		env,
		props: props(selfAssets()),
		request: new Request('https://other.example/_assets/index.html'),
	})
	// The outbound path consumes the daily quota first, which reads D1 here.
	expect(other.status).toBeGreaterThanOrEqual(400)
	expect(liveSource.reads).toBe(0)
	const none = await runKodyGatewayFetch({
		env,
		props: props(null),
		request: new Request('https://site.example/_assets/index.html'),
	})
	expect(none.status).toBeGreaterThanOrEqual(400)
	expect(liveSource.reads).toBe(0)
	expect(upstream).not.toHaveBeenCalled()
})
