import { build } from 'esbuild'

/** Bundle only trusted platform code. No tenant source, SSR or manifest. */
export async function buildOrgHost() {
	const { outputFiles } = await build({
		entryPoints: ['packages/worker/src/org-host/worker.ts'],
		bundle: true,
		platform: 'browser',
		conditions: ['workerd', 'worker'],
		external: ['cloudflare:workers', 'node:buffer'],
		target: 'es2022',
		format: 'esm',
		minify: true,
		write: false,
	})
	const [worker] = outputFiles
	if (!worker || outputFiles.length !== 1 || worker.contents.length > 64 * 1024)
		throw new Error('Expected a single org host module under 64 KiB.')
	return worker.text
}
