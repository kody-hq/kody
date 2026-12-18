import type git from 'isomorphic-git'
import { Inflate } from 'pako'
import { expect, test, vi } from 'vitest'
import { isWorkspaceSqliteTooBigMessage } from './external-publish-clone.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'

const gitMocks = vi.hoisted(() => ({
	httpRequest: vi.fn(async (..._args: Array<unknown>): Promise<unknown> => {
		throw new Error('unexpected http request')
	}),
	clone: vi.fn(async (..._args: Parameters<typeof git.clone>) => undefined),
	log: vi.fn(async (..._args: Parameters<typeof git.log>) => [
		{ oid: 'commit-head' },
	]),
	isDescendent: vi.fn(
		async (..._args: Parameters<typeof git.isDescendent>) => true,
	),
	checkout: vi.fn(
		async (..._args: Parameters<typeof git.checkout>) => undefined,
	),
	listFiles: vi.fn(async (..._args: Parameters<typeof git.listFiles>) => [
		'package.json',
		'src/index.ts',
	]),
	fetch: vi.fn(async (..._args: Parameters<typeof git.fetch>) => undefined),
	// Default remote cannot serve a pinned shallow fetch, so existing tests
	// exercise the branch clone fallback.
	getRemoteInfo2: vi.fn(
		async (
			..._args: Parameters<typeof git.getRemoteInfo2>
		): Promise<Awaited<ReturnType<typeof git.getRemoteInfo2>>> => ({
			protocolVersion: 1,
			capabilities: {},
			refs: [{ ref: 'refs/heads/main', oid: 'commit-head' }],
		}),
	),
	readCommit: vi.fn(
		async (
			..._args: Parameters<typeof git.readCommit>
		): Promise<Awaited<ReturnType<typeof git.readCommit>>> => {
			throw new Error('not found')
		},
	),
}))

vi.mock('./isomorphic-git-lazy.ts', () => ({
	loadIsomorphicGit: async () => ({
		git: {
			clone: (...args: Parameters<typeof git.clone>) => gitMocks.clone(...args),
			log: (...args: Parameters<typeof git.log>) => gitMocks.log(...args),
			isDescendent: (...args: Parameters<typeof git.isDescendent>) =>
				gitMocks.isDescendent(...args),
			checkout: (...args: Parameters<typeof git.checkout>) =>
				gitMocks.checkout(...args),
			listFiles: (...args: Parameters<typeof git.listFiles>) =>
				gitMocks.listFiles(...args),
			fetch: (...args: Parameters<typeof git.fetch>) => gitMocks.fetch(...args),
			readCommit: (...args: Parameters<typeof git.readCommit>) =>
				gitMocks.readCommit(...args),
			getRemoteInfo2: (...args: Parameters<typeof git.getRemoteInfo2>) =>
				gitMocks.getRemoteInfo2(...args),
			version: () => 'test',
		},
		http: {
			request: (...args: Array<unknown>) => gitMocks.httpRequest(...args),
		},
		Inflate,
	}),
}))

vi.mock('./artifacts-git-retry.ts', () => ({
	runArtifactsGitWithRetry: async <T>(operation: () => Promise<T>) =>
		await operation(),
	wrapArtifactsGitHttpError: (input: {
		operation: string
		remote: string
		error: unknown
	}) =>
		new Error(
			`Artifacts ${input.operation} failed for ${input.remote}: ${String(input.error)}`,
		),
	isTransientArtifactsGitError: () => false,
}))

const { cloneExternalPublishWorkspace } =
	await import('./external-publish-clone.ts')

test('cloneExternalPublishWorkspace clones into ephemeral FS and exposes publish helpers', async () => {
	expect(
		isWorkspaceSqliteTooBigMessage('string or blob too big: SQLITE_TOOBIG'),
	).toBe(true)
	expect(
		isWorkspaceSqliteTooBigMessage(
			'source clone or commit checkout failed: string or blob too big: SQLITE_TOOBIG',
		),
	).toBe(true)
	expect(isWorkspaceSqliteTooBigMessage('D1 DB is overloaded')).toBe(false)

	gitMocks.clone.mockClear()
	gitMocks.log.mockClear()
	gitMocks.isDescendent.mockClear()
	gitMocks.checkout.mockClear()
	gitMocks.listFiles.mockClear()
	gitMocks.log.mockResolvedValueOnce([{ oid: 'commit-head' }])
	gitMocks.isDescendent.mockResolvedValueOnce(true)

	const cloned = await cloneExternalPublishWorkspace({
		remote: 'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
		token: 'art_token',
		branch: 'main',
		checkoutCommit: 'commit-new',
	})

	expect(gitMocks.clone).toHaveBeenCalledWith(
		expect.objectContaining({
			dir: '/repo',
			ref: 'main',
			singleBranch: true,
			depth: 1,
		}),
	)
	expect(gitMocks.checkout).toHaveBeenCalledWith(
		expect.objectContaining({
			dir: '/repo',
			ref: 'commit-new',
			force: true,
		}),
	)
	expect(cloned.headCommit).toBe('commit-head')
	expect(cloned.dir).toBe('/repo')
	await expect(
		cloned.isAncestorCommit({
			ancestor: 'commit-old',
			descendant: 'commit-new',
		}),
	).resolves.toBe(true)
	expect(gitMocks.isDescendent).toHaveBeenCalledWith(
		expect.objectContaining({
			dir: '/repo',
			oid: 'commit-new',
			ancestor: 'commit-old',
		}),
	)

	await cloned.filesystem.writeFile('/repo/package.json', '{"name":"@kody/x"}')
	await cloned.filesystem.writeFile(
		'/repo/src/index.ts',
		'export const ok = true\n',
	)
	await cloned.filesystem.writeFile('/repo/.git/objects/pack/pack.pack', 'pack')
	await expect(cloned.workspace.readFile('/repo/package.json')).resolves.toBe(
		'{"name":"@kody/x"}',
	)
	await expect(cloned.collectFiles()).resolves.toEqual({
		files: {
			'package.json': '{"name":"@kody/x"}',
			'src/index.ts': 'export const ok = true\n',
		},
		ignoredPaths: [],
	})
	expect(gitMocks.listFiles).toHaveBeenCalledTimes(1)
	await cloned.releaseGitObjects()
	// After `.git` is gone, glob/collectFiles must use the cached path list —
	// a live `git.listFiles` would fail without an index (Bugbot on #4374).
	gitMocks.listFiles.mockImplementation(async () => {
		throw new Error('git.listFiles must not run after releaseGitObjects')
	})
	await expect(
		cloned.filesystem.readFile('/repo/.git/objects/pack/pack.pack'),
	).rejects.toMatchObject({ code: 'ENOENT' })
	await expect(cloned.workspace.readFile('/repo/package.json')).resolves.toBe(
		'{"name":"@kody/x"}',
	)
	const globbed = await cloned.workspace.glob('**/*')
	expect(globbed).toEqual([
		{ path: '/repo/package.json', type: 'file' },
		{ path: '/repo/src/index.ts', type: 'file' },
	])
	// runRepoChecks passes normalizeRepoWorkspacePath('/repo') + '/**/*' → 'repo/**/*'
	await expect(cloned.workspace.glob('repo/**/*')).resolves.toEqual([
		{ path: '/repo/package.json', type: 'file' },
		{ path: '/repo/src/index.ts', type: 'file' },
	])
	await expect(cloned.workspace.glob('repo/src/**/*')).resolves.toEqual([
		{ path: '/repo/src/index.ts', type: 'file' },
	])
	await expect(cloned.collectFiles()).resolves.toEqual({
		files: {
			'package.json': '{"name":"@kody/x"}',
			'src/index.ts': 'export const ok = true\n',
		},
		ignoredPaths: [],
	})
})

test('releaseGitObjects warms the path cache before dropping .git', async () => {
	gitMocks.listFiles.mockClear()
	gitMocks.listFiles.mockResolvedValueOnce(['only.ts'])
	const cloned = await cloneExternalPublishWorkspace({
		remote: 'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
		token: 'art_token',
		branch: 'main',
		checkoutCommit: 'commit-head',
	})
	await cloned.filesystem.writeFile('/repo/only.ts', 'export {}\n')
	expect(gitMocks.listFiles).not.toHaveBeenCalled()
	await cloned.releaseGitObjects()
	expect(gitMocks.listFiles).toHaveBeenCalledTimes(1)
	gitMocks.listFiles.mockImplementation(async () => {
		throw new Error('git.listFiles must not run after releaseGitObjects')
	})
	await expect(cloned.workspace.glob('**/*')).resolves.toEqual([
		{ path: '/repo/only.ts', type: 'file' },
	])
})

test('a stalled Git-only clone fails at the Git deadline', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
	try {
		gitMocks.clone.mockImplementationOnce(() => new Promise(() => {}))
		const result = cloneExternalPublishWorkspace({
			remote:
				'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
			token: 'art_token',
			branch: 'main',
			checkoutCommit: 'commit-head',
		}).catch((error: unknown) => error)
		await vi.advanceTimersByTimeAsync(outboundTimeoutMs.git)
		expect(await result).toMatchObject({
			name: 'DeadlineExceededError',
			label: 'git.clone',
		})
	} finally {
		vi.useRealTimers()
	}
})

test('collectFiles refuses trees over the publish snapshot ceiling', async () => {
	const { externalPublishSnapshotMaxTotalBytes } =
		await import('./external-publish-clone.ts')
	gitMocks.listFiles.mockResolvedValueOnce(['big.bin'])
	const cloned = await cloneExternalPublishWorkspace({
		remote: 'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
		token: 'art_token',
		branch: 'main',
		checkoutCommit: 'commit-head',
	})
	await cloned.filesystem.writeFileBytes(
		'/repo/big.bin',
		new Uint8Array(externalPublishSnapshotMaxTotalBytes + 1),
	)
	const failure = await cloned.collectFiles().catch((error: unknown) => error)
	expect(failure).toBeInstanceOf(McpCallerError)
	expect(getErrorMessage(failure)).toMatch(
		/^packagePublishExternalPush refused to materialize this package tip: .* over the 32 MiB publish snapshot limit\. .* then push and publish again\./,
	)
	expect(getErrorMessage(failure)).toContain(
		`${externalPublishSnapshotMaxTotalBytes + 1} bytes`,
	)
	expect(getErrorMessage(failure)).toContain('.kodyignore')
	expect(getErrorMessage(failure)).toContain('--build local')
	expect(getErrorMessage(failure)).toContain('execution context')
	expect(getErrorMessage(failure)).toContain(
		'https://kody.codes/docs/publish-large-packages',
	)
})

test('collectFiles skips .kodyignore matches before reading or counting them', async () => {
	const { externalPublishSnapshotMaxTotalBytes } =
		await import('./external-publish-clone.ts')
	gitMocks.listFiles.mockResolvedValueOnce([
		'package.json',
		'.kodyignore',
		'__proto__',
		'fixtures/big.bin',
		'src/index.ts',
	])
	const cloned = await cloneExternalPublishWorkspace({
		remote: 'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
		token: 'art_token',
		branch: 'main',
		checkoutCommit: 'commit-head',
	})
	await cloned.filesystem.writeFile('/repo/package.json', '{"name":"@kody/x"}')
	await cloned.filesystem.writeFile('/repo/.kodyignore', 'fixtures/\n')
	await cloned.filesystem.writeFile('/repo/__proto__', 'tracked file')
	await cloned.filesystem.writeFile('/repo/src/index.ts', 'export {}\n')
	await cloned.filesystem.writeFileBytes(
		'/repo/fixtures/big.bin',
		new Uint8Array(externalPublishSnapshotMaxTotalBytes + 1),
	)
	await expect(cloned.collectFiles({ sourceRoot: '/' })).resolves.toEqual({
		files: {
			'package.json': '{"name":"@kody/x"}',
			'.kodyignore': 'fixtures/\n',
			['__proto__']: 'tracked file',
			'src/index.ts': 'export {}\n',
		},
		ignoredPaths: ['fixtures/big.bin'],
	})
})

test('collectFiles keeps PNG magic byte-identical (no UTF-8 replacement)', async () => {
	const { snapshotStringToBytes } =
		await import('#universal/package-file-media.ts')
	const pngMagic = Uint8Array.from([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
	])

	gitMocks.listFiles.mockResolvedValueOnce(['package.json', 'public/mark.png'])

	const cloned = await cloneExternalPublishWorkspace({
		remote: 'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
		token: 'art_token',
		branch: 'main',
		checkoutCommit: 'commit-head',
	})

	await cloned.filesystem.writeFile('/repo/package.json', '{"name":"@kody/x"}')
	await cloned.filesystem.writeFileBytes('/repo/public/mark.png', pngMagic)

	// Ephemeral `readFile` UTF-8-decodes and would corrupt 0x89 → U+FFFD.
	const utf8Decoded = await cloned.filesystem.readFile('/repo/public/mark.png')
	expect(utf8Decoded.charCodeAt(0)).toBe(0xfffd)

	const { files: collected } = await cloned.collectFiles()
	expect([
		...snapshotStringToBytes(collected['public/mark.png']!, 'public/mark.png'),
	]).toEqual([...pngMagic])
})

test('publish workspace lists binary-only asset files and sizes them by their real bytes', async () => {
	const png = Uint8Array.from([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x80, 0x00,
	])
	gitMocks.listFiles.mockResolvedValueOnce(['package.json', 'icons/mark.png'])
	const cloned = await cloneExternalPublishWorkspace({
		remote: 'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
		token: 'art_token',
		branch: 'main',
		checkoutCommit: 'commit-head',
	})
	await cloned.filesystem.writeFileBytes('/repo/icons/mark.png', png)
	gitMocks.listFiles.mockResolvedValueOnce(['package.json', 'icons/mark.png'])
	const listed = await cloned.workspace.glob('repo/**/*')
	expect(listed.map((file) => file.path)).toContain('/repo/icons/mark.png')
	// The lossy UTF-8 read is 3 bytes per replaced byte; stat is the truth.
	await expect(
		cloned.workspace.stat?.('/repo/icons/mark.png'),
	).resolves.toEqual({ size: png.byteLength })
	await expect(cloned.workspace.stat?.('/repo/missing.png')).resolves.toBeNull()
})

test('checkout of an unknown full SHA is not a clone or backup failure', async () => {
	const commit = 'fedcba9876543210fedcba9876543210fedcba98'
	gitMocks.checkout.mockRejectedValueOnce(
		Object.assign(
			new Error(
				`Failed to checkout "${commit}" because commit ${commit} is not available locally. Do a git fetch to make the branch available locally.`,
			),
			{ name: 'CommitNotFetchedError', code: 'CommitNotFetchedError' },
		),
	)
	const error = await cloneExternalPublishWorkspace({
		remote: 'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
		token: 'art_token',
		branch: 'main',
		checkoutCommit: commit,
	}).catch((caught: unknown) => caught)
	expect(error).toBeInstanceOf(Error)
	expect((error as Error).message).toContain(
		'was not found in the package source',
	)
	expect((error as Error).message).toContain(commit)
	expect((error as Error).message).not.toContain('restorable backup')
	expect((error as Error).message).not.toContain('source clone failed')
})

test('checkout keeps a storage failure distinct from a clone failure', async () => {
	gitMocks.checkout.mockRejectedValueOnce(
		new Error('string or blob too big: SQLITE_TOOBIG'),
	)
	await expect(
		cloneExternalPublishWorkspace({
			remote:
				'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
			token: 'art_token',
			branch: 'main',
			checkoutCommit: '0123456789abcdef0123456789abcdef01234567',
		}),
	).rejects.toThrow('string or blob too big: SQLITE_TOOBIG')

	gitMocks.clone.mockRejectedValueOnce(new Error('HTTP Error: 500'))
	await expect(
		cloneExternalPublishWorkspace({
			remote:
				'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
			token: 'art_token',
			branch: 'main',
			checkoutCommit: '0123456789abcdef0123456789abcdef01234567',
		}),
	).rejects.toThrow(/Artifacts git clone failed/)
})

test('a shallow clone deepens until it reaches the requested commit and the ancestor', async () => {
	gitMocks.fetch.mockClear()
	gitMocks.isDescendent.mockClear()
	type PromiseFs = {
		promises: {
			mkdir(path: string, options?: { recursive?: boolean }): Promise<unknown>
			writeFile(path: string, data: string): Promise<unknown>
			unlink(path: string): Promise<unknown>
		}
	}
	const promiseFs = (fs: unknown) => (fs as PromiseFs).promises
	gitMocks.clone.mockImplementationOnce(async (args) => {
		await promiseFs(args.fs).mkdir('/repo/.git', { recursive: true })
		await promiseFs(args.fs).writeFile('/repo/.git/shallow', 'commit-head\n')
	})
	let fetches = 0
	gitMocks.fetch.mockImplementation(async (args) => {
		fetches += 1
		if (fetches < 2)
			await promiseFs(args.fs).writeFile('/repo/.git/shallow', 'boundary\n')
	})
	gitMocks.readCommit.mockImplementation(async () => {
		if (fetches === 0) throw new Error('not found')
		return {} as Awaited<ReturnType<typeof git.readCommit>>
	})
	gitMocks.isDescendent.mockResolvedValueOnce(false).mockResolvedValueOnce(true)

	const cloned = await cloneExternalPublishWorkspace({
		remote: 'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
		token: 'art_token',
		branch: 'main',
		checkoutCommit: 'commit-older',
	})
	expect(gitMocks.fetch).toHaveBeenCalledTimes(1)
	expect(gitMocks.fetch).toHaveBeenLastCalledWith(
		expect.objectContaining({
			ref: 'commit-head',
			singleBranch: true,
			depth: 16,
		}),
	)
	await expect(
		cloned.isAncestorCommit({
			ancestor: 'commit-old',
			descendant: 'commit-older',
		}),
	).resolves.toBe(true)
	expect(gitMocks.fetch).toHaveBeenCalledTimes(2)
	expect(gitMocks.fetch).toHaveBeenLastCalledWith(
		expect.objectContaining({ depth: 32 }),
	)

	// Full history and still no ancestor: not a fast-forward, no more fetches.
	gitMocks.isDescendent.mockResolvedValueOnce(false)
	await expect(
		cloned.isAncestorCommit({
			ancestor: 'commit-other',
			descendant: 'commit-older',
		}),
	).resolves.toBe(false)
	expect(gitMocks.fetch).toHaveBeenCalledTimes(2)
	gitMocks.fetch.mockReset()
	gitMocks.readCommit.mockReset()
	gitMocks.readCommit.mockRejectedValue(new Error('not found'))
})

test('collectFiles names a tracked symlink whose target is not in the commit', async () => {
	gitMocks.listFiles.mockResolvedValueOnce(['video/media', 'video/agents'])
	const cloned = await cloneExternalPublishWorkspace({
		remote: 'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
		token: 'art_token',
		branch: 'main',
		checkoutCommit: 'commit-head',
	})
	await cloned.filesystem.symlink('../media/clips', '/repo/video/media')
	const missing = await cloned.collectFiles().catch((error: unknown) => error)
	expect(missing).toBeInstanceOf(McpCallerError)
	expect(getErrorMessage(missing)).toBe(
		'Tracked symlink `video/media` points to `../media/clips`, which is ' +
			'missing from the commit (publish clones only files git tracks). ' +
			'Commit the files it points to in its place, remove the symlink from ' +
			'git, or list it in `.kodyignore` next to package.json, then push and ' +
			'publish again.',
	)

	gitMocks.listFiles.mockResolvedValueOnce(['video/agents'])
	const outside = await cloneExternalPublishWorkspace({
		remote: 'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
		token: 'art_token',
		branch: 'main',
		checkoutCommit: 'commit-head',
	})
	await outside.filesystem.symlink('/home/me/agents', '/repo/video/agents')
	expect(
		getErrorMessage(await outside.collectFiles().catch((error) => error)),
	).toMatch(
		/^Tracked symlink `video\/agents` points to `\/home\/me\/agents`, which is outside the repo\./,
	)
})

test('clone stops past the clone limit and names the largest tracked files', async () => {
	const { externalPublishCloneMaxResponseBytes } =
		await import('./external-publish-clone.ts')
	// isomorphic-git's web client hands back the fetch ReadableStream itself
	// when it is async iterable, as it is on Workers.
	let sent = 0
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (sent > externalPublishCloneMaxResponseBytes + 4 * 1024 * 1024) {
				controller.close()
				return
			}
			sent += 1024 * 1024
			controller.enqueue(new Uint8Array(1024 * 1024))
		},
	})
	gitMocks.httpRequest.mockImplementationOnce(async () => ({
		statusCode: 200,
		body,
	}))
	gitMocks.clone.mockImplementationOnce(async (options) => {
		const response = await options.http.request({
			url: 'https://acct.artifacts.cloudflare.net/git/default/source-repo.git/git-upload-pack',
			method: 'POST',
		})
		for await (const _chunk of response.body ?? []) {
			// isomorphic-git reads the whole pack before indexing it.
		}
	})
	const failure = await cloneExternalPublishWorkspace({
		remote: 'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
		token: 'art_token',
		branch: 'main',
		checkoutCommit: 'abcdef0123456789',
	}).catch((error: unknown) => error)
	expect(failure).toBeInstanceOf(McpCallerError)
	expect(getErrorMessage(failure)).toMatch(
		/^packagePublishExternalPush stopped cloning main for commit abcdef0: the tracked files at the tip of main download as at least 26214400 bytes, over the publish clone limit of 20\.0 MiB\. .*`\.kodyignore` applies only after the clone.*`git ls-tree -r -l 'main' \| sort -k4 -n \| tail`/,
	)
	expect(getErrorMessage(failure)).toContain('--build local')
})

test('a pinned fetch of the tip past the clone limit is the same caller error as the clone', async () => {
	const { externalPublishCloneMaxResponseBytes } =
		await import('./external-publish-clone.ts')
	gitMocks.clone.mockClear()
	gitMocks.getRemoteInfo2.mockResolvedValueOnce({
		protocolVersion: 1,
		capabilities: { shallow: true, 'side-band-64k': true, 'ofs-delta': true },
		refs: [{ ref: 'refs/heads/main', oid: 'b'.repeat(40) }],
	})
	const packet = new Uint8Array(65520)
	packet.set(new TextEncoder().encode('fff0'), 0)
	packet[4] = 1
	let sent = 0
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new TextEncoder().encode('0008NAK\n'))
		},
		pull(controller) {
			if (sent > externalPublishCloneMaxResponseBytes + 4 * 1024 * 1024) {
				controller.close()
				return
			}
			sent += packet.byteLength
			controller.enqueue(packet)
		},
	})
	gitMocks.httpRequest.mockImplementationOnce(async () => ({
		statusCode: 200,
		body,
	}))
	const failure = await cloneExternalPublishWorkspace({
		remote: 'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
		token: 'art_token',
		branch: 'main',
		checkoutCommit: 'b'.repeat(40),
	}).catch((error: unknown) => error)
	expect(failure).toBeInstanceOf(McpCallerError)
	expect(getErrorMessage(failure)).toMatch(
		/^packagePublishExternalPush stopped cloning main for commit bbbbbbb: .* over the publish clone limit of 20\.0 MiB\./,
	)
	expect(gitMocks.clone).not.toHaveBeenCalled()
	const [request] = gitMocks.httpRequest.mock.lastCall as [
		{ url: string; method: string; headers: Record<string, string> },
	]
	expect(request).toMatchObject({
		url: 'https://acct.artifacts.cloudflare.net/git/default/source-repo.git/git-upload-pack',
		method: 'POST',
	})
	expect(request.headers.authorization).toMatch(/^Basic /)
})

test('a Git-only remote cannot evade the pack limit by deepening from a newer tip', async () => {
	const { externalPublishCloneMaxResponseBytes } =
		await import('./external-publish-clone.ts')
	gitMocks.clone.mockClear()
	gitMocks.getRemoteInfo2.mockResolvedValueOnce({
		protocolVersion: 1,
		capabilities: { shallow: true, 'side-band-64k': true },
		refs: [{ ref: 'refs/heads/main', oid: 'a'.repeat(40) }],
	})
	const packet = new Uint8Array(65520)
	packet.set(new TextEncoder().encode('fff0'), 0)
	packet[4] = 1
	let sent = 0
	gitMocks.httpRequest.mockImplementationOnce(async () => ({
		statusCode: 200,
		body: new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode('0008NAK\n'))
			},
			pull(controller) {
				if (sent > externalPublishCloneMaxResponseBytes) {
					controller.close()
					return
				}
				sent += packet.byteLength
				controller.enqueue(packet)
			},
		}),
	}))
	const failure = await cloneExternalPublishWorkspace({
		remote: 'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
		token: 'art_token',
		branch: 'main',
		checkoutCommit: 'b'.repeat(40),
	}).catch((error: unknown) => error)
	expect(gitMocks.clone).not.toHaveBeenCalled()
	expect(failure).toBeInstanceOf(McpCallerError)
	expect(getErrorMessage(failure)).toContain('over the publish clone limit')
})
