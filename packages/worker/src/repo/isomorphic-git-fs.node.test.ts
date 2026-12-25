import { InMemoryFs } from '@cloudflare/shell'
import rawGit from 'isomorphic-git'
import { expect, test } from 'vitest'
import {
	createDeferredWriteGitFs,
	createIsomorphicGitFs,
} from './isomorphic-git-fs.ts'

type RawGitInitFs = Parameters<typeof rawGit.init>[0]['fs']
type RawGitPushHttp = Parameters<typeof rawGit.push>[0]['http']

test('workspace filesystem adapter supports raw isomorphic-git operations', async () => {
	const workspaceFileSystem = new InMemoryFs()
	await workspaceFileSystem.mkdir('/session', { recursive: true })
	const gitFs = createIsomorphicGitFs(workspaceFileSystem)
	const fs = gitFs as RawGitInitFs

	await rawGit.init({ fs, dir: '/session', defaultBranch: 'main' })
	await workspaceFileSystem.writeFile('/session/README.md', 'hello\n')
	await rawGit.add({ fs, dir: '/session', filepath: 'README.md' })
	const commit = await rawGit.commit({
		fs,
		dir: '/session',
		message: 'Initial commit',
		author: {
			name: 'Kody Test',
			email: 'test@local.invalid',
		},
	})

	expect(await rawGit.resolveRef({ fs, dir: '/session', ref: 'HEAD' })).toBe(
		commit,
	)

	await rawGit.addRemote({
		fs,
		dir: '/session',
		remote: 'origin',
		url: 'https://artifacts.invalid/repo.git',
	})
	const transportReached = new Error('raw Git push reached HTTP transport')
	const http = {
		request: async () => {
			throw transportReached
		},
	} as RawGitPushHttp

	await expect(
		rawGit.push({
			fs,
			http,
			dir: '/session',
			remote: 'origin',
			ref: 'main',
		}),
	).rejects.toBe(transportReached)

	await workspaceFileSystem.writeFile('/remove-me.txt', 'temporary')
	await workspaceFileSystem.mkdir('/remove-me')
	await gitFs.promises.unlink('/remove-me.txt')
	await gitFs.promises.rmdir('/remove-me')
	await expect(workspaceFileSystem.stat('/remove-me.txt')).rejects.toThrow(
		Error,
	)
	await expect(workspaceFileSystem.stat('/remove-me')).rejects.toThrow(Error)
})

test('workspace filesystem adapter only normalizes actual missing paths', async () => {
	const workspaceFileSystem = new InMemoryFs()
	const storageError = new Error('Workspace storage unavailable')
	workspaceFileSystem.readFileBytes = async () => {
		throw storageError
	}
	const { promises } = createIsomorphicGitFs(workspaceFileSystem)

	await expect(promises.readFile('/AGENTS.md')).rejects.toBe(storageError)
	await expect(promises.lstat('/missing.md')).rejects.toMatchObject({
		code: 'ENOENT',
	})
})

test('deferred-write adapter holds one file in memory until flush and shares the lock scope', async () => {
	const workspaceFileSystem = new InMemoryFs()
	await workspaceFileSystem.mkdir('/session/.git', { recursive: true })
	await workspaceFileSystem.writeFile('/session/.git/index', 'stored')
	const deferred = createDeferredWriteGitFs(
		workspaceFileSystem,
		'/session/.git/index',
	)
	const lockScope = Symbol.for('kody.isomorphic-git.lock-scope')
	expect((deferred.fs as Record<symbol, unknown>)[lockScope]).toBe(
		workspaceFileSystem,
	)
	const { promises } = deferred.fs

	// Nothing held yet: reads and a flush pass straight through.
	expect(await promises.readFile('/session/.git/index', 'utf8')).toBe('stored')
	await deferred.flush()

	const first = new TextEncoder().encode('first held write')
	const second = new TextEncoder().encode('second')
	await promises.writeFile('/session/.git/index', first)
	await promises.writeFile('/session/.git/index', second)
	await promises.writeFile('/session/.git/other', second)

	expect(await promises.readFile('/session/.git/index')).toBe(second)
	expect((await promises.lstat('/session/.git/index')).size).toBe(6)
	expect((await promises.stat('/session/.git/index')).isFile()).toBe(true)
	expect(await workspaceFileSystem.readFile('/session/.git/index')).toBe(
		'stored',
	)
	expect(await workspaceFileSystem.readFile('/session/.git/other')).toBe(
		'second',
	)

	await deferred.flush()
	expect(await workspaceFileSystem.readFile('/session/.git/index')).toBe(
		'second',
	)
	expect(await promises.readFile('/session/.git/index', 'utf8')).toBe('second')
})
