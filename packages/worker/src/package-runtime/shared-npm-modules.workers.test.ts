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
