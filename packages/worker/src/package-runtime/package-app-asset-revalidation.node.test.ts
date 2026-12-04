import { expect, test, vi } from 'vitest'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { servePackageAppAssetRequest } from './package-app-assets.ts'

const etag = '"current:public/pack.json"'

function serve(relativePath: string, ifNoneMatch?: string) {
	return servePackageAppAssetRequest({
		request: new Request(`https://demo.kody.run/_assets/${relativePath}`, {
			headers: ifNoneMatch ? { 'If-None-Match': ifNoneMatch } : {},
		}),
		env: {} as Env,
		userId: 'owner',
		manifest: parseAuthoredPackageJson({
			content: JSON.stringify({
				name: '@demo/assets',
				kody: {
					description: 'Asset revalidation fixture',
					app: { entry: './app.ts', assets: 'public' },
				},
			}),
		}),
		savedPackage: {
			id: 'package',
			kodyId: 'assets',
			sourceId: 'source',
			publishedCommit: 'current',
			manifestPath: 'package.json',
			sourceRoot: '/',
		},
		loadSourceFiles: vi.fn(async () => ({ 'public/pack.json': '{"a":1}' })),
		publicHistoryOnly: false,
		publicImmutableAssets: false,
		relativePath,
		appBasePath: '',
		hostedUrl: 'https://demo.kody.run',
	})
}

test('assets revalidate with weak comparison, so the W/ tag the edge sends after compressing gets 304', async () => {
	const first = await serve('pack.json')
	expect(first.status).toBe(200)
	expect(first.headers.get('ETag')).toBe(etag)

	for (const [ifNoneMatch, status] of [
		[etag, 304],
		[`W/${etag}`, 304],
		[`"stale", ${etag}`, 304],
		[`"stale", W/${etag}`, 304],
		['*', 304],
		['"stale"', 200],
		['W/"stale", "current:public/other.json"', 200],
	] as const) {
		const response = await serve('pack.json', ifNoneMatch)
		expect({ ifNoneMatch, status: response.status }).toEqual({
			ifNoneMatch,
			status,
		})
		expect(response.headers.get('ETag')).toBe(etag)
		if (status === 304) expect(await response.text()).toBe('')
	}
})
