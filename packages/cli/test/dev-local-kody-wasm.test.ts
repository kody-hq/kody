/**
 * `kody dev` on the real local Kody: a package with a server-side `.wasm`
 * import syncs its real non-zero Wasm bytes into local Kody without tripping
 * the production-only early-access gate, and executes the compiled Wasm module.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
	createLocalKodyUpstream,
	startLocalKody,
	type LocalKody,
} from '../src/dev/local-kody.js'
import { loadPackageManifest } from '../src/package-manifest.js'

const devRuntimeBuilt = existsSync(
	join(
		dirname(fileURLToPath(import.meta.url)),
		'../../dev-runtime/dist/index.js',
	),
)

// (module (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add))
const addWasmBytes = new Uint8Array([
	0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x07, 0x01, 0x60, 0x02,
	0x7f, 0x7f, 0x01, 0x7f, 0x03, 0x02, 0x01, 0x00, 0x07, 0x07, 0x01, 0x03, 0x61,
	0x64, 0x64, 0x00, 0x00, 0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01,
	0x6a, 0x0b,
])

test(
	'kody dev syncs and executes a package with a server .wasm import on local Kody',
	{
		skip:
			!devRuntimeBuilt &&
			!process.env.KODY_REQUIRE_DEV_RUNTIME &&
			'build @kodycodes/dev-runtime first',
		timeout: 240_000,
	},
	async () => {
		const scratch = await realpath(
			await mkdtemp(join(tmpdir(), 'kody-dev-wasm-')),
		)
		const cache = await mkdtemp(join(tmpdir(), 'kody-dev-wasm-cache-'))
		const previousCache = process.env.KODY_CACHE_DIR
		process.env.KODY_CACHE_DIR = cache
		const pkgRoot = join(scratch, 'wasm-app')
		await mkdir(join(pkgRoot, 'src'), { recursive: true })
		await writeFile(
			join(pkgRoot, 'package.json'),
			`${JSON.stringify(
				{
					name: '@dev/wasm-app',
					version: '0.0.0',
					type: 'module',
					exports: { '.': './src/index.ts' },
					kody: { id: 'wasm-app', description: 'Local dev Wasm fixture' },
				},
				null,
				2,
			)}\n`,
		)
		await writeFile(join(pkgRoot, 'README.md'), '# wasm-app\n\nFixture.\n')
		await writeFile(join(pkgRoot, 'AGENTS.md'), '# wasm-app\n\nFixture.\n')
		await writeFile(
			join(pkgRoot, 'src/index.ts'),
			`import addWasm from './add.wasm'\nexport default async function add(a: number, b: number) {\n\tconst instance = await WebAssembly.instantiate(addWasm)\n\tconst fn = instance.exports.add as (x: number, y: number) => number\n\treturn fn(a, b)\n}\n`,
		)
		await writeFile(join(pkgRoot, 'src/add.wasm'), addWasmBytes)

		let localKody: LocalKody | null = null
		try {
			const manifest = await loadPackageManifest(pkgRoot)
			localKody = await startLocalKody({
				manifest,
				packageAppPort: 0,
			})
			const upstream = createLocalKodyUpstream({
				kody: localKody,
				manifest,
			})
			await upstream.sync()

			const execRes = await fetch(`${localKody.origin}/v1/execute`, {
				method: 'POST',
				headers: {
					authorization: `Bearer ${localKody.apiToken}`,
					'content-type': 'application/json',
				},
				body: JSON.stringify({
					code: `import add from 'kody:@${localKody.username}/wasm-app'\nexport default async () => await add(19, 23)\n`,
				}),
			})
			const body = (await execRes.json()) as {
				ok?: boolean
				result?: unknown
				structuredContent?: { result?: unknown }
				error?: unknown
			}
			assert.equal(
				execRes.ok,
				true,
				`Expected local execute to succeed, got ${execRes.status}: ${JSON.stringify(body)}`,
			)
			assert.equal(
				body.structuredContent?.result ?? body.result,
				42,
				`Expected 42 from Wasm add(19, 23), got: ${JSON.stringify(body)}`,
			)
		} finally {
			await localKody?.close()
			if (previousCache === undefined) delete process.env.KODY_CACHE_DIR
			else process.env.KODY_CACHE_DIR = previousCache
			await rm(scratch, { recursive: true, force: true })
			await rm(cache, { recursive: true, force: true })
		}
	},
)
