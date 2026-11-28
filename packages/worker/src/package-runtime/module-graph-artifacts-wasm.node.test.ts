import { expect, test } from 'vitest'
import { materializePublishedArtifactModules } from './module-graph-artifacts.ts'

// Open item 16: composing package A over a package B artifact that holds a
// Wasm module must fail loudly instead of turning bytes into source text.
test('import composition rejects a dependency artifact Wasm module by name', async () => {
	await expect(
		materializePublishedArtifactModules({
			artifactPrefix: '.__kody_linked__/artifacts/b',
			modules: {
				'main.js': 'import mod from "./add.wasm"; export { mod }',
				'add.wasm': { wasm: new Uint8Array([0, 97, 115, 109]).buffer },
			},
			omitRuntimeModules: true,
		}),
	).rejects.toThrow('"add.wasm" is a Wasm module')
})
