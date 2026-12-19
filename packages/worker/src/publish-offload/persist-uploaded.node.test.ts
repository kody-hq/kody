import type * as VerifyModule from './verify.ts'
import type * as LinkDependenciesModule from './link-dependencies.ts'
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
const state: {
	sealedAssets?: boolean
	origin: string
	document: Record<string, unknown>
} = {
	origin: 'cli',
	document: documentWith(jsonModuleTarget),
}
beforeEach(() => {
	state.sealedAssets = false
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
		assets_sealed: state.sealedAssets ? 1 : 0,
		assets_digest: state.sealedAssets ? 'digest' : null,
		status: 'sealed',
		context_name: null,
		document_sha256: 'e'.repeat(64),
	}),
	readPublishBuildDocument: async () => ({ kind: 'ok', value: state.document }),
	rejectPublishBuild: (input: unknown) => finished(input),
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
vi.mock('./link-dependencies.ts', async (importOriginal) => ({
	...(await importOriginal<typeof LinkDependenciesModule>()),
	linkUploadedPackageImports: vi.fn(),
}))

const { persistUploadedPublishBuildTargets, verifyUploadedPublishBuild } =
	await import('./persist-uploaded.ts')

function persist(
	bucket: unknown,
	options?: Partial<
		Pick<
			Parameters<typeof persistUploadedPublishBuildTargets>[0],
			'sourceFiles' | 'targets' | 'source'
		>
	>,
) {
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
		...options,
	})
}

test.each([
	[
		'kody:@example/demo/missing',
		'Package "demo" does not define export "./missing".',
	],
	['kody:@example', 'Unsupported Kody package specifier "kody:@example".'],
])(
	'an uploaded build rejects an invalid source import %s',
	async (specifier, message) => {
		const get = vi.fn()
		const target = {
			kind: 'module',
			bundleKind: 'module',
			entryPoint: 'src/main.ts',
		} as const
		state.document = documentWith({ ...jsonModuleTarget, ...target })
		await expect(
			persist(
				{ get },
				{
					sourceFiles: {
						'package.json': JSON.stringify({
							name: '@example/demo',
							exports: { '.': './src/main.ts' },
							kody: { id: 'demo', description: 'Example package' },
						}),
						'src/main.ts': `export { default } from "${specifier}"`,
					},
					targets: [target],
				},
			),
		).resolves.toEqual({
			ok: false,
			message: `Publish build rejected: ${message}`,
			uploadRejection: message,
		})
		expect(finished).not.toHaveBeenCalled()
		expect(get).not.toHaveBeenCalled()
	},
)

test('an R2 failure during uploaded build persistence does not reject the upload', async () => {
	const error = new Error('R2 unavailable')
	await expect(persist({ get: vi.fn().mockRejectedValue(error) })).rejects.toBe(
		error,
	)
	expect(finished).not.toHaveBeenCalled()
})

test('uploaded persistence resolves self-imports from the nested staged manifest', async () => {
	const { createHash } = await import('node:crypto')
	const { linkUploadedPackageImports } = await import('./link-dependencies.ts')
	const link = vi.mocked(linkUploadedPackageImports)
	link.mockResolvedValueOnce({
		modules: { 'data.json': { json: {} } },
		publishedArtifactDependencies: [],
		credentialImports: [],
		linkedBytes: 0,
	})
	const target = {
		kind: 'module',
		bundleKind: 'module',
		entryPoint: 'src/main.ts',
	} as const
	const tagged = new TextEncoder().encode('json\0{}')
	const sha = createHash('sha256').update(tagged).digest('hex')
	state.document = documentWith({
		...jsonModuleTarget,
		...target,
		modules: {
			'data.json': { sha256: sha, size: tagged.byteLength, chunks: [sha] },
		},
	})
	const manifestPath = 'packages/demo/package.json'
	const manifest = {
		name: '@example/demo',
		exports: { '.': './src/main.ts' },
		kody: { id: 'demo', description: 'Example package' },
	}
	await expect(
		persist(
			{ get: async () => ({ arrayBuffer: async () => tagged.slice().buffer }) },
			{
				source: { id: 'src_1', manifest_path: manifestPath } as never,
				sourceFiles: {
					'package.json': JSON.stringify(manifest),
					[manifestPath]: JSON.stringify({
						...manifest,
						exports: { ...manifest.exports, './new': './src/new.ts' },
					}),
					'src/main.ts': 'export { default } from "kody:@example/demo/new"',
					'src/new.ts': 'export default 42',
				},
				targets: [target],
			},
		),
	).resolves.toEqual({ ok: true, results: [] })
	expect(link).toHaveBeenLastCalledWith(
		expect.objectContaining({ linkedImports: new Map() }),
	)
	expect(finished).not.toHaveBeenCalled()
})

test('an uploaded JSON module that is not valid JSON rejects the build instead of throwing', async () => {
	const bytes = new TextEncoder().encode('json\0{"broken":')
	const result = await persist({
		get: async () => ({ arrayBuffer: async () => bytes.slice().buffer }),
	})
	expect(result).toEqual({
		ok: false,
		message:
			'Publish build rejected: an uploaded JSON module is not valid JSON.',
		uploadRejection: 'an uploaded JSON module is not valid JSON.',
	})
	expect(finished).not.toHaveBeenCalled()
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
		uploadRejection: expect.stringContaining(
			'the sealed build document is malformed:',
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
		uploadRejection: 'an uploaded module is larger than its manifest size.',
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
	await expect(
		verifyUploadedPublishBuild({
			env: {} as Env,
			buildId: 'pb_1',
			userId: 'user-1',
			source: { id: 'src_1' } as never,
			publishedCommit: commit,
			sourceFiles: {},
			targets: [],
		}),
	).resolves.toEqual({
		ok: false,
		message: expect.stringMatching(
			/^Publish build rejected: the sealed build document is malformed: files\.0/,
		),
	})
	expect(finished).toHaveBeenCalledWith(
		expect.objectContaining({ buildId: 'pb_1' }),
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

test('requires a sealed asset release on the selected build and keeps generated files out of source', async () => {
	const { verifyUploadedAssets } = await import('./persist-uploaded.ts')
	const files: Record<string, string> = {
		'package.json': JSON.stringify({
			scripts: { 'kody:build-assets': 'vite build' },
			kody: { app: { assets: 'dist' } },
		}),
	}
	const check = () =>
		verifyUploadedAssets({
			env: { APP_DB: {} } as never,
			buildId: 'pb_1',
			source: { id: 'src_1' } as never,
			publishedCommit: commit,
			files,
		})
	state.origin = 'context'
	await expect(check()).rejects.toThrow(/build context/)
	state.sealedAssets = true
	await check()
	expect(Object.keys(files)).toEqual(['package.json'])
	files['dist/index.html'] = 'stale'
	await expect(check()).rejects.toThrow(/empty in Git/)
})

test('a generated file cannot supply a server entry point', async () => {
	const { verifyUploadedPublishBuild } = await import('./persist-uploaded.ts')
	state.sealedAssets = true
	const result = await verifyUploadedPublishBuild({
		env: { APP_DB: {} } as never,
		buildId: 'pb_1',
		userId: 'user_1',
		source: { id: 'src_1' } as never,
		publishedCommit: commit,
		sourceFiles: {},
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
		state.sealedAssets = true
		const result = await verifyUploadedPublishBuild({
			env: { APP_DB: {} } as never,
			buildId: 'pb_1',
			userId: 'user_1',
			source: { id: 'src_1' } as never,
			publishedCommit: commit,
			sourceFiles: resolved.startsWith('dist/') ? {} : { [resolved]: 'x' },
			targets: [{ kind: 'app-client', bundleKind: 'app-client', entryPoint }],
		})
		expect(result.ok).toBe(!resolved.startsWith('dist/'))
	},
)
