import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { upsertPublishedBundleArtifactRow } from '#worker/repo/published-bundle-artifacts-repo.ts'
import {
	consoleInfo,
	consoleWarn,
	silenceExpectedConsoleWarns,
} from '#worker/test-support/console-spies.ts'
import {
	createBundleArtifactsKv,
	createDatabase,
	insertPublishedEntitySource,
} from '#worker/test-support/jobs-service.ts'
import { linkedArtifactCommitKvPrefix } from './linked-artifact-store.ts'
import { createFixture } from './package-app-serve.test.support.ts'
import {
	createPackageAppWorkerCacheKey,
	prefetchPackageAppBuild,
} from './package-app.ts'
import { preparePublishedBundleArtifactPersist } from './published-bundle-artifact-persist.ts'
import {
	buildPackageAppWorkerTemplateKvKey,
	writePublishedBundleArtifact,
} from './published-runtime-artifacts.ts'

test('createPackageAppWorkerCacheKey varies by mount and requires a published commit', () => {
	const base = {
		userId: ownerIdFromStored('org-1'),
		orgSlug: 'acme',
		packageId: 'pkg-1',
		kodyId: 'demo',
		sourceId: 'src-1',
		publishedCommit: 'commit-1',
		baseUrl: 'https://kody.dev',
		appBasePath: '/@acme/demo',
		hostedUrl: 'https://kody.dev/@acme/demo',
	}
	const first = createPackageAppWorkerCacheKey(base)
	expect(
		createPackageAppWorkerCacheKey({ ...base, appBasePath: '/other' }),
	).not.toBe(first)
	expect(
		createPackageAppWorkerCacheKey({
			...base,
			hostedUrl: 'https://custom.example',
		}),
	).not.toBe(first)
	expect(
		createPackageAppWorkerCacheKey({ ...base, publishedCommit: null }),
	).toBe(null)
})

test('template index prefetch starts before the manifest only for the owning tenant and pinned commit', async () => {
	const { savedPackage, source, manifestContent } = createFixture()
	const db = createDatabase()
	const env = {
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: createBundleArtifactsKv(),
	} as unknown as Env
	const prepare = vi.spyOn(db, 'prepare')
	const manifest = parseAuthoredPackageJson({ content: manifestContent })
	const prefetch = async (
		resolvedSource: typeof source,
		expectedReads: number,
	) => {
		const pending = Promise.withResolvers<{
			manifest: typeof manifest
			source: typeof source
		}>()
		const build = prefetchPackageAppBuild({
			env,
			baseUrl: 'https://kody.dev',
			userId: savedPackage.userId,
			savedPackage,
			publishedCommit: source.published_commit,
			sourceRead: Promise.resolve(resolvedSource),
			manifest: pending.promise,
			runtime: {
				servingUsername: 'demo-user',
				hostedOrigin: 'https://demo-user.kody.run',
				mount: 'username-path',
			},
		})
		expect(build?.consumePublishedTemplate).toBeTypeOf('function')
		await Promise.resolve()
		expect(indexReads()).toHaveLength(expectedReads)
		pending.resolve({ manifest, source: resolvedSource })
		return build?.consumePublishedTemplate?.()
	}
	const indexReads = () =>
		prepare.mock.calls.filter(([sql]) =>
			sql.includes('FROM published_bundle_artifacts'),
		)
	await expect(
		prefetch({ ...source, user_id: ownerIdFromStored('other-owner') }, 0),
	).resolves.toBeUndefined()
	await expect(
		prefetch({ ...source, published_commit: 'other-commit' }, 0),
	).resolves.toBeUndefined()
	expect(indexReads()).toHaveLength(0)
	await prefetch(source, 1)
	expect(indexReads()).toHaveLength(1)
})

test.each(['abandoned', 'consumed'] as const)(
	'a missing linked artifact warns only when a prefetched template is consumed (%s)',
	async (mode) => {
		const { savedPackage, source, manifestContent } = createFixture()
		const kv = createBundleArtifactsKv()
		const env = {
			APP_DB: createDatabase(),
			BUNDLE_ARTIFACTS_KV: kv,
		} as unknown as Env
		const serverTiming: Array<{ name: string; durationMs: number }> = []
		const identity = {
			sourceId: source.id,
			publishedCommit: source.published_commit,
		}
		const reference = { prefix: 'linked-dependency', sha256: 'a'.repeat(64) }
		await kv.put(
			buildPackageAppWorkerTemplateKvKey(identity),
			JSON.stringify({
				...identity,
				modules: {},
				linkedArtifacts: [reference],
			}),
		)
		const get = vi.spyOn(kv, 'get')
		const warning = 'published-bundle-linked-artifact-missing'
		silenceExpectedConsoleWarns([warning])
		const build = prefetchPackageAppBuild({
			env,
			baseUrl: 'https://kody.dev',
			userId: savedPackage.userId,
			savedPackage,
			publishedCommit: source.published_commit,
			manifest: Promise.resolve({
				source,
				manifest: parseAuthoredPackageJson({ content: manifestContent }),
			}),
			serverTiming,
			runtime: {
				servingUsername: 'demo-user',
				hostedOrigin: 'https://demo-user.kody.run',
				mount: 'username-path',
			},
		})
		await vi.waitFor(() =>
			expect(serverTiming).toContainEqual(
				expect.objectContaining({ name: 'appTemplate' }),
			),
		)
		expect(get).toHaveBeenCalledWith(
			linkedArtifactCommitKvPrefix(identity) + reference.sha256,
			'json',
		)
		expect(consoleWarn).not.toHaveBeenCalled()
		if (mode === 'consumed') {
			await expect(build?.consumePublishedTemplate?.()).resolves.toEqual({
				bundled: null,
				client: null,
			})
			expect(consoleWarn).toHaveBeenCalledExactlyOnceWith(warning, {
				...identity,
				...reference,
			})
		}
	},
)

test.each(['abandoned', 'consumed'] as const)(
	'legacy template repair warns only when a prefetched template is consumed (%s)',
	async (mode) => {
		const { savedPackage, source, manifestContent } = createFixture()
		const db = createDatabase()
		const kv = createBundleArtifactsKv()
		const env = { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as unknown as Env
		const serverTiming: Array<{ name: string; durationMs: number }> = []
		const mainModule = 'dist/app.js'
		const globalModule = 'dist/global.js'
		const malformedModule = 'dist/malformed.js'
		const modules = {
			[mainModule]:
				'const __kodyPreBindingBoundFetch = 1; export const run = () => fetch("x");',
			[globalModule]:
				'const fetch = () => {}; const __kodyPreBindingGlobalReadFetch = 1; export const run = () => globalThis.fetch("x");',
			[malformedModule]: 'export const run = ( => globalThis.fetch("x")',
		}
		const manifest = parseAuthoredPackageJson({ content: manifestContent })
		const prepared = await preparePublishedBundleArtifactPersist({
			env,
			userId: savedPackage.userId,
			source,
			kind: 'app',
			entryPoint: 'src/app.ts',
			mainModule,
			modules,
			dependencies: [],
			packageContext: {
				packageId: savedPackage.id,
				sourceId: source.id,
				kodyId: savedPackage.kodyId,
			},
		})
		if (!prepared) throw new Error('Expected a published template fixture')
		await insertPublishedEntitySource({
			db,
			userId: savedPackage.userId,
			sourceId: source.id,
			entityId: savedPackage.id,
			publishedCommit: source.published_commit,
		})
		await upsertPublishedBundleArtifactRow(env.APP_DB, prepared.rowInput)
		await writePublishedBundleArtifact({
			env,
			kvKey: prepared.kvKey,
			artifact: { ...prepared.artifact, packageBindingRewrite: undefined },
		})
		silenceExpectedConsoleWarns([/pre_binding_module_unrepaired/])
		const build = prefetchPackageAppBuild({
			env,
			baseUrl: 'https://kody.dev',
			userId: savedPackage.userId,
			savedPackage,
			publishedCommit: source.published_commit,
			manifest: Promise.resolve({ source, manifest }),
			serverTiming,
			runtime: {
				servingUsername: 'demo-user',
				hostedOrigin: 'https://demo-user.kody.run',
				mount: 'username-path',
			},
		})
		await vi.waitFor(() =>
			expect(serverTiming).toContainEqual(
				expect.objectContaining({ name: 'appTemplate' }),
			),
		)
		const parseDiagnostics = () =>
			consoleInfo.mock.calls
				.map(([message]) => String(message))
				.filter((message) => message.includes('-parse"'))
				.map((message) => JSON.parse(message).label)
		expect(consoleWarn).not.toHaveBeenCalled()
		expect(parseDiagnostics()).toEqual([])
		if (mode === 'consumed') {
			await expect(build?.consumePublishedTemplate?.()).resolves.toMatchObject({
				bundled: { mainModule, modules },
				client: null,
			})
			expect(
				consoleWarn.mock.calls.map(([message]) => JSON.parse(String(message))),
			).toEqual(
				[mainModule, malformedModule, globalModule].map((modulePath) => ({
					event: 'pre_binding_module_unrepaired',
					sourceId: source.id,
					modulePath,
					reason:
						modulePath === malformedModule
							? 'parse-failed'
							: 'creator-name-collision',
				})),
			)
			expect(parseDiagnostics()).toEqual([
				'collect-top-level-fetch-collision-names-parse',
				'collect-global-object-fetch-reads-parse',
			])
		}
	},
)
