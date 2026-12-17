import type * as VerifyModule from './verify.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import {
	publishOffloadLimits,
	uploadedBuildPersistBatchBytes,
} from './policy.ts'
import { publishBuilderVersion } from './types.ts'

const commit = 'c'.repeat(40)
const chunkSha = 'd'.repeat(64)
const finished = vi.fn(async (_input: unknown) => {})
function documentWith(target: Record<string, unknown>) {
	return {
		builderVersion: publishBuilderVersion,
		commit,
		files: [],
		targets: [target],
	} as Record<string, unknown>
}
const jsonModuleTarget = {
	kind: 'app-client',
	bundleKind: 'app-client',
	artifactName: null,
	entryPoint: 'src/client.ts',
	mainModule: 'data.json',
	modules: {
		'data.json': { sha256: chunkSha, size: 16, chunks: [chunkSha] },
	},
}
const state: { origin: string; document: Record<string, unknown> } = {
	origin: 'cli',
	document: documentWith(jsonModuleTarget),
}
beforeEach(() => {
	state.origin = 'cli'
	state.document = documentWith(jsonModuleTarget)
	finished.mockClear()
})

vi.mock('./flag.ts', () => ({ buildProvidersEnabled: async () => true }))
vi.mock('./store.ts', () => ({
	getPublishBuild: async () => ({
		id: 'pb_1',
		source_id: 'src_1',
		commit_sha: commit,
		origin: state.origin,
		status: 'sealed',
		context_name: null,
		document_sha256: 'e'.repeat(64),
	}),
	readPublishBuildDocument: async () => ({ kind: 'ok', value: state.document }),
	finishPublishBuild: (input: unknown) => finished(input),
	publishBuildBlobKey: (buildId: string, sha: string) =>
		`publish-builds/${buildId}/blobs/${sha}`,
}))
vi.mock('./verify.ts', async (importOriginal) => ({
	...(await importOriginal<typeof VerifyModule>()),
	assertSupportedBuilderVersion: () => {},
	verifySourceManifest: async () => {},
	selectUploadedTargets: (input: { expected: Array<unknown> }) =>
		input.expected.map((target) => ({
			target,
			uploaded: (state.document.targets as Array<unknown>)[0],
		})),
}))
const persistTargets = vi.hoisted(() =>
	vi.fn(async (_input: { targets: Array<unknown> }) => []),
)
vi.mock('#worker/package-runtime/published-bundle-artifact-persist.ts', () => ({
	persistPublishedPackageArtifactTargets: persistTargets,
}))
vi.mock('#worker/package-runtime/module-graph-workspace.ts', () => ({
	resolveKodyDependenciesForEntryPoint: vi.fn(async () => []),
}))
vi.mock('./link-dependencies.ts', () => ({
	collectLinkedPackageImports: vi.fn(async () => new Map()),
	linkUploadedPackageImports: vi.fn(),
}))

const { persistUploadedPublishBuildTargets } =
	await import('./persist-uploaded.ts')

function persist(bucket: unknown) {
	return persistUploadedPublishBuildTargets({
		env: { APP_DB: {}, REPO_SESSION_BLOBS: bucket } as never,
		buildId: 'pb_1',
		baseUrl: 'https://kody.test',
		userId: 'user_1',
		source: { id: 'src_1' } as never,
		savedPackage: { id: 'pkg_1' } as never,
		publishedCommit: commit,
		sourceFiles: {},
		targets: [
			{
				kind: 'app-client',
				bundleKind: 'app-client',
				entryPoint: 'src/client.ts',
			} as never,
		],
	})
}

test('an uploaded JSON module that is not valid JSON rejects the build instead of throwing', async () => {
	const bytes = new TextEncoder().encode('json\0{"broken":')
	const result = await persist({
		get: async () => ({ arrayBuffer: async () => bytes.slice().buffer }),
	})
	expect(result).toEqual({
		ok: false,
		message:
			'Publish build rejected: an uploaded JSON module is not valid JSON.',
	})
	expect(finished).toHaveBeenCalledWith(
		expect.objectContaining({ buildId: 'pb_1', status: 'rejected' }),
	)
})

test('a module that repeats one chunk is refused before any chunk is read', async () => {
	state.document = documentWith({
		...jsonModuleTarget,
		modules: {
			'data.json': {
				sha256: chunkSha,
				size: 10,
				chunks: Array.from({ length: 32 }, () => chunkSha),
			},
		},
	})
	let reads = 0
	const result = await persist({
		get: async () => {
			reads += 1
			return {
				arrayBuffer: async () =>
					new Uint8Array(publishOffloadLimits.chunkBytes).buffer,
			}
		},
	})
	expect(result).toEqual({
		ok: false,
		message: expect.stringMatching(
			/^Publish build rejected: the sealed build document is malformed: .*chunks/,
		),
	})
	expect(reads).toBe(0)
})

test('a chunk larger than its module size stops the read at that chunk', async () => {
	state.document = documentWith({
		...jsonModuleTarget,
		modules: {
			'data.json': {
				sha256: chunkSha,
				size: publishOffloadLimits.chunkBytes + 1,
				chunks: [chunkSha, chunkSha],
			},
		},
	})
	let reads = 0
	const result = await persist({
		get: async () => {
			reads += 1
			return {
				arrayBuffer: async () =>
					new Uint8Array(publishOffloadLimits.chunkBytes + 2).buffer,
			}
		},
	})
	expect(result).toEqual({
		ok: false,
		message:
			'Publish build rejected: an uploaded module is larger than its manifest size.',
	})
	expect(reads).toBe(1)
})

test('a sealed document with a malformed files entry rejects the build instead of throwing', async () => {
	state.document = {
		builderVersion: publishBuilderVersion,
		commit,
		files: [null],
		targets: [],
	}
	await expect(persist({ get: async () => null })).resolves.toEqual({
		ok: false,
		message: expect.stringMatching(
			/^Publish build rejected: the sealed build document is malformed: files\.0/,
		),
	})
	expect(finished).toHaveBeenCalledWith(
		expect.objectContaining({ status: 'rejected' }),
	)
})

test('an uploaded Wasm module is accepted for any org', async () => {
	const { createHash } = await import('node:crypto')
	const { linkUploadedPackageImports } = await import('./link-dependencies.ts')
	vi.mocked(linkUploadedPackageImports).mockImplementation(async (input) => ({
		modules: input.modules,
		publishedArtifactDependencies: [],
		credentialImports: [],
		linkedBytes: 0,
	}))
	const tagged = new Uint8Array([
		...new TextEncoder().encode('wasm\0'),
		0,
		97,
		115,
		109,
		1,
		0,
		0,
		0,
	])
	const sha = createHash('sha256').update(tagged).digest('hex')
	const wasmSha = createHash('sha256')
		.update(tagged.subarray('wasm\0'.length))
		.digest('hex')
	const path = `.__kody_wasm__/${wasmSha}.wasm`
	state.document = documentWith({
		...jsonModuleTarget,
		mainModule: path,
		modules: {
			[path]: { sha256: sha, size: tagged.byteLength, chunks: [sha] },
		},
	})
	persistTargets.mockClear()
	const result = await persist({
		get: async () => ({ arrayBuffer: async () => tagged.slice().buffer }),
	})
	expect(result).toEqual({ ok: true, results: [] })
	expect(persistTargets).toHaveBeenCalledTimes(1)
	expect(finished).not.toHaveBeenCalled()
})

test.each([false, true])(
	'one batch reads and stores only its own targets and leaves the build sealed (linked overflow: %s)',
	async (linkedOverflow) => {
		const { createHash } = await import('node:crypto')
		const { linkUploadedPackageImports } =
			await import('./link-dependencies.ts')
		vi.mocked(linkUploadedPackageImports).mockImplementation(async (input) => ({
			modules: input.modules,
			publishedArtifactDependencies: [],
			credentialImports: [],
			linkedBytes: linkedOverflow ? uploadedBuildPersistBatchBytes / 2 : 0,
		}))
		const tagged = new TextEncoder().encode('json\0{}')
		const sha = createHash('sha256').update(tagged).digest('hex')
		const uploaded = {
			...jsonModuleTarget,
			kind: 'module',
			bundleKind: 'module',
			modules: {
				'data.json': { sha256: sha, size: tagged.byteLength, chunks: [sha] },
			},
		}
		// The whole build has 120 targets; this invocation is one batch of 8.
		state.document = {
			builderVersion: publishBuilderVersion,
			commit,
			files: [],
			targets: Array.from({ length: 120 }, () => uploaded),
		}
		const batch = Array.from({ length: 8 }, (_, index) => ({
			kind: 'module',
			bundleKind: 'module',
			artifactName: `./export-${index}`,
			entryPoint: `src/export-${index}.ts`,
		}))
		let reads = 0
		persistTargets.mockClear()
		const result = await persistUploadedPublishBuildTargets({
			env: {
				APP_DB: {},
				REPO_SESSION_BLOBS: {
					get: async () => {
						reads += 1
						return { arrayBuffer: async () => tagged.slice().buffer }
					},
				},
			} as never,
			buildId: 'pb_1',
			baseUrl: 'https://kody.test',
			userId: 'user_1',
			source: { id: 'src_1' } as never,
			savedPackage: { id: 'pkg_1' } as never,
			publishedCommit: commit,
			sourceFiles: {},
			targets: batch as never,
		})
		if (linkedOverflow) {
			expect(result).toEqual({ ok: false, retrySmallerBatch: true })
			expect(reads).toBe(2)
			expect(persistTargets).not.toHaveBeenCalled()
		} else {
			expect(result).toEqual({ ok: true, results: [] })
			expect(reads).toBe(batch.length)
			expect(persistTargets).toHaveBeenCalledTimes(1)
			expect(persistTargets.mock.calls[0]?.[0].targets).toEqual(batch)
		}
		expect(finished).not.toHaveBeenCalled()
	},
)

test('a sealed context build adds only verified public assets to the publish snapshot', async () => {
	const { addUploadedAssets } = await import('./persist-uploaded.ts')
	const { sha256Hex } = await import('./module-hashes.ts')
	const bytes = new TextEncoder().encode('site')
	const sha256 = await sha256Hex(bytes)
	const entry = {
		path: 'dist/index.html',
		size: bytes.length,
		sha256,
		chunks: [sha256],
	}
	const files: Record<string, string> = {
		'package.json': JSON.stringify({
			scripts: { 'kody:build-assets': 'vite build' },
			kody: { app: { assets: './dist' } },
		}),
	}
	const load = (assets: unknown) => {
		state.document.assets = assets
		return addUploadedAssets({
			env: {
				APP_DB: {},
				REPO_SESSION_BLOBS: {
					get: async () => ({ arrayBuffer: async () => bytes.buffer }),
				},
			} as never,
			buildId: 'pb_1',
			source: { id: 'src_1' } as never,
			publishedCommit: commit,
			files,
		})
	}
	await expect(load([entry])).rejects.toThrow(/build context/)
	state.origin = 'context'
	for (const path of [
		'dist/../package.json',
		'dist/.env',
		'dist2/index.html',
		'dist/\\server',
		'index.ts',
	]) {
		await expect(load([{ ...entry, path }])).rejects.toThrow(/public files/)
	}
	await expect(load([{ ...entry, sha256: chunkSha }])).rejects.toThrow(
		/does not match/,
	)
	await expect(
		load([{ ...entry, size: 10 * 1024 * 1024 + 1 }]),
	).rejects.toThrow(/10 MiB/)
	await expect(load([entry, entry])).rejects.toThrow(/repeat/)
	expect(Object.keys(files)).toEqual(['package.json'])
	await load([entry])
	expect(files['dist/index.html']).toBe('site')
	await expect(load([entry])).rejects.toThrow(/empty in Git/)
})

test('a generated file cannot supply a server entry point', async () => {
	const { verifyUploadedPublishBuild } = await import('./persist-uploaded.ts')
	state.document.assets = [
		{
			path: 'dist/server.js',
			size: 1,
			sha256: 'a'.repeat(64),
			chunks: ['a'.repeat(64)],
		},
	]
	const result = await verifyUploadedPublishBuild({
		env: { APP_DB: {} } as never,
		buildId: 'pb_1',
		userId: 'user_1',
		source: { id: 'src_1' } as never,
		publishedCommit: commit,
		sourceFiles: { 'dist/server.js': 'x' },
		targets: [{ kind: 'app', bundleKind: 'app', entryPoint: 'dist/server.js' }],
	})
	expect(result).toMatchObject({
		ok: false,
		message: expect.stringContaining('tracked in the pushed commit'),
	})
})

test.each([
	['src/client', 'src/client.ts'],
	['src//client.ts', 'src/client.ts'],
	['src/client', 'src/client/index.ts'],
	['dist/client', 'dist/client.ts'],
])(
	'resolves %s to %s before deciding if an entry is generated',
	async (entryPoint, resolved) => {
		state.document = documentWith({ ...jsonModuleTarget, entryPoint })
		const { verifyUploadedPublishBuild } = await import('./persist-uploaded.ts')
		state.document.assets = [
			{ path: 'dist/client.ts', size: 1, sha256: chunkSha, chunks: [chunkSha] },
		]
		const result = await verifyUploadedPublishBuild({
			env: { APP_DB: {} } as never,
			buildId: 'pb_1',
			userId: 'user_1',
			source: { id: 'src_1' } as never,
			publishedCommit: commit,
			sourceFiles: { [resolved]: 'x' },
			targets: [{ kind: 'app-client', bundleKind: 'app-client', entryPoint }],
		})
		expect(result.ok).toBe(!resolved.startsWith('dist/'))
	},
)
