import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { expect, test, vi } from 'vitest'

const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 0, 255, 128])

vi.mock('#worker/package-runtime/module-graph-hydration.ts', () => ({
	resolveCurrentDynamicPackageArtifact: vi.fn(() =>
		Effect.succeed({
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
		}),
	),
}))

const { linkUploadedPackageImports: linkUploadedPackageImportsEffect } =
	await import('./link-dependencies.ts')
const linkUploadedPackageImports = (
	...args: Parameters<typeof linkUploadedPackageImportsEffect>
) => runEdge(linkUploadedPackageImportsEffect(...args))

test('a linked dependency keeps its Wasm modules as Worker Loader bytes', async () => {
	const placeholder = '.__kody_linked__/@them__engine/run.js'
	const linked = await linkUploadedPackageImports({
		env: {} as Env,
		baseUrl: 'https://kody.test',
		userId: 'user_1',
		modules: {
			'index.js': `import run from './${placeholder}'\nexport default run\n`,
		},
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
})
