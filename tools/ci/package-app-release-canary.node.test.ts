import { readFile } from 'node:fs/promises'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { expect, test } from 'vitest'
import type { AppCompute } from '../../packages/worker/src/app-compute-worker.ts'
import type { RuntimeWorkerService } from '../../packages/worker/src/runtime-worker.ts'
import { bundleModules } from './worker-skew.ts'

const root = process.env.KODY_TEST_APP_RELEASE_BUNDLE
test.skipIf(!root).each([true, false])(
	'the built front dispatches to the expected handlers (canary: %s)',
	async (canary) => {
		const frontModules = await bundleModules(
			root + '/front',
			'package-app-front.js',
		)
		expect(
			frontModules.some(({ path }) =>
				path.endsWith('/mcp/capabilities/capability-manifest.generated.mjs'),
			),
		).toBe(false)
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
						modules: frontModules,
						modulesRoot: root + '/front',
						bindings: {
							PACKAGE_APP_COMPUTE_CANARY: String(canary),
							SENTRY_ENVIRONMENT: 'production',
							APP_COMMIT_SHA: 'tested',
							APP_BASE_URL: 'https://fixture.test',
							PACKAGE_APP_BASE_URL: 'https://fixture-apps.test',
							...(!canary ? { COOKIE_SECRET: 'fixture-cookie' } : {}),
						},
						serviceBindings: {
							APP_COMPUTE: { name: 'compute', entrypoint: 'AppCompute' },
							...(!canary && {
								RUNTIME_WORKER: {
									name: 'runtime',
									entrypoint: 'RuntimeWorkerService',
								},
							}),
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
					...(!canary
						? [
								{
									...common,
									name: 'runtime',
									modules: await bundleModules(
										root + '/runtime',
										'runtime-worker.js',
									),
									modulesRoot: root + '/runtime',
								},
							]
						: []),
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
				cookieSecretConfigured: !canary,
			})
			if (!canary) {
				const { RUNTIME_WORKER } = await mf.getBindings<{
					RUNTIME_WORKER: Service<RuntimeWorkerService>
				}>('front')
				expect(
					(await RUNTIME_WORKER.readBuiltinCapabilityManifest())
						.capabilityManifest.domains.length,
				).toBeGreaterThan(0)
				expect(
					await RUNTIME_WORKER.invokePackageAppCapability({
						name: 'not-a-capability',
						args: {},
						callerContext: {
							baseUrl: 'https://fixture.test',
							executionOrigin: undefined,
							storageContext: null,
							repoContext: null,
							request: null,
						},
						boundPackageId: null,
						packageStorageGrantIds: [],
						prodPreview: false,
					}),
				).toEqual({ ok: true, value: { found: false } })
			}
			if (canary) {
				expect(
					(await mf.dispatchFetch('https://fixture.test/packages/test')).status,
				).toBe(404)
			}
			const hostHealth = await mf.dispatchFetch(
				'https://fixture-user.fixture-apps.test/-/health?format=json',
			)
			expect(hostHealth.status).toBe(canary ? 404 : 200)
			if (!canary)
				expect(hostHealth.headers.get('X-App-Commit-Sha')).toBe('tested')
			if (!canary) {
				const { APP_COMPUTE } = await mf.getBindings<{
					APP_COMPUTE: Service<AppCompute>
				}>('front')
				const fileId = '918ee113-0673-4bae-9661-2a53c5587943'
				const pptx = new Uint8Array(
					await readFile(
						new URL('../../e2e/fixtures/files/launch.pptx', import.meta.url),
					),
				)
				const powerpoint = await APP_COMPUTE.importPowerPoint(
					fileId,
					new Response(pptx).body!,
				)
				expect(powerpoint.ok).toBe(true)
				if (powerpoint.ok) {
					expect(await new Response(powerpoint.value).json()).toMatchObject({
						presentation: {
							slides: [{ title: 'Launch review' }, { title: 'Next steps' }],
						},
					})
				}
				await expect(
					APP_COMPUTE.importPowerPoint(fileId, new Response('invalid').body!),
				).resolves.toEqual({
					ok: false,
					message: 'Invalid ZIP archive.',
				})
				const hyperframes = await APP_COMPUTE.importHyperFrames(
					fileId,
					Response.json({
						html: '<div data-composition-id="intro" data-label="Welcome"></div><script type="application/hyperframes-slideshow+json">{"slides":[{"sceneId":"intro","fragments":[0]}]}</script>',
					}).body!,
				)
				expect(hyperframes.ok).toBe(true)
				if (hyperframes.ok) {
					expect(await new Response(hyperframes.value).json()).toMatchObject({
						presentation: { slides: [{ title: 'Welcome', sceneId: 'intro' }] },
					})
				}
			}
		} finally {
			await mf.dispose()
		}
	},
	30_000,
)
