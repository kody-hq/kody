import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import {
	checkOriginTotalServerBudget,
	measureOriginServerModules,
} from './origin-total-server-budget.ts'

const tempDirs: Array<string> = []

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!
		await rm(dir, { recursive: true, force: true })
	}
})

async function createTempServerDir() {
	const dir = await mkdtemp(path.join(tmpdir(), 'kody-total-server-budget-'))
	tempDirs.push(dir)
	await mkdir(path.join(dir, 'assets'), { recursive: true })
	return dir
}

test('sums all origin dist/server JS modules while ignoring maps, wasm, and wrangler.json', async () => {
	const dir = await createTempServerDir()
	await writeFile(path.join(dir, 'index.js'), 'export const a = 1\n')
	await writeFile(
		path.join(dir, 'index.js.map'),
		'{"version":3,"sources":[],"mappings":""}',
	)
	await writeFile(path.join(dir, 'wrangler.json'), '{"main":"index.js"}')
	await writeFile(path.join(dir, 'assets', 'lazy.mjs'), 'export const b = 2\n')
	await writeFile(
		path.join(dir, 'assets', 'helper.cjs'),
		'module.exports = 3\n',
	)
	await writeFile(path.join(dir, 'assets', 'esbuild.wasm'), Buffer.alloc(1024))

	const measured = await measureOriginServerModules(dir)
	expect(measured.moduleCount).toBe(3)
	expect(measured.totalBytes).toBe(
		Buffer.byteLength('export const a = 1\n') +
			Buffer.byteLength('export const b = 2\n') +
			Buffer.byteLength('module.exports = 3\n'),
	)
})

test('passes when total origin server module bytes are within budget', async () => {
	const dir = await createTempServerDir()
	await writeFile(path.join(dir, 'index.js'), 'export const ok = true\n')
	await writeFile(path.join(dir, 'assets', 'chunk.js'), 'export const x = 1\n')

	const result = await checkOriginTotalServerBudget({
		serverDir: dir,
		maxBytes: 100,
	})
	expect(result.moduleCount).toBe(2)
	expect(result.totalBytes).toBeLessThanOrEqual(100)
	expect(result.maxBytes).toBe(100)
})

test('fails with largest attributed contributors across all modules when over budget', async () => {
	const dir = await createTempServerDir()
	const heavyChunk = `export const big = "${'x'.repeat(200)}"\n`
	const smallChunk = 'export const small = 1\n'
	const unmappedChunk = `export const raw = "${'y'.repeat(80)}"\n`

	await writeFile(path.join(dir, 'assets', 'heavy.js'), heavyChunk)
	await writeFile(
		path.join(dir, 'assets', 'heavy.js.map'),
		JSON.stringify({
			version: 3,
			sources: ['../../../node_modules/heavy-engine/index.js'],
			mappings: 'AAAA',
		}),
	)
	await writeFile(path.join(dir, 'index.js'), smallChunk)
	await writeFile(
		path.join(dir, 'index.js.map'),
		JSON.stringify({
			version: 3,
			sources: ['../../../packages/worker/src/production-worker.ts'],
			mappings: 'AAAA',
		}),
	)
	await writeFile(path.join(dir, 'assets', 'unmapped.js'), unmappedChunk)

	await expect(
		checkOriginTotalServerBudget({
			serverDir: dir,
			maxBytes: 100,
		}),
	).rejects.toThrow(
		/exceeded the 100-byte budget[\s\S]*node_modules\/heavy-engine\/index\.js[\s\S]*assets\/unmapped\.js[\s\S]*packages\/worker\/src\/production-worker\.ts/,
	)
})
