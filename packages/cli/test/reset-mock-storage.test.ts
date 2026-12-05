import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runCli } from '../src/cli.js'
import { resolveDevAuth } from '../src/dev-command.js'
import { localKodyStateDir } from '../src/dev/local-kody.js'
import { resetMockStorage } from '../src/mock/reset-mock-storage.js'

async function seedPackage() {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'kody-reset-pkg-')))
	const cache = await mkdtemp(join(tmpdir(), 'kody-reset-cache-'))
	const env: NodeJS.ProcessEnv = { ...process.env, KODY_CACHE_DIR: cache }
	delete env.KODY_DEV_STATE_DIR
	await writeFile(
		join(root, 'package.json'),
		JSON.stringify({ name: '@seed/reset', exports: { '.': './index.ts' } }),
	)
	const sessionRoot = join(cache, 'mock-sessions', 'default')
	await mkdir(sessionRoot, { recursive: true })
	await writeFile(join(sessionRoot, 'state.json'), '{}')
	const stateDir = localKodyStateDir(root, env)
	const packageStore = join(stateDir, 'wrangler', 'v3', 'd1', 'store.sqlite')
	await mkdir(join(packageStore, '..'), { recursive: true })
	await writeFile(packageStore, 'package storage')
	return {
		root,
		cache,
		env,
		sessionRoot,
		stateDir,
		packageStore,
		cleanup: async () => {
			await rm(root, { recursive: true, force: true, maxRetries: 10 })
			await rm(cache, { recursive: true, force: true, maxRetries: 10 })
		},
	}
}

test('kody dev --reset-storage wipes the mock session and the local package store', async () => {
	const seeded = await seedPackage()
	const previous = {
		cwd: process.cwd(),
		cache: process.env.KODY_CACHE_DIR,
	}
	try {
		process.env.KODY_CACHE_DIR = seeded.cache
		process.chdir(seeded.root)
		const notices: Array<string> = []
		const auth = await resolveDevAuth({
			target: 'mock',
			token: 'mock',
			apiUrl: 'https://api.kody.codes',
			resetStorage: true,
			onStatus: (message) => notices.push(message),
		})
		await auth.closeMock?.()
		assert.equal(existsSync(seeded.packageStore), false)
		assert.equal(existsSync(seeded.stateDir), false)
		assert.equal(existsSync(join(seeded.sessionRoot, 'state.json')), true)
		assert.deepEqual(notices, [
			`Reset mock storage: deleted the mock session store (${seeded.sessionRoot}) and this package's local Kody state (${seeded.stateDir}), including package storage.`,
		])
	} finally {
		process.chdir(previous.cwd)
		if (previous.cache === undefined) delete process.env.KODY_CACHE_DIR
		else process.env.KODY_CACHE_DIR = previous.cache
		await seeded.cleanup()
	}
})

test('--reset-storage outside a package wipes only the mock session store', async () => {
	const seeded = await seedPackage()
	try {
		const notices: Array<string> = []
		await resetMockStorage({
			sessionId: 'default',
			env: seeded.env,
			cwd: seeded.cache,
			onStatus: (message) => notices.push(message),
		})
		assert.equal(existsSync(seeded.sessionRoot), false)
		assert.equal(existsSync(seeded.packageStore), true)
		assert.deepEqual(notices, [
			`Reset mock storage: deleted the mock session store (${seeded.sessionRoot}).`,
		])
	} finally {
		await seeded.cleanup()
	}
})

test('--reset-storage refuses while a live process owns the local package store', async () => {
	const seeded = await seedPackage()
	try {
		await writeFile(join(seeded.stateDir, 'runtime.pid'), String(process.pid))
		await assert.rejects(
			resetMockStorage({
				sessionId: 'default',
				env: seeded.env,
				cwd: seeded.root,
			}),
			(error: Error) => {
				assert.ok(
					error.message.includes(
						`--reset-storage cannot delete this package's local Kody state while process ${process.pid} is using it: ${seeded.stateDir}`,
					),
				)
				return true
			},
		)
		assert.equal(existsSync(seeded.packageStore), true)
		assert.equal(existsSync(join(seeded.sessionRoot, 'state.json')), true)
	} finally {
		await seeded.cleanup()
	}
})

test('kody dev --reset-storage with an invalid --port deletes nothing', async () => {
	const seeded = await seedPackage()
	const previous = { cwd: process.cwd(), cache: process.env.KODY_CACHE_DIR }
	try {
		process.env.KODY_CACHE_DIR = seeded.cache
		process.chdir(seeded.root)
		let output = ''
		const code = await runCli(
			['dev', '--target', 'mock', '--reset-storage', '--port', 'nope'],
			{
				stdout: (text) => {
					output += text
				},
				stderr: (text) => {
					output += text
				},
			},
		)
		assert.equal(code, 1)
		assert.match(output, /invalid_port/)
		assert.equal(existsSync(seeded.packageStore), true)
		assert.equal(existsSync(join(seeded.sessionRoot, 'state.json')), true)
	} finally {
		process.chdir(previous.cwd)
		if (previous.cache === undefined) delete process.env.KODY_CACHE_DIR
		else process.env.KODY_CACHE_DIR = previous.cache
		await seeded.cleanup()
	}
})
