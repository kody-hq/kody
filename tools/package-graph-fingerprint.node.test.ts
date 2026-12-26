import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Plugin } from 'esbuild'
import { expect, test } from 'vitest'
import { packageGraphFingerprint } from './package-graph-fingerprint.ts'

/** Build as if `file` had been edited. */
function edited(file: string, edit: (source: string) => string): Plugin {
	return {
		name: 'edited',
		setup(pluginBuild) {
			pluginBuild.onLoad({ filter: /\.ts$/ }, async (args) => {
				if (!args.path.endsWith(path.normalize(file))) return null
				const source = await readFile(args.path, 'utf8')
				const next = edit(source)
				if (next === source) throw new Error(`The edit missed ${file}`)
				return { contents: next, loader: 'ts' }
			})
		},
	}
}

const fingerprintWith = (file: string, edit: (source: string) => string) =>
	packageGraphFingerprint({ plugins: [edited(file, edit)] })

test('the fingerprint is stable, and only code changes move it', async () => {
	const current = await packageGraphFingerprint()

	expect(current).toMatch(/^[0-9a-f]{64}$/)
	expect(await packageGraphFingerprint()).toBe(current)
	expect(
		await fingerprintWith(
			'package-runtime/local-execute-package-graph.ts',
			(source) => `// a comment\n${source}`,
		),
	).toBe(current)
})

test.each([
	[
		'the secret-aware fetch rewrite',
		'package-runtime/rewrite-local-execute-secret-fetch.ts',
		'__kodySecretRef',
	],
	[
		'module path layout',
		'package-runtime/module-graph-path-basics.ts',
		'.__kody_virtual__',
	],
	[
		'the runtime shim behind a deferred import',
		'package-runtime/local-execute-runtime-support.ts',
		'packageBindings',
	],
	[
		'the parser behind a deferred import',
		'src/compact-javascript-module.ts',
		'module',
	],
])('an edit to %s changes the fingerprint', async (_, file, text) => {
	expect(
		await fingerprintWith(file, (source) =>
			source.replaceAll(text, `${text}Edited`),
		),
	).not.toBe(await packageGraphFingerprint())
})
