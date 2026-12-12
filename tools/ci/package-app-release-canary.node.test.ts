import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { expect, test } from 'vitest'
import { bundleModules } from './worker-skew.ts'

const root = process.env.KODY_TEST_APP_RELEASE_BUNDLE
test.skipIf(!root)(
	'the built front reaches private compute over RPC and only serves health in canary mode',
	async () => {
		const common = {
			compatibilityDate: '2026-10-01',
			compatibilityFlags: ['nodejs_compat'],
		}
		const mf = new Miniflare(
			convertV4MiniflareOptions({
				workers: [
					{
						...common,
						name: 'front',
						modules: await bundleModules(
							root + '/front',
							'package-app-front.js',
						),
						modulesRoot: root + '/front',
						bindings: {
							PACKAGE_APP_COMPUTE_CANARY: 'true',
							SENTRY_ENVIRONMENT: 'preview',
							APP_COMMIT_SHA: 'tested',
						},
						serviceBindings: {
							APP_COMPUTE: { name: 'compute', entrypoint: 'AppCompute' },
						},
					},
					{
						...common,
						name: 'compute',
						modules: await bundleModules(
							root + '/compute',
							'app-compute-worker.js',
						),
						modulesRoot: root + '/compute',
						kvNamespaces: ['BUNDLE_ARTIFACTS_KV'],
						r2Buckets: ['PACKAGE_WASM'],
					},
				],
			}),
		)
		try {
			const response = await mf.dispatchFetch(
				'https://fixture.test/__runtime/health',
			)
			expect(response.status).toBe(200)
			expect(await response.json()).toMatchObject({
				status: 'ok',
				commitSha: 'tested',
			})
			expect(
				(await mf.dispatchFetch('https://fixture.test/packages/test')).status,
			).toBe(404)
		} finally {
			await mf.dispose()
		}
	},
	30_000,
)
