import { expect, test, vi } from 'vitest'
import { workerLoaderModulesByteSize } from './module-hashes.ts'

const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 0, 255, 128])

vi.mock('#worker/package-runtime/module-graph-hydration.ts', () => ({
	resolveCurrentDynamicPackageArtifact: vi.fn(async () => ({
		sourceId: 'src_engine',
		publishedCommit: 'a'.repeat(40),
		mainModule: 'dist/main.js',
		modules: {
			'dist/main.js':
				'import engine from "./.__kody_wasm__/engine.wasm"\nexport default function run() { return engine }\n',
			'dist/.__kody_wasm__/engine.wasm': { wasm: wasm.slice().buffer },
		},
		dependencies: [],
		packageContext: { packageId: 'pkg_engine' },
	})),
}))

const { linkUploadedPackageImports } = await import('./link-dependencies.ts')

test('a linked dependency keeps its Wasm modules as Worker Loader bytes', async () => {
	const placeholder = '.__kody_linked__/@them__engine/run.js'
	const uploadedModules = {
		'index.js': `import run from './${placeholder}'\nexport default run\n`,
	}
	const linked = await linkUploadedPackageImports({
		env: {} as Env,
		baseUrl: 'https://kody.test',
		userId: 'user_1',
		modules: uploadedModules,
		linkedImports: new Map([[placeholder, 'kody:@them/engine/run']]),
		referenced: new Set([placeholder]),
	})
	const wasmEntries = Object.entries(linked.modules).filter(([path]) =>
		path.endsWith('.wasm'),
	)
	expect(wasmEntries).toHaveLength(1)
	const [, module] = wasmEntries[0]!
	expect(typeof module).toBe('object')
	expect(new Uint8Array((module as { wasm: ArrayBuffer }).wasm)).toEqual(wasm)
	expect(linked.linkedBytes).toBe(
		workerLoaderModulesByteSize(linked.modules) -
			workerLoaderModulesByteSize(uploadedModules),
	)
})
