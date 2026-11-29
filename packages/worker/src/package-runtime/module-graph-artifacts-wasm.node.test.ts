import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { expect, test } from 'vitest'
import { snapshotStringToBytes } from '#universal/package-file-media.ts'
import { materializePublishedArtifactModules } from './module-graph-artifacts.ts'

// Open item 16: composing package A over a package B artifact that holds a
// Wasm module carries the bytes unchanged (latin1, like binary source files).
test('import composition carries a dependency artifact Wasm module byte for byte', async () => {
	const bytes = Uint8Array.from({ length: 256 }, (_, index) => index)
	const modules = await runEdge(
		materializePublishedArtifactModules({
			artifactPrefix: '.__kody_linked__/artifacts/b',
			modules: {
				'main.js': 'import mod from "./add.wasm"; export { mod }',
				'add.wasm': { wasm: bytes.slice().buffer },
			},
			omitRuntimeModules: true,
		}),
	)
	const path = '.__kody_linked__/artifacts/b/add.wasm'
	expect(snapshotStringToBytes(modules[path]!, path)).toEqual(bytes)
})
