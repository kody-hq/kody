import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const pkg = createRequire(import.meta.url)('../package.json')

export function buildCli() {
	return build({
		absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
		entryPoints: ['src/bin.ts', 'src/cli.ts', 'src/skill-refresh.ts'],
		outdir: 'dist',
		bundle: true,
		splitting: true,
		format: 'esm',
		platform: 'node',
		target: 'node22',
		mainFields: ['module', 'main'],
		external: [...Object.keys(pkg.dependencies), 'msw', 'kody:*'],
		banner: {
			js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
		},
		sourcemap: true,
		sourcesContent: false,
		logLevel: 'warning',
	})
}
