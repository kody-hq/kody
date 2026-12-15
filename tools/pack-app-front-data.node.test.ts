import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, test } from 'vitest'
import { disposableEmailDomainList } from '../packages/worker/src/identity/disposable-email-domains.ts'
import {
	packFrontPublicSuffixData,
	renderPackedDisposableEmailDomains,
} from './pack-app-front-data.ts'

function importModule(source: string) {
	return import(
		`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
	)
}

test('packed public suffix data exports the exact upstream values and typed arrays', async () => {
	const require = createRequire(import.meta.url)
	const triePath = path.join(
		path.dirname(require.resolve('tldts/package.json')),
		'dist/es6/src/data/trie.js',
	)
	const [upstream, packed] = await Promise.all([
		import(pathToFileURL(triePath).href),
		build({
			entryPoints: [triePath],
			bundle: true,
			format: 'esm',
			write: false,
			minify: true,
			external: ['node:zlib'],
			plugins: [packFrontPublicSuffixData],
		}),
	])
	const [file] = packed.outputFiles
	assert(file)
	expect(file.text).toContain('brotliDecompressSync')
	expect(await importModule(file.text)).toEqual(upstream)
})

test('packed disposable email data exports the complete canonical list', async () => {
	const packed = await importModule(renderPackedDisposableEmailDomains())
	expect(packed.disposableEmailDomainList).toEqual(disposableEmailDomainList)
})
