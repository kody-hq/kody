import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { vi } from 'vitest'
import type { buildPackageAppWorker } from './package-app.ts'
import type { DynamicWorkerUsageTailProps } from '#worker/usage/dynamic-worker-cpu.ts'

export function createPackageAppTestSource() {
	return {
		id: 'source-1',
		user_id: ownerIdFromStored('user-1'),
		entity_kind: 'package' as const,
		entity_id: 'package-1',
		repo_id: 'repo-1',
		published_commit: 'commit-1' as string | null,
		indexed_commit: null,
		manifest_path: 'package.json',
		source_root: '/',
		last_external_check_at: null,
		external_check_until: null,
		created_at: '2026-04-30T00:00:00.000Z',
		updated_at: '2026-04-30T00:00:00.000Z',
	}
}

export function createPackageAppTestManifest(entry = 'app.js') {
	return {
		name: '@kody/example',
		exports: { '.': `./${entry}` },
		kody: {
			id: 'example',
			description: 'Example package',
			app: {
				entry,
			},
		},
	}
}

export function createPackageAppTestEnv() {
	const getEntrypoint = vi.fn(() => ({
		fetch: vi.fn(async () => new Response('ok')),
	}))
	const loader = {
		load: vi.fn(() => ({ getEntrypoint })),
		get: vi.fn(() => ({ getEntrypoint })),
	}
	const all = async () => ({ results: [] })
	const appDb = {
		prepare: () => ({
			bind: () => ({ first: async () => null, all, run: async () => ({}) }),
		}),
		batch: async () => [],
	}
	const bundleArtifactsKv = { get: async () => null }
	return {
		env: {
			APP_DB: appDb,
			APP_LOADER: loader,
			BUNDLE_ARTIFACTS_KV: bundleArtifactsKv,
		} as unknown as Env,
		loader,
	}
}

export function loaderWorkerOptions(
	loader: { get: ReturnType<typeof vi.fn> },
	call = 0,
) {
	const factory = loader.get.mock.calls[call]?.[1] as
		| (() => {
				env: Record<string, unknown>
				modules: Record<string, string>
				tails?: Array<{ props: DynamicWorkerUsageTailProps }>
		  })
		| undefined
	return factory?.()
}

export function makeArtifact(
	mainSource = 'export default { fetch() { return new Response("ok") } }',
	extra: Record<string, unknown> = {},
) {
	const publishedCommit =
		typeof extra.publishedCommit === 'string'
			? extra.publishedCommit
			: 'commit-1'
	return {
		row: {
			id: 'artifact-row-1',
			artifactName: null,
			entryPoint: 'app.js',
			publishedCommit,
		},
		artifact: {
			mainModule: 'dist/app.js',
			modules: { 'dist/app.js': mainSource },
			dependencies: [],
			dynamicDependencies: [],
			publishedCommit,
			...extra,
		},
	}
}

export const freshBundle = {
	mainModule: 'dist/app.js',
	modules: {
		'dist/app.js':
			'export default { fetch() { return new Response("fresh") } }',
	},
	dependencies: [],
	dynamicDependencies: [],
}

export function sourceFilesFor(manifest = createPackageAppTestManifest()) {
	const entry = manifest.kody.app.entry
	return async () => ({
		'package.json': JSON.stringify(manifest),
		[entry]: 'export default { async fetch() { return new Response("ok") } }',
	})
}

export type BuildInput = Parameters<typeof buildPackageAppWorker>[0]

/** The request of an Owner visiting their own org's app. */
export function appVisitorRequest(key: string) {
	const id = `user-${key}`
	return {
		org: { id, slug: key },
		actor: { userId: id, username: key },
		attribution: { kind: 'user', userId: id },
		credential: {
			kind: 'package-app',
			id: null,
			orgId: id,
			scopes: null,
		},
		membership: { role: 'owner' },
	}
}

/** `key` keeps user/package ids unique so the in-memory build cache never leaks between tests. */
export function makeBuildInput(
	env: Env,
	key: string,
	overrides: Omit<Partial<BuildInput>, 'savedPackage'> & {
		savedPackage?: Partial<BuildInput['savedPackage']>
	} = {},
): BuildInput {
	const { savedPackage, ...rest } = overrides
	return {
		env,
		baseUrl: 'https://example.com',
		userId: ownerIdFromStored(`user-${key}`),
		source: createPackageAppTestSource(),
		manifest: createPackageAppTestManifest(),
		runtime: {
			callerContext: {
				user: {
					userId: `user-${key}`,
					email: `${key}@example.com`,
					displayName: `${key} User`,
				},
				request: appVisitorRequest(key),
			},
		} as never,
		...rest,
		savedPackage: {
			id: `package-${key}`,
			kodyId: `example-${key}`,
			name: `@kody/example-${key}`,
			sourceId: 'source-1',
			publishedCommit: 'commit-1',
			manifestPath: 'package.json',
			sourceRoot: '/',
			...savedPackage,
		},
	}
}
