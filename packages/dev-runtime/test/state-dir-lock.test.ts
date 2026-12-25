/**
 * A package's local state (D1, Durable Objects, saved ports) belongs to one
 * runtime at a time: a second start on it must name the owner instead of
 * dying with EADDRINUSE on the ports the first one holds.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const distDir = fileURLToPath(new URL('../dist', import.meta.url))
const entry = join(distDir, 'index.js')
const skip = existsSync(entry)
	? false
	: 'run `pnpm --filter @kodycodes/dev-runtime run build` first'

const host = `
import { startDevRuntime } from ${JSON.stringify(entry)}
const kody = await startDevRuntime({ stateDir: process.argv[1], username: 'lock' })
process.stdout.write(JSON.stringify({ origin: kody.origin }) + '\\n')
process.stdin.resume()
process.stdin.on('end', async () => {
	await kody.close()
	process.exit(0)
})
`

test(
	'a second runtime on an open state dir fails with dev_state_in_use',
	{ skip, timeout: 240_000 },
	async () => {
		const stateDir = await mkdtemp(join(tmpdir(), 'kody-dev-lock-'))
		const child = spawn(
			process.execPath,
			['--input-type=module', '-e', host, stateDir],
			{ stdio: ['pipe', 'pipe', 'inherit'] },
		)
		try {
			await new Promise<void>((done, fail) => {
				let out = ''
				child.stdout.on('data', (chunk: Buffer) => {
					out += chunk.toString('utf8')
					if (out.includes('\n')) done()
				})
				child.once('exit', (code) =>
					fail(new Error(`runtime host exited early (${code})`)),
				)
			})
			const { startDevRuntime } = (await import(entry)) as {
				startDevRuntime: (input: {
					stateDir: string
					username: string
				}) => Promise<{ close: () => Promise<void> }>
			}
			await assert.rejects(
				startDevRuntime({ stateDir, username: 'lock' }),
				(error: { code?: string; ownerPid?: number; message: string }) => {
					assert.equal(error.code, 'dev_state_in_use')
					assert.equal(error.ownerPid, child.pid)
					assert.match(error.message, new RegExp(`process ${child.pid}`))
					return true
				},
			)
		} finally {
			const exited = new Promise((done) => child.once('exit', done))
			child.stdin.end()
			await exited
			await rm(stateDir, { recursive: true, force: true })
		}
	},
)
