import { afterEach, expect, test, vi } from 'vitest'
import {
	publishBuilderArtifactPath,
	publishBuilderDiscoveryPath,
} from '@kody-internal/shared/publish-builder-artifact.ts'
import { servePublishBuilderArtifact } from './builder-artifact.ts'

afterEach(() => vi.unstubAllGlobals())

test('serves the deployed digest and only its immutable artifact from the API origin', async () => {
	const digest = '0'.repeat(64)
	vi.stubGlobal('__KODY_PUBLISH_BUILDER_DIGEST__', digest)
	const fetch = vi.fn(async () => new Response('fixture bytes'))
	const assets = { fetch } as unknown as Env['ASSETS']
	const request = (path: string) => {
		const url = new URL(path, 'https://api.example.test')
		return servePublishBuilderArtifact(new Request(url), url, assets)
	}

	const discovery = await request(publishBuilderDiscoveryPath)
	expect(await discovery?.json()).toEqual({ digest })
	expect(discovery?.headers.get('Cache-Control')).toBe('no-store')
	expect(
		await request(publishBuilderArtifactPath('1'.repeat(64))),
	).toBeUndefined()
	expect(fetch).not.toHaveBeenCalled()

	const artifact = await request(publishBuilderArtifactPath(digest))
	expect(fetch.mock.calls).toHaveLength(1)
	expect(await artifact?.text()).toBe('fixture bytes')
	expect(artifact?.headers.get('Content-Type')).toBe('application/octet-stream')
	expect(artifact?.headers.get('Cache-Control')).toBe(
		'public, max-age=31536000, immutable',
	)
})
