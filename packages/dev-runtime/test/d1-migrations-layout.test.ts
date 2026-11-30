/**
 * Guard that `applyLocalD1Migrations` (direct `node:sqlite` writes) matches
 * Miniflare/Wrangler's on-disk D1 SQLite layout and `d1_migrations` ledger,
 * and that startup emits status lines for migrations, workers, and serving.
 */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { startDevRuntime as startDevRuntimeFn } from '../src/index.ts'

const execFileAsync = promisify(execFile)
const require = createRequire(import.meta.url)
const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distIndex = join(pkgDir, 'dist', 'index.js')
const wranglerBin = join(
	dirname(require.resolve('wrangler/package.json')),
	'bin/wrangler.js',
)

test(
	'node:sqlite D1 migrations match Wrangler/Miniflare layout and emit startup status',
	{ skip: !existsSync(distIndex) && 'build @kodycodes/dev-runtime first' },
	async () => {
		const { startDevRuntime } = (await import(distIndex)) as {
			startDevRuntime: typeof startDevRuntimeFn
		}
		const stateDir = mkdtempSync(join(tmpdir(), 'kody-d1-layout-'))
		const statuses: Array<string> = []
		let runtime: Awaited<ReturnType<typeof startDevRuntime>> | null = null
		try {
			runtime = await startDevRuntime({
				stateDir,
				username: 'd1check',
				onStatus: (message) => statuses.push(message),
			})
			assert.equal(statuses[0], 'Applying local D1 migrations (first run)...')
			assert.equal(statuses[1], 'Starting local Kody workers...')
			assert.equal(statuses[2], `Local Kody serving at ${runtime.origin}.`)
			await runtime.close()
			runtime = null

			const persistDir = join(stateDir, 'wrangler')
			const configsDir = join(stateDir, 'config')
			for (const [binding, worker] of [
				['APP_DB', 'origin'],
				['AUDIT_DB', 'origin'],
				['JOBS_DB', 'jobs'],
			] as const) {
				const { stdout, stderr } = await execFileAsync(
					process.execPath,
					[
						wranglerBin,
						'd1',
						'migrations',
						'list',
						binding,
						'--local',
						'--persist-to',
						persistDir,
						'-c',
						join(configsDir, worker, 'wrangler.json'),
					],
					{
						cwd: stateDir,
						env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
					},
				)
				const output = `${stdout}\n${stderr}`
				assert.match(
					output,
					/No migrations to apply/i,
					`Wrangler did not see applied migrations for ${binding} (Miniflare D1 SQLite layout may have changed):\n${output}`,
				)
			}
		} finally {
			await runtime?.close()
			rmSync(stateDir, { recursive: true, force: true })
		}
	},
)
