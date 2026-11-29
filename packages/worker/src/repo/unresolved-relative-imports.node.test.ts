import * as Effect from 'effect/Effect'
import { expect, test } from 'vitest'
import { collectUnbundleableImports } from './unresolved-relative-imports.ts'

test('collects unresolved static and Wasm imports through the entrypoint graph', async () => {
	const result = await Effect.runPromise(
		collectUnbundleableImports({
			entryPoints: ['src/index.ts', 'src/broken.ts'],
			files: {
				'src/index.ts': 'import("./child"); import("./optional");',
				'src/child.ts': 'import "./missing"; import "./module.wasm";',
				'src/broken.ts': 'import (',
			},
		}),
	)
	expect(result).toEqual({
		unresolved: [{ importer: 'src/child.ts', specifier: './missing' }],
		wasm: [{ importer: 'src/child.ts', specifier: './module.wasm' }],
	})
})
