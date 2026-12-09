import { sha256Hex } from '#worker/publish-offload/module-hashes.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { build, type Plugin } from 'esbuild'
import type { CreateWorkerOptions } from '@cloudflare/worker-bundler'
import { packageWasmDenylistKvPrefix } from '#worker/package-runtime/package-wasm-denylist.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'

const mockModule = vi.hoisted(() => ({
	probeStart: vi.fn<() => void>(),
	createFileSystemSnapshot: vi.fn(),
	createTypescriptLanguageService: vi.fn(),
	buildKodyAppBundle: vi.fn(),
	buildKodyImportableModuleBundle: vi.fn(),
	buildKodyModuleBundle: vi.fn(),
	isPackageWasmModulesEnabledForOwner: vi.fn(
		async (..._args: Array<unknown>) => false,
	),
}))

vi.mock('#worker/package-runtime/package-wasm-flag.ts', () => ({
	isPackageWasmModulesEnabledForOwner: (...args: Array<unknown>) =>
		mockModule.isPackageWasmModulesEnabledForOwner(...args),
}))

vi.mock('#worker/worker-bundler-modules.ts', () => ({
	importWorkerBundler: async () => ({
		createWorker: async (options: CreateWorkerOptions) => {
			mockModule.probeStart()
			const path = options.entryPoint!
			const extension = /\.[^.]+$/.exec(path)?.[0] ?? ''
			await build({
				stdin: {
					contents: (options.files as Record<string, string>)[path]!,
					sourcefile: path,
					loader:
						options.loader?.[extension] ??
						(extension === '.tsx'
							? 'tsx'
							: extension === '.ts' || extension === '.mts'
								? 'ts'
								: 'js'),
				},
				bundle: true,
				format: 'esm',
				write: false,
				jsx: options.jsx,
				jsxImportSource: options.jsxImportSource,
				target: options.target,
				plugins:
					options.__dangerouslyUseEsBuildPluginsDoNotUseOrYouWillBeFired as Array<Plugin>,
			})
		},
		createFileSystemSnapshot: (...args: Array<unknown>) =>
			mockModule.createFileSystemSnapshot(...args),
	}),
	importWorkerBundlerTypescript: async () => ({
		createTypescriptLanguageService: (...args: Array<unknown>) =>
			mockModule.createTypescriptLanguageService(...args),
	}),
}))

vi.mock('#worker/package-runtime/module-graph.ts', () => ({
	buildKodyAppBundle: (...args: Array<unknown>) =>
		mockModule.buildKodyAppBundle(...args),
	buildKodyImportableModuleBundle: (...args: Array<unknown>) =>
		mockModule.buildKodyImportableModuleBundle(...args),
	buildKodyModuleBundle: (...args: Array<unknown>) =>
		mockModule.buildKodyModuleBundle(...args),
}))

import { deferredBundleCheckMessage, runRepoChecks } from './checks.ts'
import type { PublishPhaseTimings } from './publish-phase-timing.ts'

function setupDefaultBundleMocks() {
	mockModule.buildKodyAppBundle.mockResolvedValue({
		mainModule: 'dist/app.js',
		modules: {
			'dist/app.js':
				'export default { async fetch() { return new Response("ok") } }',
		},
		dependencies: [],
	})
	mockModule.buildKodyModuleBundle.mockResolvedValue({
		mainModule: 'dist/module.js',
		modules: {
			'dist/module.js': 'export default async function run() { return "ok" }',
		},
		dependencies: [],
	})
	mockModule.buildKodyImportableModuleBundle.mockResolvedValue({
		mainModule: 'dist/importable.js',
		modules: {
			'dist/importable.js': 'export const ready = true',
		},
		dependencies: [],
	})
}

const digestJob = {
	digest: {
		entry: 'src/job.ts',
		schedule: { type: 'interval', every: '1h' },
	},
}

function packageJson(
	id: string,
	kody: Record<string, unknown>,
	exports: Record<string, string>,
) {
	return JSON.stringify({
		name: `@kody/${id}`,
		exports,
		kody: { id, description: `Test package ${id}`, jobs: digestJob, ...kody },
	})
}

async function runDeferred(
	files: Map<string, string>,
	env = {} as Env,
	deferBundleCheckToRebuild = true,
) {
	setupDefaultBundleMocks()
	const snapshot = { read: vi.fn((path: string) => files.get(path) ?? null) }
	const getSemanticDiagnostics = vi.fn(() => [])
	mockModule.createFileSystemSnapshot.mockResolvedValue(snapshot)
	mockModule.createTypescriptLanguageService.mockResolvedValue({
		fileSystem: { ...snapshot, write: vi.fn() },
		languageService: { dispose: vi.fn(), getSemanticDiagnostics },
	})
	const phaseTimings: PublishPhaseTimings = {}
	const result = await runRepoChecks({
		workspace: {
			async readFile(path: string) {
				return files.get(path) ?? null
			},
			async glob() {
				return Array.from(files.keys()).map((path) => ({ path, type: 'file' }))
			},
		},
		manifestPath: 'package.json',
		sourceRoot: '/',
		env,
		baseUrl: 'https://kody.dev',
		userId: ownerIdFromStored('user-123'),
		phaseTimings,
		deferBundleCheckToRebuild,
	})
	return { result, phaseTimings, getSemanticDiagnostics }
}

const docs: Array<[string, string]> = [
	['README.md', '# Deferred bundle\n\n## Intent\n\nTest package.\n'],
	['AGENTS.md', '# Agents\n\nSmoke-test the root export.\n'],
]

const deferredBundle = expect.objectContaining({
	kind: 'bundle',
	ok: true,
	message: deferredBundleCheckMessage,
})

function expectNoBundleBuilds() {
	expect(mockModule.buildKodyAppBundle).not.toHaveBeenCalled()
	expect(mockModule.buildKodyModuleBundle).not.toHaveBeenCalled()
	expect(mockModule.buildKodyImportableModuleBundle).not.toHaveBeenCalled()
}

test('runRepoChecks defers full esbuild when rebuild will validate the same targets', async () => {
	const files = new Map<string, string>([
		[
			'package.json',
			packageJson(
				'deferred-bundle',
				{ app: { entry: 'src/app.ts' } },
				{ '.': './src/index.ts', './helper': './src/helper.ts' },
			),
		],
		...docs,
		['src/index.ts', 'export default async () => ({ ready: true })\n'],
		['src/helper.ts', 'export const ready = true\n'],
		[
			'src/app.ts',
			'export default { async fetch() { return new Response("ok") } }\n',
		],
		['src/job.ts', 'export default async () => ({ ok: true })\n'],
	])
	const deferred = await runDeferred(files)
	expect(deferred.result.ok).toBe(true)
	expect(deferred.result.results).toEqual(
		expect.arrayContaining([
			deferredBundle,
			expect.objectContaining({ kind: 'typecheck', ok: true }),
		]),
	)
	expect(deferred.phaseTimings).toEqual({
		checks_typecheck_ms: expect.any(Number),
	})
	expectNoBundleBuilds()
	expect(deferred.getSemanticDiagnostics).toHaveBeenCalled()

	const missingFiles = new Map(files)
	missingFiles.delete('src/helper.ts')
	const missing = await runDeferred(missingFiles)
	expect(missing.result.ok).toBe(false)
	expect(missing.result.results).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				kind: 'bundle',
				ok: false,
				message: expect.stringContaining('src/helper.ts'),
			}),
		]),
	)
	expect(missing.phaseTimings.checks_bundle_ms).toBeUndefined()
	expectNoBundleBuilds()
})

test('full and deferred bundle checks refuse the same unresolved relative imports', async () => {
	const files = new Map<string, string>([
		[
			'package.json',
			packageJson('deferred-imports', {}, { '.': './src/index.ts' }),
		],
		...docs,
		[
			'src/index.ts',
			"import { helper } from './lib/helper.js'\nexport default async () => helper()\n",
		],
		[
			'src/lib/helper.ts',
			"import { value } from '../missing.ts'\nimport type { Shape } from './types.ts'\nexport const helper = (): Shape => value\n",
		],
		['src/job.ts', 'export default async () => ({ ok: true })\n'],
	])
	const missing = await runDeferred(files)
	expect(missing.result.ok).toBe(false)
	const bundle = missing.result.results.find(
		(result) => result.kind === 'bundle',
	)
	expect(bundle).toMatchObject({ ok: false })
	expect(bundle?.message).toContain('"../missing.ts" in "src/lib/helper.ts"')
	expect(bundle?.message).not.toContain('types.ts')
	const full = await runDeferred(files, {} as Env, false)
	expect(full.result.ok).toBe(false)
	expect(
		full.result.results.find((result) => result.kind === 'bundle'),
	).toEqual(bundle)
	expectNoBundleBuilds()

	const fixed = new Map(files)
	fixed.set('src/missing.ts', 'export const value = { ok: true }\n')
	const resolved = await runDeferred(fixed)
	expect(resolved.result.results).toEqual(
		expect.arrayContaining([deferredBundle]),
	)
})

test.each(['ts', 'cts', 'mts', 'tsx'])(
	'full and deferred bundle checks accept declaration-backed type imports in .%s',
	async (extension) => {
		const entry = `src/index.${extension}`
		const files = new Map<string, string>([
			[
				'package.json',
				packageJson('declaration-imports', {}, { '.': `./${entry}` }),
			],
			...docs,
			[
				entry,
				[
					"import { Shape } from './types.js'",
					"import type { Input } from './type-import.js'",
					"export type { Output } from './type-export.js'",
					'export const sample: Shape = { ok: true }',
					...(extension === 'tsx' ? ['export const view = <div />'] : []),
				].join('\n'),
			],
			['src/types.d.ts', 'export interface Shape { ok: boolean }\n'],
			['src/job.ts', 'export default async () => ({ ok: true })\n'],
		])

		for (const defer of [true, false]) {
			const result = await runDeferred(files, {} as Env, defer)
			expect(
				result.result.results.find((check) => check.kind === 'bundle'),
			).toMatchObject({ ok: true })
		}
	},
)

test('full and deferred bundle checks report an unresolved import when the probe throws', async () => {
	const files = new Map<string, string>([
		['package.json', packageJson('probe-error', {}, { '.': './src/index.ts' })],
		...docs,
		[
			'src/index.ts',
			"import { Shape } from './types.js'\nexport const sample: Shape = { ok: true }\n",
		],
		['src/types.d.ts', 'export interface Shape { ok: boolean }\n'],
		['src/job.ts', 'export default async () => ({ ok: true })\n'],
	])

	for (const defer of [true, false]) {
		mockModule.probeStart.mockImplementationOnce(() => {
			throw new Error('esbuild probe unavailable')
		})
		const result = await runDeferred(files, {} as Env, defer)
		expect(
			result.result.results.find((check) => check.kind === 'bundle'),
		).toMatchObject({
			ok: false,
			message: expect.stringContaining('"./types.js" in "src/index.ts"'),
		})
	}
})

test('full and deferred bundle checks reject runtime imports backed only by declarations', async () => {
	const files = new Map<string, string>([
		[
			'package.json',
			packageJson('declaration-imports', {}, { '.': './src/index.ts' }),
		],
		...docs,
		[
			'src/index.ts',
			"import { value } from './types.js'\nexport const sample = value\n",
		],
		['src/types.d.ts', 'export declare const value: string\n'],
		['src/job.ts', 'export default async () => ({ ok: true })\n'],
	])

	for (const defer of [true, false]) {
		const result = await runDeferred(files, {} as Env, defer)
		expect(
			result.result.results.find((check) => check.kind === 'bundle'),
		).toMatchObject({
			ok: false,
			message: expect.stringContaining('"./types.js" in "src/index.ts"'),
		})
	}
	expectNoBundleBuilds()
})

test('deferred bundle check refuses .wasm imports with the import site and a workaround', async () => {
	const files = new Map<string, string>([
		[
			'package.json',
			packageJson('deferred-wasm', {}, { '.': './src/index.ts' }),
		],
		...docs,
		[
			'src/index.ts',
			"import add from './add.wasm'\nimport engine from 'kody:@kody/engine/engine.wasm'\nexport default async () => [add, engine, await import('./lazy.wasm')]\n",
		],
		['src/add.wasm', '\0asm\x01\0\0\0'],
		['src/job.ts', 'export default async () => ({ ok: true })\n'],
	])
	const { result } = await runDeferred(files)
	expect(result.ok).toBe(false)
	const bundle = result.results.find((entry) => entry.kind === 'bundle')
	expect(bundle).toMatchObject({ ok: false })
	expect(bundle?.message).toContain('Cannot import "./add.wasm"')
	expect(bundle?.message).toContain('not enabled for this package')
	expect(bundle?.message).toContain('Imported from "src/index.ts"')
	expect(bundle?.message).toContain('"./lazy.wasm" in "src/index.ts"')
	expect(bundle?.message).not.toContain('kody:@kody/engine')
	expect(bundle?.message).not.toContain('could not be resolved')
	expectNoBundleBuilds()
})

test('deferred bundle check finds .wasm imports inside lazily imported modules', async () => {
	const files = new Map<string, string>([
		[
			'package.json',
			packageJson('deferred-wasm-lazy', {}, { '.': './src/index.ts' }),
		],
		...docs,
		[
			'src/index.ts',
			"export default async () => (await import('./lazy.ts')).default\n",
		],
		['src/lazy.ts', "import add from './add.wasm'\nexport default add\n"],
		['src/add.wasm', '\0asm\x01\0\0\0'],
		['src/job.ts', 'export default async () => ({ ok: true })\n'],
	])
	const { result } = await runDeferred(files)
	const bundle = result.results.find((entry) => entry.kind === 'bundle')
	expect(bundle).toMatchObject({ ok: false })
	expect(bundle?.message).toContain('Imported from "src/lazy.ts"')
	expectNoBundleBuilds()
})

test('deferred bundle check lets .wasm imports through when the owning org has package Wasm', async () => {
	mockModule.isPackageWasmModulesEnabledForOwner.mockResolvedValueOnce(true)
	const files = new Map<string, string>([
		[
			'package.json',
			packageJson('deferred-wasm-on', {}, { '.': './src/index.ts' }),
		],
		...docs,
		[
			'src/index.ts',
			"import add from './add.wasm'\nexport default async () => add\n",
		],
		['src/add.wasm', '\0asm\x01\0\0\0'],
		['src/job.ts', 'export default async () => ({ ok: true })\n'],
	])
	const env = { APP_DB: {} } as Env
	const { result } = await runDeferred(files, env)
	expect(result.results.find((entry) => entry.kind === 'bundle')).toEqual(
		deferredBundle,
	)
	const manifestCheck = result.results.find(
		(entry) => entry.kind === 'manifest',
	)
	expect(manifestCheck?.message.split('\n')).toEqual([
		expect.any(String),
		expect.stringMatching(
			/^WebAssembly src\/add\.wasm: 8 bytes, sha256 [0-9a-f]{64}, repo file\. Imports: none\. Exports: none\. Provenance: no provenance declared\.$/,
		),
	])
	expect(mockModule.isPackageWasmModulesEnabledForOwner).toHaveBeenCalledWith(
		env.APP_DB,
		'user-123',
	)
	expectNoBundleBuilds()
})

test('packageCheck upload through createPublishSnapshotCheckWorkspace reports real .wasm byte size and sha256 instead of 0 bytes', async () => {
	const { parsePackageCheckUpload } = await import('./package-check-upload.ts')
	const { createPublishSnapshotCheckWorkspace } =
		await import('./publish-work.ts')
	mockModule.isPackageWasmModulesEnabledForOwner.mockResolvedValueOnce(true)
	const rawWasm = new Uint8Array([
		0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
	])
	const expectedSha = await sha256Hex(rawWasm)
	const parsed = parsePackageCheckUpload(
		JSON.stringify({
			files: {
				'package.json': packageJson(
					'upload-wasm-check',
					{},
					{ '.': './src/index.ts' },
				),
				...Object.fromEntries(docs),
				'src/index.ts':
					"import add from './add.wasm'\nexport default async () => add\n",
				'src/job.ts': 'export default async () => ({ ok: true })\n',
			},
			binary_contents: {
				'src/add.wasm': Buffer.from(rawWasm).toString('base64'),
			},
		}),
	)
	const env = { APP_DB: {} } as Env
	setupDefaultBundleMocks()
	const snapshot = {
		read: vi.fn((path: string) => parsed.tree.files[path] ?? null),
	}
	mockModule.createFileSystemSnapshot.mockResolvedValue(snapshot)
	mockModule.createTypescriptLanguageService.mockResolvedValue({
		fileSystem: { ...snapshot, write: vi.fn() },
		languageService: {
			dispose: vi.fn(),
			getSemanticDiagnostics: vi.fn(() => []),
		},
	})
	const result = await runRepoChecks({
		workspace: createPublishSnapshotCheckWorkspace(parsed.tree.files),
		manifestPath: 'package.json',
		sourceRoot: '/',
		env,
		baseUrl: 'https://kody.codes',
		userId: ownerIdFromStored('user-123'),
		deferBundleCheckToRebuild: true,
	})
	expect(result.ok).toBe(true)
	const manifestCheck = result.results.find(
		(entry) => entry.kind === 'manifest',
	)
	expect(manifestCheck?.message).toContain(
		`WebAssembly src/add.wasm: 8 bytes, sha256 ${expectedSha}, repo file.`,
	)
	expect(manifestCheck?.message).not.toContain('0 bytes')
	expect(manifestCheck?.message).not.toContain(
		'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
	)
})

const wasmExternal = {
	url: 'https://cdn.example.com/engine.wasm',
	sha256: 'a'.repeat(64),
}

test('Wasm labels show declared provenance, and a provenance-only entry must name a repo file', async () => {
	const run = async (
		wasm: Record<string, unknown>,
		index = "import add from './add.wasm'\nexport default async () => add\n",
	) => {
		mockModule.isPackageWasmModulesEnabledForOwner.mockResolvedValueOnce(true)
		const files = new Map<string, string>([
			[
				'package.json',
				packageJson('wasm-provenance', { wasm }, { '.': './src/index.ts' }),
			],
			...docs,
			['src/index.ts', index],
			['src/add.wasm', '\0asm\x01\0\0\0'],
			['src/job.ts', 'export default async () => ({ ok: true })\n'],
		])
		const { result } = await runDeferred(files, { APP_DB: {} } as Env)
		return {
			bundle: result.results.find((entry) => entry.kind === 'bundle'),
			manifest: result.results.find((entry) => entry.kind === 'manifest'),
		}
	}
	const labeled = await run({
		'./src/add.wasm': {
			source: 'github.com/example/add@0123abc',
			build: 'wat2wasm add.wat',
		},
	})
	expect(labeled.bundle).toEqual(deferredBundle)
	expect(labeled.manifest?.message).toContain(
		'Provenance: source github.com/example/add@0123abc; build wat2wasm add.wat.',
	)
	for (const index of [
		"import add from './add.wasm'\nexport default async () => add\n",
		'export default async () => 1\n',
	]) {
		const dangling = await run(
			{ './src/missing.wasm': { source: 'github.com/example/missing' } },
			index,
		)
		expect(dangling.bundle).toMatchObject({ ok: false })
		expect(dangling.bundle?.message).toContain(
			'kody.wasm "src/missing.wasm" has no url and is not a file in the package',
		)
	}
})

test('kody.wasm is refused when the owning org does not have package Wasm', async () => {
	const files = new Map<string, string>([
		[
			'package.json',
			packageJson(
				'deferred-wasm-external-off',
				{ wasm: { './engine.wasm': wasmExternal } },
				{ '.': './src/index.ts' },
			),
		],
		...docs,
		['src/index.ts', 'export default async () => 1\n'],
		['src/job.ts', 'export default async () => ({ ok: true })\n'],
	])
	const { result } = await runDeferred(files, { APP_DB: {} } as Env)
	const bundle = result.results.find((entry) => entry.kind === 'bundle')
	expect(bundle).toMatchObject({ ok: false })
	expect(bundle?.message).toContain(
		'kody.wasm needs WebAssembly support, which is in early access',
	)
})

test('kody.wasm refuses a path that is also a repo file before fetching', async () => {
	mockModule.isPackageWasmModulesEnabledForOwner.mockResolvedValueOnce(true)
	const files = new Map<string, string>([
		[
			'package.json',
			packageJson(
				'deferred-wasm-external-dup',
				{ wasm: { './src/add.wasm': wasmExternal } },
				{ '.': './src/index.ts' },
			),
		],
		...docs,
		[
			'src/index.ts',
			"import add from './add.wasm'\nexport default async () => add\n",
		],
		['src/add.wasm', '\0asm\x01\0\0\0'],
		['src/job.ts', 'export default async () => ({ ok: true })\n'],
	])
	const { result } = await runDeferred(files, { APP_DB: {} } as Env)
	const bundle = result.results.find((entry) => entry.kind === 'bundle')
	expect(bundle).toMatchObject({ ok: false })
	expect(bundle?.message).toContain(
		'kody.wasm "src/add.wasm" is also a file in the package',
	)
})

test('kody.wasm counts every external toward the per-package limit', async () => {
	mockModule.isPackageWasmModulesEnabledForOwner.mockResolvedValueOnce(true)
	const externals = Object.fromEntries(
		['a', 'b', 'c'].map((name) => [
			`./src/${name}.wasm`,
			{ url: `https://cdn.example.com/${name}.wasm`, sha256: name.repeat(64) },
		]),
	)
	const files = new Map<string, string>([
		[
			'package.json',
			packageJson(
				'deferred-wasm-external-total',
				{ wasm: externals },
				{
					'.': './src/a.ts',
					'./b': './src/b.ts',
					'./c': './src/c.ts',
				},
			),
		],
		...docs,
		...['a', 'b', 'c'].map(
			(name) =>
				[
					`src/${name}.ts`,
					`import m from './${name}.wasm'\nexport default async () => m\n`,
				] as [string, string],
		),
		['src/job.ts', 'export default async () => ({ ok: true })\n'],
	])
	const bucket = {
		get: vi.fn(async () => ({
			arrayBuffer: async () => new ArrayBuffer(12 * 1024 * 1024),
		})),
	}
	const { result } = await runDeferred(files, {
		APP_DB: {},
		PACKAGE_WASM: bucket,
	} as unknown as Env)
	const bundle = result.results.find((entry) => entry.kind === 'bundle')
	expect(bundle).toMatchObject({ ok: false })
	expect(bundle?.message).toContain(
		`The package's WebAssembly is ${3 * 12 * 1024 * 1024} bytes, over the`,
	)
})

async function runWasmTotalCase(input: { externalMatchesRepo: boolean }) {
	mockModule.isPackageWasmModulesEnabledForOwner.mockResolvedValueOnce(true)
	const mib = 1024 * 1024
	// A 7 MiB repo binary plus three externals (7, 10 and 10 MiB). When the
	// 7 MiB external is the repo binary, the package holds 27 MiB of distinct
	// Wasm; otherwise 34 MiB.
	const repoBytes = new Uint8Array(7 * mib)
	repoBytes.set([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])
	const repoWasm = Buffer.from(repoBytes).toString('latin1')
	const repoSha256 = await sha256Hex(repoBytes)
	const sameSha256 = input.externalMatchesRepo ? repoSha256 : 'd'.repeat(64)
	const files = new Map<string, string>([
		[
			'package.json',
			packageJson(
				'deferred-wasm-external-total-dedupe',
				{
					wasm: {
						'./src/same.wasm': {
							url: 'https://cdn.example.com/same.wasm',
							sha256: sameSha256,
						},
						'./src/other.wasm': wasmExternal,
						'./src/third.wasm': {
							url: 'https://cdn.example.com/third.wasm',
							sha256: 'c'.repeat(64),
						},
					},
				},
				{ '.': './src/index.ts' },
			),
		],
		...docs,
		[
			'src/index.ts',
			"import a from './add.wasm'\nimport b from './other.wasm'\nexport default async () => [a, b]\n",
		],
		['src/add.wasm', repoWasm],
		['src/job.ts', 'export default async () => ({ ok: true })\n'],
	])
	const bucket = {
		get: vi.fn(async (key: string) => ({
			arrayBuffer: async () =>
				new ArrayBuffer((key.includes(sameSha256) ? 7 : 10) * mib),
		})),
	}
	const { result } = await runDeferred(files, {
		APP_DB: {},
		PACKAGE_WASM: bucket,
	} as unknown as Env)
	return result.results.find((entry) => entry.kind === 'bundle')
}

test('kody.wasm counts a binary that is also a repo file once toward the package limit', async () => {
	expect(await runWasmTotalCase({ externalMatchesRepo: true })).toEqual(
		deferredBundle,
	)
})

test('repo .wasm files count toward the package limit with kody.wasm externals', async () => {
	const bundle = await runWasmTotalCase({ externalMatchesRepo: false })
	expect(bundle).toMatchObject({ ok: false })
	expect(bundle?.message).toContain(
		`The package's WebAssembly is ${34 * 1024 * 1024} bytes, over the`,
	)
})

test('deferred bundle check still typechecks in an isolate and does not start bundle-chunk isolates', async () => {
	const files = new Map<string, string>([
		[
			'package.json',
			packageJson(
				'deferred-isolated-bundle',
				{},
				{ '.': './src/a.ts', './b': './src/b.ts', './c': './src/c.ts' },
			),
		],
		...docs,
		['src/a.ts', 'export default async () => ({ a: true })\n'],
		['src/b.ts', 'export default async () => ({ b: true })\n'],
		['src/c.ts', 'export default async () => ({ c: true })\n'],
		['src/job.ts', 'export default async () => ({ ok: true })\n'],
	])
	const stub = {
		runIsolatedCheckPhase: vi.fn(async (request: Record<string, unknown>) =>
			request.phase === 'typecheck'
				? { ok: true, message: 'No semantic diagnostics (isolated).' }
				: { ok: true, message: 'chunk ok' },
		),
	}
	const env = {
		REPO_SESSION: {
			idFromName: vi.fn((name: string) => ({ name })),
			get: vi.fn(() => stub),
		},
		BUNDLE_ARTIFACTS_KV: {
			get: vi.fn(async () => null),
			put: vi.fn(async () => undefined),
			delete: vi.fn(async () => undefined),
		},
	} as unknown as Env

	const { result, phaseTimings } = await runDeferred(files, env)

	expect(result.ok).toBe(true)
	expect(
		stub.runIsolatedCheckPhase.mock.calls.map(([request]) => request.phase),
	).toEqual(['typecheck'])
	expectNoBundleBuilds()
	expect(phaseTimings).toEqual({ checks_typecheck_ms: expect.any(Number) })
	expect(result.results).toEqual(
		expect.arrayContaining([
			deferredBundle,
			expect.objectContaining({
				kind: 'typecheck',
				ok: true,
				message: 'No semantic diagnostics (isolated).',
			}),
		]),
	)
})

test('large packages typecheck in chunks of isolates so one isolate never checks every target', async () => {
	const exportsMap: Record<string, string> = {}
	const sources: Array<[string, string]> = []
	for (let index = 0; index < 45; index += 1) {
		exportsMap[index === 0 ? '.' : `./e${index}`] = `./src/e${index}.ts`
		sources.push([
			`src/e${index}.ts`,
			`export default async () => ({ e: ${index} })\n`,
		])
	}
	const files = new Map<string, string>([
		['package.json', packageJson('chunked-typecheck', {}, exportsMap)],
		['tsconfig.json', JSON.stringify({ compilerOptions: { strict: true } })],
		...docs,
		...sources,
		['src/job.ts', 'export default async () => ({ ok: true })\n'],
	])
	const stub = {
		runIsolatedCheckPhase: vi.fn(async (request: Record<string, unknown>) =>
			request.phase === 'typecheck' &&
			(request.typecheckTargets as Array<{ path: string }>).some(
				(target) => target.path === 'src/e44.ts',
			)
				? { ok: false, message: 'src/e44.ts bad type' }
				: { ok: true, message: 'ok' },
		),
	}
	const env = {
		REPO_SESSION: {
			idFromName: vi.fn((name: string) => ({ name })),
			get: vi.fn(() => stub),
		},
		BUNDLE_ARTIFACTS_KV: {
			get: vi.fn(async () => null),
			put: vi.fn(async () => undefined),
			delete: vi.fn(async () => undefined),
		},
	} as unknown as Env

	const { result } = await runDeferred(files, env)

	const typecheckCalls = stub.runIsolatedCheckPhase.mock.calls
		.map(([request]) => request)
		.filter((request) => request.phase === 'typecheck')
	expect(typecheckCalls.length).toBeGreaterThan(1)
	const checkedPaths = typecheckCalls.flatMap((request) =>
		(request.typecheckTargets as Array<{ path: string }>).map(
			(target) => target.path,
		),
	)
	for (const request of typecheckCalls) {
		expect(
			(request.typecheckTargets as Array<unknown>).length,
		).toBeLessThanOrEqual(20)
	}
	expect(new Set(checkedPaths).size).toBe(checkedPaths.length)
	expect(checkedPaths).toEqual(
		expect.arrayContaining(sources.map(([path]) => path)),
	)
	expect(result.results).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				kind: 'typecheck',
				ok: false,
				message: 'src/e44.ts bad type',
			}),
		]),
	)
})

test('deferred bundle check refuses a repo .wasm whose sha256 is on the denylist', async () => {
	mockModule.isPackageWasmModulesEnabledForOwner.mockResolvedValueOnce(true)
	const sha256 = await sha256Hex(
		new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]).buffer,
	)
	const { kv } = createMemoryKvNamespace({
		[`${packageWasmDenylistKvPrefix}${sha256}`]: JSON.stringify({
			sha256,
			reason: 'malware',
			deniedAt: '2026-11-28T00:00:00.000Z',
			deniedBy: 'admin',
		}),
	})
	const files = new Map<string, string>([
		[
			'package.json',
			packageJson('deferred-wasm-blocked', {}, { '.': './src/index.ts' }),
		],
		...docs,
		[
			'src/index.ts',
			"import add from './add.wasm'\nexport default async () => add\n",
		],
		['src/add.wasm', '\0asm\x01\0\0\0'],
		['src/job.ts', 'export default async () => ({ ok: true })\n'],
	])
	const env = { APP_DB: {}, BUNDLE_ARTIFACTS_KV: kv } as Env
	const { result } = await runDeferred(files, env)
	expect(result.results.find((entry) => entry.kind === 'bundle')).toEqual(
		expect.objectContaining({
			ok: false,
			message: `src/add.wasm: Package Wasm module ${sha256} is blocked.`,
		}),
	)
	expectNoBundleBuilds()
})
