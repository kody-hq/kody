import './package-app-worker/test-globals.ts'
import { expect, test, vi } from 'vitest'
import * as packageAppPublicUrl from '#worker/package-app-public-url.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	buildPackageAppWorker,
	prefetchPackageAppBuild,
} from './package-app.ts'
import { createFixture } from './package-app-serve.test.support.ts'

vi.mock('cloudflare:workers', async (importOriginal) => {
	const actual = await importOriginal<typeof import('cloudflare:workers')>()
	return {
		...actual,
		exports: { ...actual.exports, PackageAppRuntimeBridge: vi.fn() },
	}
})

vi.mock('./published-bundle-artifacts.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('./published-bundle-artifacts.ts')>()),
	loadPublishedBundleArtifactByIdentity: async () => ({
		row: {
			id: 'artifact',
			artifactName: null,
			entryPoint: 'src/app.ts',
			publishedCommit: 'commit-1',
		},
		artifact: {
			mainModule: 'app.js',
			modules: {
				'app.js': 'export default { fetch() { return new Response("ok") } }',
			},
			dependencies: [],
			dynamicDependencies: [],
			publishedCommit: 'commit-1',
		},
	}),
}))

function makeEnv() {
	return {
		APP_DB: {
			prepare: () => ({
				bind: () => ({
					first: async () => null,
					all: async () => ({ results: [] }),
					run: async () => ({}),
				}),
			}),
		},
		APP_LOADER: { get: () => ({ getEntrypoint: () => ({}) }) },
		BUNDLE_ARTIFACTS_KV: { get: async () => null },
	} as unknown as Env
}

test.each([
	[108, 86],
	[73, 68],
])(
	'cold hostname replay with %i ms manifest and %i ms hostname',
	async (manifestMs, hostnameMs) => {
		const delay = (ms: number) =>
			new Promise<void>((resolve) => setTimeout(resolve, ms))
		vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
		try {
			for (const overlap of [false, true]) {
				const env = makeEnv()
				const runtime = {
					callerContext: { user: null } as never,
					servingUsername: 'kody',
					hostedOrigin: 'https://packages.kody.test',
					mount: 'user-subdomain' as const,
				}
				const { source, savedPackage, manifestContent } = createFixture({
					kodyId: `replay-${manifestMs}-${overlap}`,
				})
				const manifestValue = parseAuthoredPackageJson({
					content: manifestContent,
				})
				const input = {
					env,
					runtime,
					source,
					manifest: manifestValue,
					userId: savedPackage.userId,
					savedPackage: {
						...savedPackage,
						publishedCommit: source.published_commit,
						manifestPath: 'package.json',
						sourceRoot: '/',
					},
					baseUrl: 'https://kody.test',
				}
				const startedAt = Date.now()
				const locationStarted = Promise.withResolvers<void>()
				vi.spyOn(
					packageAppPublicUrl,
					'resolvePackageAppRunLocation',
				).mockImplementationOnce(async () => {
					locationStarted.resolve()
					await delay(hostnameMs)
					return { hostedUrl: 'https://custom.example/', appBasePath: '' }
				})
				const request = (async () => {
					await delay(90)
					const resolved = { source, manifest: manifestValue }
					const manifest = delay(manifestMs).then(() => resolved)
					const buildRead = prefetchPackageAppBuild({
						...input,
						runtime,
						publishedCommit: 'commit-1',
						manifest,
						sourceRead: Promise.resolve(source),
						prefetchRootLocation: overlap,
					})
					await buildPackageAppWorker({
						...input,
						...(await manifest),
						buildRead,
					})
					return Date.now() - startedAt
				})()
				await vi.advanceTimersByTimeAsync(90 + manifestMs)
				if (!overlap) {
					await Promise.race([locationStarted.promise, request])
					await vi.advanceTimersByTimeAsync(hostnameMs)
				}
				expect(await request).toBe(90 + manifestMs + (overlap ? 0 : hostnameMs))
				console.info(`cold replay (overlap=${overlap}): ${await request} ms`)
			}
		} finally {
			vi.restoreAllMocks()
			vi.useRealTimers()
		}
	},
)
