import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import type { Plugin } from 'vite'
import {
	presentationEngineArtifactPath,
	workbookEngineArtifactPath,
} from '../packages/worker/src/files/origin-engine-artifacts.ts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

type BuiltOriginEngineBundle = {
	bytes: Uint8Array
	digest: string
}

export type BuiltOriginEngineBundles = {
	workbook: BuiltOriginEngineBundle
	presentation: BuiltOriginEngineBundle
}

async function buildSingleEngineBundle(
	entryRelativePath: string,
): Promise<BuiltOriginEngineBundle> {
	const result = await build({
		absWorkingDir: repoRoot,
		entryPoints: [path.join(repoRoot, entryRelativePath)],
		bundle: true,
		format: 'esm',
		splitting: false,
		platform: 'browser',
		conditions: ['workerd', 'worker'],
		minify: true,
		keepNames: true,
		target: 'es2022',
		write: false,
		external: ['node:*', 'cloudflare:*'],
		define: {
			__KODY_ORIGIN_ENGINE_LOADER__: 'false',
		},
	})
	const output = result.outputFiles[0]
	if (!output) {
		throw new Error(`esbuild emitted no output for ${entryRelativePath}`)
	}
	const bytes = output.contents
	const digest = createHash('sha256').update(bytes).digest('hex')
	return { bytes, digest }
}

export async function buildOriginEngineBundles(): Promise<BuiltOriginEngineBundles> {
	const [workbook, presentation] = await Promise.all([
		buildSingleEngineBundle(
			'packages/worker/src/files/workbook-engine-worker.ts',
		),
		buildSingleEngineBundle(
			'packages/worker/src/files/presentation-engine-worker.ts',
		),
	])
	return { workbook, presentation }
}

export function serveOriginEngineBundles(
	bundles: BuiltOriginEngineBundles,
): Plugin {
	const workbookPath = workbookEngineArtifactPath(bundles.workbook.digest)
	const presentationPath = presentationEngineArtifactPath(
		bundles.presentation.digest,
	)
	return {
		name: 'kody-serve-origin-engines',
		generateBundle() {
			if (this.environment.name !== 'client') return
			this.emitFile({
				type: 'asset',
				fileName: workbookPath.slice(1),
				source: bundles.workbook.bytes,
			})
			this.emitFile({
				type: 'asset',
				fileName: presentationPath.slice(1),
				source: bundles.presentation.bytes,
			})
		},
	}
}
