/**
 * Wrangler dies with "Address already in use" when a port is taken before it
 * binds. A saved port held by another process must be named with the fix, not
 * surface as a bare "Local Kody stopped before /health was ready".
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const distDir = fileURLToPath(new URL('../dist', import.meta.url))
const entry = join(distDir, 'index.js')
const skip = existsSync(entry)
	? false
	: 'run `pnpm --filter @kodycodes/dev-runtime run build` first'

type Runtime = {
	startDevRuntime: (input: {
		stateDir: string
		username: string
		port?: number
	}) => Promise<{ origin: string; close: () => Promise<void> }>
}

test(
	'a saved origin port held by another process is named with the fix',
	{ skip, timeout: 240_000 },
	async () => {
		const { startDevRuntime } = (await import(entry)) as Runtime
		const stateDir = await mkdtemp(join(tmpdir(), 'kody-dev-port-in-use-'))
		const first = await startDevRuntime({ stateDir, username: 'ports' })
		await first.close()
		const saved = JSON.parse(
			readFileSync(join(stateDir, 'local-state.json'), 'utf8'),
		) as { ports: { origin: number } }
		const squatter = createServer((socket) => socket.destroy())
		await new Promise<void>((done) =>
			squatter.listen(saved.ports.origin, '127.0.0.1', done),
		)
		try {
			await assert.rejects(
				startDevRuntime({ stateDir, username: 'ports' }),
				(error: { code?: string; port?: number; message: string }) => {
					assert.equal(error.code, 'dev_port_in_use')
					assert.equal(error.port, saved.ports.origin)
					assert.match(
						error.message,
						new RegExp(
							`^Port ${saved.ports.origin}, saved for local Kody state at .*, is in use by another process\\.`,
						),
					)
					return true
				},
			)
		} finally {
			await new Promise((done) => squatter.close(done))
			await rm(stateDir, { recursive: true, force: true })
		}
	},
)

test(
	'a requested origin port held by another process fails without retrying',
	{ skip, timeout: 240_000 },
	async () => {
		const { startDevRuntime } = (await import(entry)) as Runtime
		const stateDir = await mkdtemp(join(tmpdir(), 'kody-dev-port-in-use-'))
		const squatter = createServer((socket) => socket.destroy())
		await new Promise<void>((done) => squatter.listen(0, '127.0.0.1', done))
		const port = (squatter.address() as { port: number }).port
		try {
			await assert.rejects(
				startDevRuntime({ stateDir, username: 'ports', port }),
				(error: { code?: string; port?: number; message: string }) => {
					assert.equal(error.code, 'dev_port_in_use')
					assert.equal(error.port, port)
					assert.match(
						error.message,
						new RegExp(
							`^Port ${port}, requested for local Kody, is in use by another process\\.`,
						),
					)
					return true
				},
			)
		} finally {
			await new Promise((done) => squatter.close(done))
			await rm(stateDir, { recursive: true, force: true })
		}
	},
)
