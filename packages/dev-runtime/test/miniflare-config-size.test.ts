/**
 * Local Kody hands Wrangler about 2,100 origin modules. Miniflare releases whose
 * Cap'n Proto arena grew linearly copied the whole workerd config buffer for
 * each module and spent about 25 s before workerd started, on every one-shot
 * `kody execute --local`. Guard that the Wrangler this package depends on
 * boots a worker with that many additional modules in seconds.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const wranglerBin = join(
	dirname(require.resolve('wrangler/package.json')),
	'bin/wrangler.js',
)

async function freePort() {
	const server = createServer()
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const address = server.address()
	await new Promise((resolve) => server.close(resolve))
	assert.ok(address && typeof address === 'object')
	return address.port
}

test(
	'wrangler dev boots a worker with 2,000 additional modules in seconds',
	{ skip: process.platform === 'win32' && 'process groups are POSIX only' },
	async () => {
		const root = mkdtempSync(join(tmpdir(), 'kody-many-modules-'))
		const workerDir = join(root, 'worker')
		mkdirSync(join(workerDir, 'assets'), { recursive: true })
		const filler = JSON.stringify('x'.repeat(16_000))
		const chunks = 2_000
		for (let index = 0; index < chunks; index++) {
			writeFileSync(
				join(workerDir, 'assets', `chunk-${index}.js`),
				`export const value = ${filler}\n`,
			)
		}
		writeFileSync(
			join(workerDir, 'index.js'),
			[
				"import { value } from './assets/chunk-0.js'",
				'export default { fetch() { return new Response(String(value.length)) } }',
				'',
			].join('\n'),
		)
		writeFileSync(
			join(workerDir, 'wrangler.json'),
			JSON.stringify({
				name: 'many-modules',
				main: 'index.js',
				compatibility_date: '2026-04-16',
				no_bundle: true,
				find_additional_modules: true,
				rules: [{ type: 'ESModule', globs: ['**/*.js'] }],
			}),
		)
		const port = await freePort()
		const inspectorPort = await freePort()
		const started = performance.now()
		const child = spawn(
			process.execPath,
			[
				wranglerBin,
				'dev',
				'-c',
				join(workerDir, 'wrangler.json'),
				'--local',
				'--persist-to',
				join(root, 'state'),
				'--port',
				String(port),
				'--ip',
				'127.0.0.1',
				'--inspector-port',
				String(inspectorPort),
				'--show-interactive-dev-session=false',
			],
			{
				cwd: workerDir,
				detached: true,
				stdio: 'ignore',
				env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' },
			},
		)
		try {
			let body: string | null = null
			while (body === null && performance.now() - started < 60_000) {
				body = await fetch(`http://127.0.0.1:${port}/`)
					.then((response) => (response.ok ? response.text() : null))
					.catch(() => null)
				if (body === null) await new Promise((r) => setTimeout(r, 100))
			}
			const elapsedMs = performance.now() - started
			assert.equal(body, '16000')
			assert.ok(
				elapsedMs < 15_000,
				`wrangler dev took ${Math.round(elapsedMs)} ms to serve ${chunks} modules`,
			)
		} finally {
			try {
				process.kill(-child.pid!, 'SIGKILL')
			} catch {}
			rmSync(root, { recursive: true, force: true })
		}
	},
)
