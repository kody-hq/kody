import { expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	loadPublishedBundleArtifactByIdentity: vi.fn(async () => null),
	persistPublishedBundleArtifact: vi.fn(async () => 'key'),
	getEntitySourceById: vi.fn(),
	buildKodyAppClientBundle: vi.fn(async () => ({
		mainModule: 'client.rebuilt.js',
		modules: { 'client.rebuilt.js': 'export {}' },
		dependencies: [],
		dynamicDependencies: [],
	})),
}))

vi.mock('./published-bundle-artifacts.ts', async (importOriginal) => ({
	...(await importOriginal<object>()),
	loadPublishedBundleArtifactByIdentity:
		mocks.loadPublishedBundleArtifactByIdentity,
	persistPublishedBundleArtifact: mocks.persistPublishedBundleArtifact,
}))
vi.mock('./module-graph-client-bundle.ts', () => ({
	buildKodyAppClientBundle: mocks.buildKodyAppClientBundle,
}))
vi.mock('#worker/repo/entity-sources.ts', () => ({
	getEntitySourceById: mocks.getEntitySourceById,
}))

const { resolvePackageAppClientArtifact } =
	await import('./package-app-assets.ts')

const packageJson = JSON.stringify({
	name: '@owner/repair-app',
	kody: {
		description: 'Client repair fixture',
		app: { entry: './app.ts', client: './client.ts' },
	},
})

function repair(sourceId: string, liveCommit: string) {
	mocks.getEntitySourceById.mockResolvedValue({
		id: sourceId,
		user_id: 'owner',
		published_commit: liveCommit,
		serving_commit: liveCommit,
	})
	return resolvePackageAppClientArtifact({
		env: {} as Env,
		userId: 'owner',
		manifest: {
			name: '@owner/repair-app',
			kody: { app: { entry: './app.ts', client: './client.ts' } },
		} as never,
		savedPackage: {
			id: 'repair-app',
			kodyId: 'repair-app',
			sourceId,
			publishedCommit: 'commit-a',
			manifestPath: 'package.json',
			sourceRoot: '/',
			assetsDigest: null,
		},
		sourceFiles: { 'package.json': packageJson, 'client.ts': 'export {}' },
	})
}

test('a warm app pinned to an older commit rebuilds its client without storing it as the newer release', async () => {
	await expect(repair('src-moved', 'commit-b')).resolves.toMatchObject({
		mainModule: 'client.rebuilt.js',
	})
	expect(mocks.persistPublishedBundleArtifact).not.toHaveBeenCalled()
})

test('a same-commit client repair is still persisted', async () => {
	await repair('src-same', 'commit-a')
	expect(mocks.persistPublishedBundleArtifact).toHaveBeenCalledWith(
		expect.objectContaining({
			kind: 'app-client',
			source: expect.objectContaining({ published_commit: 'commit-a' }),
		}),
	)
})
