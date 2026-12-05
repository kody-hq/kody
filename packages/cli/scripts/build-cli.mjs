import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const pkg = createRequire(import.meta.url)('../package.json')

export function buildCli({ write = true, metafile = false } = {}) {
	return build({
		absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
		entryPoints: ['src/bin.ts', 'src/cli.ts', 'src/skill-refresh.ts'],
		outdir: 'dist',
		write,
		metafile,
		bundle: true,
		splitting: true,
		format: 'esm',
		platform: 'node',
		target: 'node22',
		define: {
			KODY_CLI_BUILT_AT: JSON.stringify(process.env.KODY_CLI_BUILT_AT ?? ''),
		},
		mainFields: ['module', 'main'],
		external: [...Object.keys(pkg.dependencies), 'msw', 'kody:*'],
		banner: {
			js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
		},
		sourcemap: write,
		sourcesContent: false,
		logLevel: 'warning',
	})
}
