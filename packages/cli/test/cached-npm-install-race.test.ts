import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const helperModule = fileURLToPath(
	new URL('../src/cached-npm-install.ts', import.meta.url),
)

function runInstaller(input: { root: string; log: string; delayMs: number }) {
	const script = `
import { existsSync } from 'node:fs'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { installCacheDirOnce } from ${JSON.stringify(helperModule)}
const root = ${JSON.stringify(input.root)}
const marker = (dir) => join(dir, 'node_modules', 'runtime', 'migrations', '0001.sql')
await installCacheDirOnce({
	root,
	installed: (dir) => existsSync(marker(dir)),
	missing: 'the runtime migrations',
	install: async (staging) => {
		await appendFile(${JSON.stringify(input.log)}, process.pid + '\\n')
		await new Promise((resolve) => setTimeout(resolve, ${input.delayMs}))
		await mkdir(join(staging, 'node_modules', 'runtime', 'migrations'), { recursive: true })
		await writeFile(marker(staging), 'CREATE TABLE t (id INTEGER);')
	},
})
// Read the migrations the way a starting kody dev does.
await readFile(marker(root), 'utf8')
`
	return new Promise<{ code: number | null; stderr: string }>((resolve) => {
		const child = spawn(
			process.execPath,
			['--import', 'tsx', '--input-type=module', '-e', script],
			{ stdio: ['ignore', 'ignore', 'pipe'] },
		)
		let stderr = ''
		child.stderr.on('data', (chunk) => (stderr += String(chunk)))
		child.on('close', (code) => resolve({ code, stderr }))
	})
}

test('concurrent first-run installs into the shared cache install once and all succeed', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'kody-cache-race-'))
	try {
		const root = join(dir, 'deps', 'dev-runtime', '1.0.0')
		const log = join(dir, 'installs.log')
		await writeFile(log, '')
		const results = await Promise.all(
			Array.from({ length: 6 }, () =>
				runInstaller({ root, log, delayMs: 300 }),
			),
		)
		for (const result of results) assert.equal(result.code, 0, result.stderr)
		const installs = (await readFile(log, 'utf8')).trim().split('\n')
		assert.equal(installs.length, 1, 'exactly one process installs')
		const leftovers = (await readdir(join(dir, 'deps', 'dev-runtime'))).sort()
		assert.deepEqual(
			leftovers,
			['1.0.0'],
			'no staging dir or lock is left behind',
		)
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
})

test('an install lock left by a dead process is taken over by one waiter', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'kody-cache-stale-'))
	try {
		const root = join(dir, 'deps', 'dev-runtime', '1.0.0')
		const log = join(dir, 'installs.log')
		await writeFile(log, '')
		const exited = spawn(process.execPath, ['-e', '0'])
		const deadPid = exited.pid
		await new Promise((resolve) => exited.on('close', resolve))
		await mkdir(`${root}.lock`, { recursive: true })
		await writeFile(join(`${root}.lock`, 'pid'), String(deadPid))
		const results = await Promise.all(
			Array.from({ length: 4 }, () =>
				runInstaller({ root, log, delayMs: 300 }),
			),
		)
		for (const result of results) assert.equal(result.code, 0, result.stderr)
		assert.equal(
			(await readFile(log, 'utf8')).trim().split('\n').length,
			1,
			'waiters that all saw the dead lock still install once',
		)
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
})

test('an installer whose lock a peer evicted leaves the cache to that peer', async () => {
	const { installCacheDirOnce } = await import(helperModule)
	const dir = await mkdtemp(join(tmpdir(), 'kody-cache-evicted-'))
	try {
		const root = join(dir, 'deps', 'dev-runtime', '1.0.0')
		const lockDir = `${root}.lock`
		const marker = (base: string) => join(base, 'ready.txt')
		await installCacheDirOnce({
			root,
			installed: (base: string) => existsSync(marker(base)),
			missing: 'ready.txt',
			install: async (staging: string) => {
				// A peer judges this lock abandoned, takes it, and installs.
				await rm(lockDir, { recursive: true, force: true })
				await mkdir(lockDir)
				await writeFile(join(lockDir, 'pid'), `${process.pid} peer`)
				setTimeout(() => {
					void mkdir(root, { recursive: true })
						.then(() => writeFile(marker(root), 'peer'))
						.then(() => rm(lockDir, { recursive: true, force: true }))
				}, 300)
				await writeFile(marker(staging), 'evicted')
			},
		})
		assert.equal(await readFile(marker(root), 'utf8'), 'peer')
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
})
