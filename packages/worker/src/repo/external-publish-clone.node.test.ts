import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import type git from 'isomorphic-git'
import { expect, test, vi } from 'vitest'
import { isWorkspaceSqliteTooBigMessage } from './external-publish-clone.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { McpCallerError } from '#mcp/caller-error.ts'

const gitMocks = vi.hoisted(() => ({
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
	listFiles: vi.fn((..._args: Parameters<typeof git.listFiles>) =>
		Effect.succeed(['package.json', 'src/index.ts']),
	),
	fetch: vi.fn(async (..._args: Parameters<typeof git.fetch>) => undefined),
	readCommit: vi.fn(
		async (
			..._args: Parameters<typeof git.readCommit>
		): Promise<Awaited<ReturnType<typeof git.readCommit>>> => {
			throw new Error('not found')
		},
	),
}))

vi.mock('./isomorphic-git-lazy.ts', () => ({
	loadIsomorphicGit: () =>
		Effect.sync(() => ({
			git: {
				clone: (...args: Parameters<typeof git.clone>) =>
					gitMocks.clone(...args),
				log: (...args: Parameters<typeof git.log>) => gitMocks.log(...args),
				isDescendent: (...args: Parameters<typeof git.isDescendent>) =>
					gitMocks.isDescendent(...args),
				checkout: (...args: Parameters<typeof git.checkout>) =>
					gitMocks.checkout(...args),
				listFiles: (...args: Parameters<typeof git.listFiles>) =>
					effectFromMock(gitMocks.listFiles(...args)),
				fetch: (...args: Parameters<typeof git.fetch>) =>
					gitMocks.fetch(...args),
				readCommit: (...args: Parameters<typeof git.readCommit>) =>
					gitMocks.readCommit(...args),
			},
			http: {},
		})),
}))

vi.mock('./artifacts-git-retry.ts', () => ({
	runArtifactsGitWithRetry: <A, E>(operation: () => Effect.Effect<A, E>) =>
		operation(),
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

	const cloned = await runEdge(
		cloneExternalPublishWorkspace({
			remote:
				'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
			token: 'art_token',
			branch: 'main',
			checkoutCommit: 'commit-new',
		}),
	)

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
		runEdge(
			cloned.isAncestorCommit({
				ancestor: 'commit-old',
				descendant: 'commit-new',
			}),
		),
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
	await expect(runEdge(cloned.collectFiles())).resolves.toEqual({
		files: {
			'package.json': '{"name":"@kody/x"}',
			'src/index.ts': 'export const ok = true\n',
		},
		ignoredPaths: [],
	})
	expect(gitMocks.listFiles).toHaveBeenCalledTimes(1)
	await runEdge(cloned.releaseGitObjects())
	// After `.git` is gone, glob/collectFiles must use the cached path list —
	// a live `git.listFiles` would fail without an index (Bugbot on #4374).
	gitMocks.listFiles.mockImplementation(() =>
		Effect.promise(async () => {
			throw new Error('git.listFiles must not run after releaseGitObjects')
		}),
	)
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
	await expect(runEdge(cloned.collectFiles())).resolves.toEqual({
		files: {
			'package.json': '{"name":"@kody/x"}',
			'src/index.ts': 'export const ok = true\n',
		},
		ignoredPaths: [],
	})
})

test('releaseGitObjects warms the path cache before dropping .git', async () => {
	gitMocks.listFiles.mockClear()
	gitMocks.listFiles.mockReturnValueOnce(Effect.succeed(['only.ts']))
	const cloned = await runEdge(
		cloneExternalPublishWorkspace({
			remote:
				'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
			token: 'art_token',
			branch: 'main',
			checkoutCommit: 'commit-head',
		}),
	)
	await cloned.filesystem.writeFile('/repo/only.ts', 'export {}\n')
	expect(gitMocks.listFiles).not.toHaveBeenCalled()
	await runEdge(cloned.releaseGitObjects())
	expect(gitMocks.listFiles).toHaveBeenCalledTimes(1)
	gitMocks.listFiles.mockImplementation(() =>
		Effect.promise(async () => {
			throw new Error('git.listFiles must not run after releaseGitObjects')
		}),
	)
	await expect(cloned.workspace.glob('**/*')).resolves.toEqual([
		{ path: '/repo/only.ts', type: 'file' },
	])
})

test('collectFiles refuses trees over the publish snapshot ceiling', async () => {
	const { externalPublishSnapshotMaxTotalBytes } =
		await import('./external-publish-clone.ts')
	gitMocks.listFiles.mockReturnValueOnce(Effect.succeed(['big.bin']))
	const cloned = await runEdge(
		cloneExternalPublishWorkspace({
			remote:
				'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
			token: 'art_token',
			branch: 'main',
			checkoutCommit: 'commit-head',
		}),
	)
	await cloned.filesystem.writeFileBytes(
		'/repo/big.bin',
		new Uint8Array(externalPublishSnapshotMaxTotalBytes + 1),
	)
	const failure = await runEdge(cloned.collectFiles()).catch(
		(error: unknown) => error,
	)
	expect(failure).toBeInstanceOf(McpCallerError)
	expect(getErrorMessage(failure)).toMatch(
		/^packagePublishExternalPush refused to materialize this package tip: .* over the 32 MiB publish snapshot limit .* then push and publish again\.$/,
	)
})

test('collectFiles skips .kodyignore matches before reading or counting them', async () => {
	const { externalPublishSnapshotMaxTotalBytes } =
		await import('./external-publish-clone.ts')
	gitMocks.listFiles.mockReturnValueOnce(
		Effect.succeed([
			'package.json',
			'.kodyignore',
			'fixtures/big.bin',
			'src/index.ts',
		]),
	)
	const cloned = await runEdge(
		cloneExternalPublishWorkspace({
			remote:
				'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
			token: 'art_token',
			branch: 'main',
			checkoutCommit: 'commit-head',
		}),
	)
	await cloned.filesystem.writeFile('/repo/package.json', '{"name":"@kody/x"}')
	await cloned.filesystem.writeFile('/repo/.kodyignore', 'fixtures/\n')
	await cloned.filesystem.writeFile('/repo/src/index.ts', 'export {}\n')
	await cloned.filesystem.writeFileBytes(
		'/repo/fixtures/big.bin',
		new Uint8Array(externalPublishSnapshotMaxTotalBytes + 1),
	)
	await expect(
		runEdge(cloned.collectFiles({ sourceRoot: '/' })),
	).resolves.toEqual({
		files: {
			'package.json': '{"name":"@kody/x"}',
			'.kodyignore': 'fixtures/\n',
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

	gitMocks.listFiles.mockReturnValueOnce(
		Effect.succeed(['package.json', 'public/mark.png']),
	)

	const cloned = await runEdge(
		cloneExternalPublishWorkspace({
			remote:
				'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
			token: 'art_token',
			branch: 'main',
			checkoutCommit: 'commit-head',
		}),
	)

	await cloned.filesystem.writeFile('/repo/package.json', '{"name":"@kody/x"}')
	await cloned.filesystem.writeFileBytes('/repo/public/mark.png', pngMagic)

	// Ephemeral `readFile` UTF-8-decodes and would corrupt 0x89 → U+FFFD.
	const utf8Decoded = await cloned.filesystem.readFile('/repo/public/mark.png')
	expect(utf8Decoded.charCodeAt(0)).toBe(0xfffd)

	const { files: collected } = await runEdge(cloned.collectFiles())
	expect([
		...snapshotStringToBytes(collected['public/mark.png']!, 'public/mark.png'),
	]).toEqual([...pngMagic])
})

test('publish workspace lists binary-only asset files and sizes them by their real bytes', async () => {
	const png = Uint8Array.from([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x80, 0x00,
	])
	gitMocks.listFiles.mockReturnValueOnce(
		Effect.succeed(['package.json', 'icons/mark.png']),
	)
	const cloned = await runEdge(
		cloneExternalPublishWorkspace({
			remote:
				'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
			token: 'art_token',
			branch: 'main',
			checkoutCommit: 'commit-head',
		}),
	)
	await cloned.filesystem.writeFileBytes('/repo/icons/mark.png', png)
	gitMocks.listFiles.mockReturnValueOnce(
		Effect.succeed(['package.json', 'icons/mark.png']),
	)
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
	const error = await runEdge(
		cloneExternalPublishWorkspace({
			remote:
				'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
			token: 'art_token',
			branch: 'main',
			checkoutCommit: commit,
		}),
	).catch((caught: unknown) => caught)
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
		runEdge(
			cloneExternalPublishWorkspace({
				remote:
					'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
				token: 'art_token',
				branch: 'main',
				checkoutCommit: '0123456789abcdef0123456789abcdef01234567',
			}),
		),
	).rejects.toThrow('string or blob too big: SQLITE_TOOBIG')

	gitMocks.clone.mockRejectedValueOnce(new Error('HTTP Error: 500'))
	await expect(
		runEdge(
			cloneExternalPublishWorkspace({
				remote:
					'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
				token: 'art_token',
				branch: 'main',
				checkoutCommit: '0123456789abcdef0123456789abcdef01234567',
			}),
		),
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
		if (fetches >= 2) await promiseFs(args.fs).unlink('/repo/.git/shallow')
	})
	gitMocks.readCommit.mockImplementation(async () => {
		if (fetches === 0) throw new Error('not found')
		return {} as Awaited<ReturnType<typeof git.readCommit>>
	})
	gitMocks.isDescendent.mockResolvedValueOnce(false).mockResolvedValueOnce(true)

	const cloned = await runEdge(
		cloneExternalPublishWorkspace({
			remote:
				'https://acct.artifacts.cloudflare.net/git/default/source-repo.git',
			token: 'art_token',
			branch: 'main',
			checkoutCommit: 'commit-older',
		}),
	)
	expect(gitMocks.fetch).toHaveBeenCalledTimes(1)
	expect(gitMocks.fetch).toHaveBeenLastCalledWith(
		expect.objectContaining({ ref: 'main', singleBranch: true, depth: 16 }),
	)
	await expect(
		runEdge(
			cloned.isAncestorCommit({
				ancestor: 'commit-old',
				descendant: 'commit-older',
			}),
		),
	).resolves.toBe(true)
	expect(gitMocks.fetch).toHaveBeenCalledTimes(2)
	expect(gitMocks.fetch).toHaveBeenLastCalledWith(
		expect.objectContaining({ depth: 256 }),
	)

	// Full history and still no ancestor: not a fast-forward, no more fetches.
	gitMocks.isDescendent.mockResolvedValueOnce(false)
	await expect(
		runEdge(
			cloned.isAncestorCommit({
				ancestor: 'commit-other',
				descendant: 'commit-older',
			}),
		),
	).resolves.toBe(false)
	expect(gitMocks.fetch).toHaveBeenCalledTimes(2)
	gitMocks.fetch.mockReset()
	gitMocks.readCommit.mockReset()
	gitMocks.readCommit.mockRejectedValue(new Error('not found'))
})

function effectFromMock(value: unknown): Effect.Effect<unknown, unknown> {
	return Effect.isEffect(value)
		? (value as Effect.Effect<unknown, unknown>)
		: Effect.tryPromise({
				try: async () => await value,
				catch: (error) => error,
			})
}
