import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	consoleWarn,
	silenceExpectedConsoleWarns,
} from '#worker/test-support/console-spies.ts'
import {
	createBundleArtifactsKv,
	createDatabase,
} from '#worker/test-support/jobs-service.ts'
import { linkedArtifactCommitKvPrefix } from './linked-artifact-store.ts'
import { createFixture } from './package-app-serve.test.support.ts'
import {
	createPackageAppWorkerCacheKey,
	prefetchPackageAppBuild,
} from './package-app.ts'
import { buildPackageAppWorkerTemplateKvKey } from './published-runtime-artifacts.ts'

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

test('template index prefetch requires a manifest from the owning tenant and pinned commit', async () => {
	const { savedPackage, source, manifestContent } = createFixture()
	const db = createDatabase()
	const env = {
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: createBundleArtifactsKv(),
	} as unknown as Env
	const prepare = vi.spyOn(db, 'prepare')
	const manifest = parseAuthoredPackageJson({ content: manifestContent })
	const prefetch = (resolvedSource: typeof source) => {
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
			manifest: pending.promise,
			runtime: {
				servingUsername: 'demo-user',
				hostedOrigin: 'https://demo-user.kody.run',
				mount: 'username-path',
			},
		})
		expect(build?.consumePublishedTemplate).toBeTypeOf('function')
		pending.resolve({ manifest, source: resolvedSource })
		return build?.consumePublishedTemplate?.()
	}
	const indexReads = () =>
		prepare.mock.calls.filter(([sql]) =>
			sql.includes('FROM published_bundle_artifacts'),
		)
	await expect(
		prefetch({ ...source, user_id: ownerIdFromStored('other-owner') }),
	).resolves.toBeUndefined()
	await expect(
		prefetch({ ...source, published_commit: 'other-commit' }),
	).resolves.toBeUndefined()
	expect(indexReads()).toHaveLength(0)
	await prefetch(source)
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
