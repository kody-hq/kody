import { runEdge } from './effect/edge.ts'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import * as esbuild from 'esbuild'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { sha256Hex } from './sha256.ts'
import {
	type BundledWasmModule,
	createWasmUrlBundlePlugin,
} from './wasm-bundle-plugin.ts'

const wasmBytes = new Uint8Array([
	0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
])
let dir: string

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'kody-wasm-url-'))
	await writeFile(join(dir, 'add.wasm'), wasmBytes)
})

afterEach(async () => {
	await rm(dir, { recursive: true, force: true })
})

async function bundleClient(source: string) {
	await writeFile(join(dir, 'client.ts'), source)
	const collected = new Map<string, BundledWasmModule>()
	const result = await esbuild.build({
		entryPoints: [join(dir, 'client.ts')],
		bundle: true,
		write: false,
		format: 'esm',
		platform: 'browser',
		logLevel: 'silent',
		plugins: [
			createWasmUrlBundlePlugin({
				collected,
				readBytes: async ({ path, resolveDir }) => {
					try {
						return new Uint8Array(
							await readFile(resolve(resolveDir ?? dir, path)),
						)
					} catch {
						return undefined
					}
				},
			}) as esbuild.Plugin,
		],
	})
	return { code: result.outputFiles[0]!.text, collected }
}

async function bundleError(source: string) {
	try {
		await bundleClient(source)
	} catch (error) {
		return String(error)
	}
	throw new Error('expected the client bundle to fail')
}

test('a ?url import becomes the hashed asset URL next to the client module', async () => {
	const sha256 = await runEdge(sha256Hex(wasmBytes))
	const { code, collected } = await bundleClient(
		"import url from './add.wasm?url'\nconsole.log(url)\n",
	)
	expect(code).toContain(
		`new URL("./wasm/${sha256}.wasm", import.meta.url).href`,
	)
	expect([...collected.keys()]).toEqual([sha256])
	expect(collected.get(sha256)?.bytes).toEqual(wasmBytes)
})

test('a plain .wasm import in a browser bundle names ?url', async () => {
	expect(
		await bundleError("import mod from './add.wasm'\nconsole.log(mod)\n"),
	).toContain('import url from "./add.wasm?url"')
})

test('other suffixes, dynamic imports, and missing files are refused', async () => {
	expect(
		await bundleError("import raw from './add.wasm?raw'\nconsole.log(raw)\n"),
	).toContain('the only supported suffix on a .wasm import is `?url`')
	expect(
		await bundleError("console.log(import('./add.wasm?url'))\n"),
	).toContain('dynamic `import()` of .wasm is not supported')
	expect(
		await bundleError("import url from './gone.wasm?url'\nconsole.log(url)\n"),
	).toContain('no such file in the package')
})
