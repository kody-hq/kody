import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, type Plugin } from 'esbuild'
import { workerBundlerSourceEntries } from './worker-additional-module-allowlist.ts'

export const packageGraphFingerprintDefine =
	'__KODY_PACKAGE_GRAPH_FINGERPRINT__'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

const generatedModuleSources: Record<string, string> = {
	...Object.fromEntries(
		Object.entries(workerBundlerSourceEntries).map(([name, source]) => [
			name,
			`./${source}`,
		]),
	),
	'worker-bundler.mjs': '@cloudflare/worker-bundler',
	'worker-bundler-typescript.mjs': '@cloudflare/worker-bundler/typescript',
	'oauth-provider.mjs': '@cloudflare/workers-oauth-provider',
}

/**
 * Follow every deferred module into its source, so a change behind an
 * `import()` counts too. An unlisted generated module fails the build. Only
 * the guide catalog and the capability manifests stay out: they are
 * documentation and MCP tool data, which no graph build reads.
 */
function graphBuildModulesPlugin(root: string): Plugin {
	const workerDir = path.join(root, 'packages/worker')
	return {
		name: 'package-graph-build-modules',
		setup(pluginBuild) {
			pluginBuild.onResolve({ filter: /^cloudflare:/ }, (args) => ({
				path: args.path,
				external: true,
			}))
			pluginBuild.onResolve(
				{
					filter:
						/\/generated\/guide-(catalog|metadata)\.mjs$|\/manifest\/[^/]+\.generated\.mjs$/,
				},
				(args) => ({ path: args.path, external: true }),
			)
			pluginBuild.onResolve(
				{ filter: /\.kody-generated\/[^/]+\.mjs$/ },
				async (args) => {
					const name = path.basename(args.path)
					const source = generatedModuleSources[name]
					if (!source) {
						return {
							errors: [
								{
									text: `The package graph fingerprint does not know the source of generated module "${name}". Add it to tools/package-graph-fingerprint.ts.`,
								},
							],
						}
					}
					return await pluginBuild.resolve(source, {
						kind: args.kind,
						resolveDir: workerDir,
					})
				},
			)
			pluginBuild.onLoad({ filter: /\.wasm$/ }, async (args) => ({
				contents: createHash('sha256')
					.update(await readFile(args.path))
					.digest('hex'),
				loader: 'text',
			}))
		},
	}
}

/**
 * Hash of the code that builds, caches, and signs a local-execute package
 * graph: the isolate's entry point bundled with everything it can reach. The
 * Workers get it as a build-time define and key cached graphs on it, so an
 * edit to that code retires every cached graph and any other deploy keeps
 * them. Reachability comes from the bundler, never from a list someone has to
 * maintain. It errs wide: unrelated code that tree shaking cannot drop also
 * changes it, which only costs a rebuild.
 */
export async function packageGraphFingerprint(
	options: { root?: string; plugins?: Array<Plugin> } = {},
) {
	const root = options.root ?? repoRoot
	const result = await build({
		absWorkingDir: root,
		stdin: {
			contents: `export { runIsolatedLocalExecutePackageGraphServe } from '#worker/package-runtime/isolated-local-execute-package-graph.ts'`,
			resolveDir: path.join(root, 'packages/worker/src'),
			loader: 'ts',
		},
		bundle: true,
		write: false,
		format: 'esm',
		platform: 'node',
		conditions: ['workerd', 'worker', 'browser'],
		target: 'es2024',
		// Minified output has no comments or file paths.
		minify: true,
		// Per-file tsconfig lookups can add or drop a "use strict" line between
		// identical runs.
		tsconfigRaw: { compilerOptions: { jsx: 'react-jsx' } },
		loader: { '.md': 'text', '.css': 'text' },
		plugins: [...(options.plugins ?? []), graphBuildModulesPlugin(root)],
		logLevel: 'error',
	})
	const output = result.outputFiles[0]
	if (!output)
		throw new Error('The package graph fingerprint bundle was empty.')
	return createHash('sha256').update(output.contents).digest('hex')
}
