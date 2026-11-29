import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadPackageGraphWasm } from '../src/local-package-graph-wasm.js'

const bytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
const sha256 = createHash('sha256').update(bytes).digest('hex')
const name = '.__kody_packages__/a/.__kody_wasm__/x.wasm'

test('loadPackageGraphWasm uses inline bytes without fetching', async () => {
	const [module] = await loadPackageGraphWasm({
		refs: [
			{
				name,
				sha256,
				byteSize: 8,
				base64: Buffer.from(bytes).toString('base64'),
			},
		],
		apiUrl: 'https://api.example.test',
		fetchFn: async () => assert.fail('fetched inline Wasm'),
		cacheDir: mkdtempSync(join(tmpdir(), 'kody-wasm-')),
	})
	assert.deepEqual([...module!.wasm], [...bytes])
})

test('loadPackageGraphWasm fetches granted bytes once, then reads the sha256 cache', async () => {
	const cacheDir = mkdtempSync(join(tmpdir(), 'kody-wasm-'))
	const requests: Array<{ url: string; grant: string | null }> = []
	const fetchFn = (async (url: URL, init?: RequestInit) => {
		requests.push({
			url: String(url),
			grant: new Headers(init?.headers).get('x-kody-package-wasm-grant'),
		})
		return new Response(bytes)
	}) as typeof fetch
	const refs = [{ name, sha256, byteSize: 8, grant: 'kwg1.grant' }]
	for (let run = 0; run < 2; run++) {
		const [module] = await loadPackageGraphWasm({
			refs,
			apiUrl: 'https://api.example.test',
			fetchFn,
			cacheDir,
		})
		assert.deepEqual([...module!.wasm], [...bytes])
	}
	assert.deepEqual(requests, [
		{
			url: `https://api.example.test/v1/local-execute/package-wasm/${sha256}`,
			grant: 'kwg1.grant',
		},
	])
	assert.deepEqual(
		[...readFileSync(join(cacheDir, 'wasm', `${sha256}.wasm`))],
		[...bytes],
	)
	if (process.platform !== 'win32') {
		assert.equal(statSync(join(cacheDir, 'wasm')).mode & 0o777, 0o700)
		assert.equal(
			statSync(join(cacheDir, 'wasm', `${sha256}.wasm`)).mode & 0o777,
			0o600,
		)
	}
})

test('loadPackageGraphWasm rejects bytes that do not match their sha256', async () => {
	await assert.rejects(
		() =>
			loadPackageGraphWasm({
				refs: [{ name, sha256, byteSize: 8, grant: 'kwg1.grant' }],
				apiUrl: 'https://api.example.test',
				fetchFn: (async () =>
					new Response(new Uint8Array(8))) as unknown as typeof fetch,
				cacheDir: mkdtempSync(join(tmpdir(), 'kody-wasm-')),
			}),
		/failed its integrity check/,
	)
})
