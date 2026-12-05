import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { buildKodyModuleBundle } from '#worker/package-runtime/module-graph.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'
import type { SharedNpmModuleCache } from './shared-npm-modules.ts'

const sourceFiles = {
	'package.json': JSON.stringify({
		name: '@kentcdodds/shared-npm',
		dependencies: { machine: '1.0.0', legacy: '1.0.0' },
		kody: { exports: { './a': './src/a.ts', './b': './src/b.ts' } },
	}),
	'node_modules/machine/package.json': JSON.stringify({
		name: 'machine',
		version: '1.0.0',
		type: 'module',
		exports: { '.': './dist/index.js' },
	}),
	'node_modules/machine/dist/index.js':
		'export function createMachine(id) { return { id, marker: "machine-internals" } }\n',
	'node_modules/legacy/package.json': JSON.stringify({
		name: 'legacy',
		main: 'index.js',
	}),
	'node_modules/legacy/index.js':
		'module.exports = { legacy: "legacy-internals" }\n',
	'src/a.ts':
		'import { createMachine } from "machine"\nexport default () => createMachine("a")\n',
	'src/b.ts':
		'import { createMachine } from "machine"\nimport { legacy } from "legacy"\nexport default () => [createMachine("b"), legacy]\n',
}

const sharedPath = '.__kody_shared__/machine+dist+index.js/index.js'

test(
	'publish targets import an ES module npm package from one shared module',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const sharedModules: SharedNpmModuleCache = new Map()
		const build = (entryPoint: string) =>
			buildKodyModuleBundle({
				env,
				baseUrl: 'https://kody.dev',
				userId: 'user-shared-npm-modules',
				sourceFiles,
				entryPoint,
				sharedModules,
			})
		const a = await build('src/a.ts')
		const b = await build('src/b.ts')
		expect(sharedModules.size).toBe(1)
		for (const bundle of [a, b]) {
			const main = bundle.modules[bundle.mainModule]
			expect(typeof main).toBe('string')
			expect(main).toContain(`./${sharedPath}`)
			expect(main).not.toContain('machine-internals')
			expect(bundle.modules[sharedPath]).toContain('machine-internals')
		}
		expect(a.modules[sharedPath]).toBe(b.modules[sharedPath])
		// CommonJS stays inlined so esbuild can bridge its named exports.
		expect(b.modules[b.mainModule]).toContain('legacy-internals')
	},
)

test(
	'publish targets import a large vendored source leaf from one shared module',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const padding = `/*${'v'.repeat(17 * 1024)}*/\n`
		const files = {
			'package.json': JSON.stringify({
				name: '@kentcdodds/shared-source',
				kody: { exports: { './a': './src/a.ts', './b': './src/b.ts' } },
			}),
			'src/vendor/lib.js': `${padding}// A comment may say import "x" without importing it.\nconst state = { marker: "vendored-internals" }\nexport function make(id) { return { id, state } }\n`,
			'src/vendor/importer.js': `${padding}import { make } from "./lib.js"\nexport const wrapped = make("importer-internals")\n`,
			'src/small.js': 'export const small = "small-internals"\n',
			'src/a.ts':
				'import { make } from "./vendor/lib.js"\nimport { small } from "./small.js"\nexport default () => [make("a"), small]\n',
			'src/b.ts':
				'import { make } from "./vendor/lib.js"\nimport { wrapped } from "./vendor/importer.js"\nexport default () => [make("b"), wrapped]\n',
		}
		const sharedModules: SharedNpmModuleCache = new Map()
		const build = (entryPoint: string) =>
			buildKodyModuleBundle({
				env,
				baseUrl: 'https://kody.dev',
				userId: 'user-shared-source-modules',
				sourceFiles: files,
				entryPoint,
				sharedModules,
			})
		const a = await build('src/a.ts')
		const b = await build('src/b.ts')
		const libPath = '.__kody_shared__/~src+src+vendor+lib.js/index.js'
		expect([...sharedModules.keys()]).toEqual(['~src+src+vendor+lib.js'])
		for (const bundle of [a, b]) {
			const main = bundle.modules[bundle.mainModule]
			expect(main).toContain(`./${libPath}`)
			expect(main).not.toContain('vendored-internals')
			expect(bundle.modules[libPath]).toContain('vendored-internals')
		}
		expect(a.modules[a.mainModule]).toContain('small-internals')
		// A file with imports of its own stays inlined.
		expect(b.modules[b.mainModule]).toContain('importer-internals')
	},
)

test(
	'an ES module package that inlines a CommonJS dependency stays inlined',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const files = {
			'package.json': JSON.stringify({
				name: '@kentcdodds/shared-cjs-dependency',
				kody: { exports: { './a': './src/a.ts' } },
			}),
			'node_modules/ui/package.json': JSON.stringify({
				name: 'ui',
				type: 'module',
				exports: { '.': './index.js' },
			}),
			'node_modules/ui/index.js':
				'import react from "react"\nexport const Button = () => react.marker\n',
			'node_modules/react/package.json': JSON.stringify({
				name: 'react',
				main: 'index.js',
			}),
			'node_modules/react/index.js':
				'module.exports = { marker: "react-internals" }\n',
			'src/a.ts':
				'import react from "react"\nimport { Button } from "ui"\nexport default () => [react, Button()]\n',
		}
		const bundle = await buildKodyModuleBundle({
			env,
			baseUrl: 'https://kody.dev',
			userId: 'user-shared-npm-modules',
			sourceFiles: files,
			entryPoint: 'src/a.ts',
			sharedModules: new Map(),
		})
		const main = bundle.modules[bundle.mainModule] as string
		expect(main).not.toContain('.__kody_shared__')
		expect(main.split('react-internals')).toHaveLength(2)
		expect(
			Object.keys(bundle.modules).filter((path) =>
				path.startsWith('.__kody_shared__/'),
			),
		).toEqual([])
	},
)

test(
	'a missing export of a vendored leaf still fails the build',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const padding = `/*${'v'.repeat(17 * 1024)}*/\n`
		await expect(
			buildKodyModuleBundle({
				env,
				baseUrl: 'https://kody.dev',
				userId: 'user-shared-npm-modules',
				sourceFiles: {
					'package.json': JSON.stringify({
						name: '@kentcdodds/shared-missing-export',
						kody: { exports: { './a': './src/a.ts' } },
					}),
					'src/vendor/lib.js': `${padding}export const present = 1\n`,
					'src/a.ts':
						'import { missing } from "./vendor/lib"\nexport default () => missing\n',
				},
				entryPoint: 'src/a.ts',
				sharedModules: new Map(),
			}),
		).rejects.toThrow(/missing/)
	},
)
