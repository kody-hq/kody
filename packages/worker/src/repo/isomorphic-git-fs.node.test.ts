import { InMemoryFs } from '@cloudflare/shell'
import rawGit from 'isomorphic-git'
import { expect, test } from 'vitest'
import {
	createDeferredWriteGitFs,
	createIsomorphicGitFs,
	DeferredWriteConflictError,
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

test('deferred-write adapter refuses to overwrite a file that changed after it was first read', async () => {
	const path = '/session/.git/index'
	const held = new TextEncoder().encode('held')

	// Changed after the first read.
	const changed = new InMemoryFs()
	await changed.mkdir('/session/.git', { recursive: true })
	await changed.writeFile(path, 'stored')
	const overChanged = createDeferredWriteGitFs(changed, path)
	await overChanged.fs.promises.readFile(path)
	await overChanged.fs.promises.writeFile(path, held)
	await changed.writeFile(path, 'written by someone else')
	await expect(overChanged.flush()).rejects.toBeInstanceOf(
		DeferredWriteConflictError,
	)
	expect(await changed.readFile(path)).toBe('written by someone else')

	// Created by someone else when it was missing at first.
	const created = new InMemoryFs()
	await created.mkdir('/session/.git', { recursive: true })
	const overCreated = createDeferredWriteGitFs(created, path)
	await overCreated.fs.promises.writeFile(path, held)
	await created.writeFile(path, 'created by someone else')
	await expect(overCreated.flush()).rejects.toBeInstanceOf(
		DeferredWriteConflictError,
	)
	expect(await created.readFile(path)).toBe('created by someone else')

	// Missing and still missing: the write goes through, inside the read the
	// callback makes when one is given.
	const missing = new InMemoryFs()
	await missing.mkdir('/session/.git', { recursive: true })
	const overMissing = createDeferredWriteGitFs(missing, path)
	await overMissing.fs.promises.writeFile(path, held)
	let storedDuringRead: string | null = null
	await overMissing.flush(async () => {
		await overMissing.fs.promises.readFile(path)
		storedDuringRead = await missing.readFile(path)
	})
	expect(storedDuringRead).toBe('held')
})
