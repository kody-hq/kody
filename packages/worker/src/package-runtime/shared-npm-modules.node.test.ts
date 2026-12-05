import { expect, test } from 'vitest'
import {
	collectSharedNpmModules,
	createSharedNpmModulesPlugin,
	createSharedNpmModulesRecorder,
	packagesWithSeveralEntries,
	placeSharedNpmModule,
	sharedNpmModulesInliningPackages,
	sharedSourceModuleMinBytes,
	sourceFilesInlinedAndShared,
	type SharedNpmModule,
	type SharedNpmModuleCache,
} from './shared-npm-modules.ts'

const files = {
	'node_modules/xstate/package.json': JSON.stringify({
		name: 'xstate',
		version: '5.0.0',
		exports: {
			'.': { import: './dist/xstate.esm.js' },
			'./actors': { import: './actors/dist/xstate-actors.esm.js' },
		},
	}),
	'node_modules/xstate/dist/xstate.esm.js':
		'export function createMachine() {}\n',
	'node_modules/xstate/actors/dist/xstate-actors.esm.js':
		'export const fromPromise = 1\n',
	'node_modules/cjs-only/package.json': JSON.stringify({
		name: 'cjs-only',
		main: 'index.js',
	}),
	'node_modules/cjs-only/index.js': 'module.exports = { value: 1 }\n',
	'src/vendor/lib.js': `export const big = ${JSON.stringify(
		'x'.repeat(sharedSourceModuleMinBytes),
	)}\n`,
	'src/a.js':
		'import { big } from "./vendor/lib.js"\nimport { big as b } from "./vendor/lib"\n',
	'src/bad.js': 'import { missing } from "./vendor/lib.js"\n',
	'src/typed.ts':
		'import type { Shape } from "./vendor/lib"\nexport type { Other } from "./vendor/lib"\nimport { big } from "./vendor/lib"\n',
}

function setupPlugin(input: {
	fromShared?: boolean
	excludedPackages?: ReadonlySet<string>
}) {
	const recorder = createSharedNpmModulesRecorder()
	const plugin = createSharedNpmModulesPlugin({
		files,
		fromShared: input.fromShared ?? false,
		excludedPackages: input.excludedPackages ?? new Set(),
		recorder,
	})
	let resolve = null as
		| ((args: {
				path: string
				resolveDir?: string
				kind: string
		  }) => { path: string; external: true } | undefined)
		| null
	let resolveRelative = null as
		| ((args: {
				path: string
				resolveDir?: string
				kind: string
				importer?: string
		  }) => Promise<{ path: string; external: true } | undefined>)
		| null
	plugin.setup({
		onResolve(options, callback) {
			// Bare specifiers resolve synchronously; relative ones parse files.
			if (options.filter.test('xstate')) {
				resolve = callback as unknown as NonNullable<typeof resolve>
			} else {
				resolveRelative = async (args) => await callback(args)
			}
		},
	})
	return { recorder, resolve: resolve!, resolveRelative: resolveRelative! }
}

test('ES module npm imports resolve to one shared module per entry file', () => {
	const { recorder, resolve } = setupPlugin({})
	expect(
		resolve({ path: 'xstate', resolveDir: 'src', kind: 'import-statement' }),
	).toEqual({
		path: './.__kody_shared__/xstate+dist+xstate.esm.js/index.js',
		external: true,
	})
	expect(
		resolve({ path: 'xstate', resolveDir: '', kind: 'dynamic-import' }),
	).toEqual({
		path: './.__kody_shared__/xstate+dist+xstate.esm.js/index.js',
		external: true,
	})
	expect([...recorder.keys]).toEqual([
		['xstate+dist+xstate.esm.js', 'node_modules/xstate/dist/xstate.esm.js'],
	])
	expect(packagesWithSeveralEntries(recorder)).toEqual(new Set())
	resolve({ path: 'xstate/actors', resolveDir: '', kind: 'import-statement' })
	expect(packagesWithSeveralEntries(recorder)).toEqual(new Set(['xstate']))
})

test('shared modules import each other from their own directory', () => {
	const { resolve } = setupPlugin({ fromShared: true })
	expect(
		resolve({
			path: 'xstate',
			resolveDir: 'node_modules/other/dist',
			kind: 'import-statement',
		}),
	).toEqual({ path: '../xstate+dist+xstate.esm.js/index.js', external: true })
})

test('CommonJS, require, excluded, and unresolved imports stay inlined', () => {
	const { recorder, resolve } = setupPlugin({
		excludedPackages: new Set(['xstate']),
	})
	expect(
		resolve({ path: 'cjs-only', resolveDir: '', kind: 'import-statement' }),
	).toBeUndefined()
	expect(
		resolve({ path: 'xstate', resolveDir: '', kind: 'import-statement' }),
	).toBeUndefined()
	expect(
		resolve({ path: 'missing', resolveDir: '', kind: 'import-statement' }),
	).toBeUndefined()
	expect(
		setupPlugin({}).resolve({
			path: 'xstate',
			resolveDir: '',
			kind: 'require-call',
		}),
	).toBeUndefined()
	expect(recorder.keys.size).toBe(0)
	expect([...recorder.inlinedPackages].sort()).toEqual(['cjs-only', 'xstate'])
})

test('a vendored leaf is shared under one key with or without its extension', async () => {
	const { recorder, resolveRelative } = setupPlugin({})
	const shared = {
		path: './.__kody_shared__/~src+src+vendor+lib.js/index.js',
		external: true,
	}
	await expect(
		resolveRelative({
			path: './vendor/lib.js',
			resolveDir: 'src',
			kind: 'import-statement',
			importer: 'src/a.js',
		}),
	).resolves.toEqual(shared)
	await expect(
		resolveRelative({
			path: './vendor/lib',
			resolveDir: 'src',
			kind: 'import-statement',
			importer: 'src/a.js',
		}),
	).resolves.toEqual(shared)
	expect([...recorder.keys.values()]).toEqual(['src/vendor/lib.js'])
	// Type-only imports are erased, so they do not block sharing.
	expect(
		await resolveRelative({
			path: './vendor/lib',
			resolveDir: 'src',
			kind: 'import-statement',
			importer: 'src/typed.ts',
		}),
	).toEqual(expect.objectContaining({ external: true }))
	expect(recorder.inlinedSourceFiles.size).toBe(0)
	// A missing export stays inlined, so esbuild reports it.
	await expect(
		resolveRelative({
			path: './vendor/lib.js',
			resolveDir: 'src',
			kind: 'import-statement',
			importer: 'src/bad.js',
		}),
	).resolves.toBeUndefined()
	await expect(
		resolveRelative({
			path: './vendor/lib',
			resolveDir: 'src',
			kind: 'require-call',
			importer: 'src/a.js',
		}),
	).resolves.toBeUndefined()
	expect([...recorder.inlinedSourceFiles]).toEqual(['src/vendor/lib.js'])
	expect(sourceFilesInlinedAndShared(recorder)).toEqual(
		new Set(['~src+src+vendor+lib.js']),
	)
})

test('shared modules that inline an npm package, directly or below, are reported', async () => {
	const cache: SharedNpmModuleCache = new Map<string, Promise<SharedNpmModule>>(
		[
			[
				'ui',
				Promise.resolve({
					modules: {},
					imports: ['helpers'],
					packageName: 'ui',
					inlinesPackages: false,
				}),
			],
			[
				'helpers',
				Promise.resolve({
					modules: {},
					imports: [],
					packageName: 'helpers',
					inlinesPackages: true,
				}),
			],
			[
				'pure',
				Promise.resolve({
					modules: {},
					imports: [],
					packageName: 'pure',
					inlinesPackages: false,
				}),
			],
		],
	)
	await expect(
		sharedNpmModulesInliningPackages({ cache, keys: ['ui', 'pure'] }),
	).resolves.toEqual(new Set(['ui', 'helpers']))
})

test('shared modules are placed under their key and collected transitively', async () => {
	const cache: SharedNpmModuleCache = new Map()
	cache.set(
		'a',
		Promise.resolve({
			modules: placeSharedNpmModule({
				key: 'a',
				mainModule: 'bundle.js',
				modules: {
					'bundle.js': 'import "../b/index.js"',
					'abc.wasm': { wasm: new ArrayBuffer(1) },
				},
			}),
			imports: ['b'],
		}),
	)
	cache.set(
		'b',
		Promise.resolve({
			modules: { '.__kody_shared__/b/index.js': 'import "../a/index.js"' },
			imports: ['a'],
		}),
	)
	const modules = await collectSharedNpmModules({ cache, keys: ['a'] })
	expect(Object.keys(modules).sort()).toEqual([
		'.__kody_shared__/a/abc.wasm',
		'.__kody_shared__/a/index.js',
		'.__kody_shared__/b/index.js',
	])
})
