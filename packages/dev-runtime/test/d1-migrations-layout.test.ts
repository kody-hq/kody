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

/**
 * `startDevRuntime` starts again on new ports when another process takes a
 * fresh port between picking it and Wrangler binding it. Each restart reports
 * the collision, then the migration and worker lines again.
 */
function withoutPortRetries(statuses: ReadonlyArray<string>) {
	const kept: Array<string> = []
	for (let index = 0; index < statuses.length; index++) {
		const restarted =
			/^A local Kody port was taken while starting/.test(statuses[index]!) &&
			statuses[index + 1] === 'Applying local D1 migrations...' &&
			statuses[index + 2] === 'Starting local Kody workers...'
		if (restarted) index += 2
		else kept.push(statuses[index]!)
	}
	return kept
}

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
			assert.deepEqual(withoutPortRetries(statuses), [
				'Applying local D1 migrations (first run)...',
				'Starting local Kody workers...',
				`Local Kody serving at ${runtime.origin}.`,
			])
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
