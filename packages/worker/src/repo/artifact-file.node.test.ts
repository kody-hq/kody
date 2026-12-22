import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { startRepoRead } from '#worker/usage/workload-trace.ts'
import type git from 'isomorphic-git'
import { expect, test, vi } from 'vitest'
import type * as Artifacts from './artifacts.ts'
import {
	readArtifactFileAtCommit,
	readArtifactTreeAtCommit,
	readNativeArtifactFilesViewAtCommit,
	readNativeArtifactRawFileAtCommit,
	readNativeArtifactRootReadmeAtCommit,
} from './artifact-file.ts'
import type {
	ArtifactObjectReader,
	ArtifactTreeItem,
} from './artifact-objects.ts'
import {
	bytesToSnapshotString,
	maxPackageFilePreviewBytes,
} from '#universal/package-file-media.ts'
import { buildPackageFilesView } from '#universal/package-files.ts'

const mocks = vi.hoisted(() => ({
	addRemote: vi.fn(),
	cloneExternalPublishWorkspace: vi.fn(),
	fetch: vi.fn(),
	init: vi.fn(),
	readBlob: vi.fn(),
	walk: vi.fn(),
	TREE: vi.fn((input?: Parameters<typeof git.TREE>[0]) => input),
	resolveExistingArtifactSourceRepo: vi.fn(),
	isSnapshotOnlyArtifactsRemote: vi.fn<
		typeof Artifacts.isSnapshotOnlyArtifactsRemote
	>(() => false),
	readArtifactSourceSnapshot: vi.fn(),
}))

vi.mock('./external-publish-clone.ts', () => ({
	cloneExternalPublishWorkspace: mocks.cloneExternalPublishWorkspace,
}))
vi.mock('./isomorphic-git-lazy.ts', () => ({
	loadIsomorphicGit: async () => ({
		git: {
			addRemote: (...args: Array<unknown>) => mocks.addRemote(...args),
			fetch: (...args: Array<unknown>) => mocks.fetch(...args),
			init: (...args: Array<unknown>) => mocks.init(...args),
			readBlob: (...args: Array<unknown>) => mocks.readBlob(...args),
			walk: (...args: Array<unknown>) => mocks.walk(...args),
			TREE: (...args: Parameters<typeof git.TREE>) => mocks.TREE(...args),
		},
		http: {},
	}),
}))

vi.mock('./artifacts.ts', () => {
	return {
		buildArtifactsGitAuth: () => ({ username: 'x', password: 'token' }),
		buildAuthenticatedArtifactsRemote: ({ remote }: { remote: string }) =>
			remote,
		isSnapshotOnlyArtifactsRemote: (
			...args: Parameters<typeof Artifacts.isSnapshotOnlyArtifactsRemote>
		) => mocks.isSnapshotOnlyArtifactsRemote(...args),
		resolveExistingArtifactSourceRepo: (...args: Array<unknown>) =>
			mocks.resolveExistingArtifactSourceRepo(...args),
	}
})

vi.mock('./artifact-source-snapshot.ts', () => ({
	readArtifactSourceSnapshot: (...args: Array<unknown>) =>
		mocks.readArtifactSourceSnapshot(...args),
}))

const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47])
const treeCommit = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'

function mockArtifactRepo(
	remote = 'https://artifacts.example.test/package.git',
) {
	mocks.resolveExistingArtifactSourceRepo.mockResolvedValue({
		info: vi.fn(async () => ({ remote, defaultBranch: 'main' })),
		createToken: vi.fn(async () => ({ plaintext: 'token' })),
	})
}

function readIcon(onGitFetch?: () => void) {
	return readArtifactFileAtCommit({
		onGitFetch,
		env: {} as Env,
		repoId: 'package-1',
		commit: 'abc123',
		filePath: 'community-icon.png',
	})
}

function readTree() {
	return readArtifactTreeAtCommit({
		env: {} as Env,
		repoId: 'package-1',
		commit: treeCommit,
	})
}

function gitError(message: string, code: string, extra = {}) {
	return Object.assign(new Error(message), { code, name: code, ...extra })
}

test('a read-only tree lookup does not mint an Artifacts token on a Git-only remote', async () => {
	const createToken = vi.fn()
	mocks.resolveExistingArtifactSourceRepo.mockResolvedValue({
		info: async () => ({
			remote: 'https://artifacts.example.test/package.git',
		}),
		createToken,
	})
	await expect(
		readArtifactTreeAtCommit({
			env: {} as Env,
			repoId: 'package-1',
			commit: treeCommit,
			publishSourceRoot: '/',
			allowTokenMint: false,
		}),
	).resolves.toBeNull()
	expect(createToken).not.toHaveBeenCalled()
})

test('reads binary artifact files from an exact pinned commit', async () => {
	mockArtifactRepo()
	mocks.readBlob.mockResolvedValue({ blob: pngBytes })

	await expect(readIcon()).resolves.toEqual(pngBytes)
	expect(mocks.init).toHaveBeenCalledWith(
		expect.objectContaining({ dir: '/repo' }),
	)
	expect(mocks.addRemote).toHaveBeenCalledWith(
		expect.objectContaining({
			dir: '/repo',
			remote: 'origin',
			url: 'https://artifacts.example.test/package.git',
		}),
	)
	expect(mocks.fetch).toHaveBeenCalledWith(
		expect.objectContaining({
			remote: 'origin',
			ref: 'abc123',
			depth: 1,
			singleBranch: true,
			tags: false,
		}),
	)
	expect(mocks.addRemote.mock.invocationCallOrder[0]).toBeLessThan(
		mocks.fetch.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
	)
	expect(mocks.readBlob).toHaveBeenCalledWith(
		expect.objectContaining({ oid: 'abc123', filepath: 'community-icon.png' }),
	)

	mocks.fetch.mockClear()
	mocks.fetch
		.mockRejectedValueOnce(
			gitError('HTTP Error: 500 Internal Server Error', 'HttpError', {
				data: {
					statusCode: 500,
					statusMessage: 'Internal Server Error',
					response: '',
				},
			}),
		)
		.mockResolvedValueOnce(undefined)
	const onGitFetch = vi.fn()
	await expect(readIcon(onGitFetch)).resolves.toEqual(pngBytes)
	expect(mocks.fetch).toHaveBeenCalledTimes(2)
	expect(onGitFetch).toHaveBeenCalledTimes(2)
})

test('retries packfile corruption on readBlob after fetch and does not retry missing files (KODY-CLOUDFLARE-56)', async () => {
	mockArtifactRepo()
	mocks.readBlob
		.mockRejectedValueOnce(
			gitError(
				`An internal error caused this command to fail.\n\nIf you're using an application that depends on isomorphic-git, please report this error to that application's developers.\n\nIf you're a developer and you believe this is a bug in isomorphic-git, please file an issue at https://github.com/isomorphic-git/isomorphic-git/issues with a minimal reproduction, version and environment details, and this error message: Packfile payload corrupted: calculated abc but expected def. The packfile may have been tampered with.`,
				'InternalError',
			),
		)
		.mockResolvedValueOnce({ blob: pngBytes })

	await expect(readIcon()).resolves.toEqual(pngBytes)
	// Fresh workspace + fetch on each attempt (corruption on read must re-fetch).
	expect(mocks.fetch).toHaveBeenCalledTimes(2)
	expect(mocks.init).toHaveBeenCalledTimes(2)
	expect(mocks.readBlob).toHaveBeenCalledTimes(2)

	vi.clearAllMocks()
	mocks.readBlob.mockRejectedValue(
		gitError('Could not find community-icon.png', 'NotFoundError'),
	)
	await expect(readIcon()).resolves.toBeNull()
	expect(mocks.fetch).toHaveBeenCalledTimes(1)
	expect(mocks.readBlob).toHaveBeenCalledTimes(1)
})

test('readArtifactTreeAtCommit walks the fetched commit tree', async () => {
	mockArtifactRepo()
	const communityIcon = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 1])
	const photo = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x10, 0x4a])
	const entries: Array<[string, 'tree' | 'blob' | null, Uint8Array]> = [
		['.', null, new Uint8Array()],
		['src', 'tree', new Uint8Array()],
		['README.md', 'blob', new TextEncoder().encode('# Hello\n')],
		['__proto__', 'blob', new TextEncoder().encode('not proto\n')],
		['community-icon.png', 'blob', communityIcon],
		['other-icon.png', 'blob', Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 2])],
		['photo.jpg', 'blob', photo],
	]
	mocks.walk.mockImplementation(
		async (input: {
			map: (filepath: string, entries: Array<unknown>) => Promise<void>
		}) => {
			for (const [path, type, bytes] of entries) {
				await input.map(path, [
					type && { type: async () => type, content: async () => bytes },
				])
			}
		},
	)

	const tree = await readTree()
	expect(tree?.['README.md']).toBe('# Hello\n')
	expect(Object.hasOwn(tree ?? {}, '__proto__')).toBe(true)
	expect(tree?.['__proto__']).toBe('not proto\n')
	expect(tree?.['community-icon.png']).not.toBe(tree?.['other-icon.png'])
	expect(tree?.['community-icon.png']).toBe(
		String.fromCharCode(...communityIcon),
	)
	expect(tree?.['community-icon.png']).toContain('\0')
	expect(tree?.['photo.jpg']).toBe(String.fromCharCode(...photo))
	expect(tree?.['photo.jpg']).not.toContain('\0')
	expect(mocks.TREE).toHaveBeenCalledWith({ ref: treeCommit })
	expect(mocks.fetch).toHaveBeenCalledWith(
		expect.objectContaining({ ref: treeCommit, depth: 1 }),
	)
})

test('publish reads filter the nested root on Git-only and snapshot-only remotes', async () => {
	mockArtifactRepo()
	const input = {
		env: {} as Env,
		repoId: 'package-1',
		commit: treeCommit,
		publishSourceRoot: '/pkg',
	}
	const files = {
		'pkg/.kodyignore': 'art/',
		'pkg/index.ts': 'ok',
		'art/other.jpg': 'kept',
	}
	const collectFiles = vi.fn(async () => ({ files }))
	const releaseGitObjects = vi.fn()
	mocks.cloneExternalPublishWorkspace.mockResolvedValueOnce({
		collectFiles,
		releaseGitObjects,
	})
	await expect(readArtifactTreeAtCommit(input)).resolves.toEqual(files)
	expect(mocks.cloneExternalPublishWorkspace).toHaveBeenCalledWith(
		expect.objectContaining({ branch: 'main', checkoutCommit: treeCommit }),
	)
	expect(releaseGitObjects).toHaveBeenCalledBefore(collectFiles)
	expect(collectFiles).toHaveBeenCalledWith({ sourceRoot: '/pkg' })
	mocks.isSnapshotOnlyArtifactsRemote.mockReturnValueOnce(true)
	mocks.readArtifactSourceSnapshot.mockResolvedValueOnce({
		files: { ...files, 'pkg/art/original.png': 'ignored' },
	})
	await expect(readArtifactTreeAtCommit(input)).resolves.toEqual(files)
})

test('readArtifactTreeAtCommit returns null when a loopback snapshot is missing', async () => {
	mocks.isSnapshotOnlyArtifactsRemote.mockReturnValue(true)
	mockArtifactRepo('http://127.0.0.1/package.git')
	mocks.readArtifactSourceSnapshot.mockResolvedValueOnce(null)
	await expect(readTree()).resolves.toBeNull()

	mocks.readArtifactSourceSnapshot.mockResolvedValueOnce({ files: {} })
	await expect(readTree()).resolves.toEqual({})
})

test('uses native pinned files for offload routing and icon probes without a Git fetch', async () => {
	const { readFirstArtifactFileAtCommit } = await import('./artifact-file.ts')
	const objects = {
		readFile: vi
			.fn()
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce(new Blob([pngBytes])),
		[Symbol.dispose]: vi.fn(),
	}
	mocks.resolveExistingArtifactSourceRepo.mockResolvedValueOnce({ objects })
	const onGitFetch = vi.fn()
	const file = await readFirstArtifactFileAtCommit({
		onGitFetch,
		env: {} as Env,
		repoId: 'package-1',
		commit: treeCommit,
		filePaths: ['absent', 'icon.png', 'later'],
	})
	expect(file).toEqual({ path: 'icon.png', bytes: pngBytes })
	expect(onGitFetch).not.toHaveBeenCalled()
	expect(objects.readFile.mock.calls).toEqual([
		[{ ref: treeCommit, path: 'absent' }],
		[{ ref: treeCommit, path: 'icon.png' }],
	])
	expect(objects[Symbol.dispose]).toHaveBeenCalledOnce()
})

type NativeFixtureFile = {
	path: string
	data?: string | Uint8Array
	size?: number
	type?: ArtifactsTreeEntryType
	omitSize?: boolean
	missingBlob?: boolean
}

function createNativeArtifactsFixture(
	files: Array<NativeFixtureFile>,
	commitHash = treeCommit,
) {
	const rootTreeHash = 'a'.repeat(40)
	const commitMeta: ArtifactsCommitMetadata = {
		hash: commitHash,
		treeHash: rootTreeHash,
		parents: [],
		author: { name: 'test', email: 'test@example.com' },
		committer: { name: 'test', email: 'test@example.com' },
		authoredAt: 0,
		committedAt: 0,
		message: 'fixture',
	}
	const blobs = new Map<string, Blob>()
	const entries = files.map(
		({ path, data, size, type = 'blob', omitSize, missingBlob }, i) => {
			const hash = (i + 1).toString(16).padStart(40, '0')
			const rawBytes =
				data === undefined
					? new Uint8Array()
					: typeof data === 'string'
						? new TextEncoder().encode(data)
						: Uint8Array.from(data)
			if (!missingBlob && type !== 'tree' && type !== 'gitlink') {
				blobs.set(hash, new Blob([rawBytes]))
			}
			return {
				name: path.split('/').at(-1)!,
				path,
				hash,
				type,
				mode:
					type === 'exec'
						? '100755'
						: type === 'symlink'
							? '120000'
							: type === 'gitlink'
								? '160000'
								: type === 'tree'
									? '040000'
									: '100644',
				...(omitSize
					? {}
					: {
							size:
								size ??
								(type === 'tree' || type === 'gitlink'
									? undefined
									: rawBytes.byteLength),
						}),
			} satisfies ArtifactTreeItem
		},
	)
	const byPath = new Map<string, ArtifactTreeItem>(
		entries.map((entry) => [entry.path, entry]),
	)
	const trees = new Map<string, Array<ArtifactTreeItem>>()
	const root: Array<ArtifactTreeItem> = []
	trees.set(rootTreeHash, root)
	let nextTreeId = files.length + 100
	function ensureDir(path: string): Array<ArtifactTreeItem> {
		if (!path) return root
		const slash = path.lastIndexOf('/')
		const parent = ensureDir(slash < 0 ? '' : path.slice(0, slash))
		let entry = byPath.get(path)
		if (!entry) {
			entry = {
				path,
				name: path.slice(slash + 1),
				hash: (nextTreeId++).toString(16).padStart(40, '0'),
				type: 'tree',
				mode: '040000',
			}
			parent.push(entry)
			byPath.set(path, entry)
		}
		if (!trees.has(entry.hash)) trees.set(entry.hash, [])
		return trees.get(entry.hash)!
	}
	for (const entry of entries) {
		const slash = entry.path.lastIndexOf('/')
		if (entry.type === 'tree') ensureDir(entry.path)
		else ensureDir(slash < 0 ? '' : entry.path.slice(0, slash)).push(entry)
	}

	let inFlightTrees = 0
	let maxInFlightTrees = 0
	let blobBytesRead = 0

	const readCommit = vi.fn<ArtifactObjectReader['readCommit']>(async (hash) =>
		hash === commitHash ? commitMeta : null,
	)
	const readTree = vi.fn<ArtifactObjectReader['readTree']>(async (hash) => {
		inFlightTrees += 1
		maxInFlightTrees = Math.max(maxInFlightTrees, inFlightTrees)
		await Promise.resolve()
		inFlightTrees -= 1
		return trees.get(hash)?.map(({ path: _path, ...entry }) => entry) ?? null
	})
	const readBlob = vi.fn<ArtifactObjectReader['readBlob']>(async (hash) => {
		const blob = blobs.get(hash) ?? null
		if (blob) blobBytesRead += blob.size
		return blob
	})
	const readFile = vi.fn<ArtifactObjectReader['readFile']>(async () => {
		throw new Error('Unexpected readFile call')
	})
	const dispose = vi.fn()
	const info = vi.fn(async () => {
		throw new Error('Unexpected info() call on native object path')
	})
	const createToken = vi.fn(async () => {
		throw new Error('Unexpected createToken() call on native object path')
	})
	const objects = {
		listRefs: vi.fn<ArtifactObjectReader['listRefs']>(),
		readCommit,
		readTree,
		readBlob,
		readFile,
		log: vi.fn<ArtifactObjectReader['log']>(),
		[Symbol.dispose]: dispose,
	} satisfies ArtifactObjectReader & Disposable
	const repo = { objects, info, createToken }

	const snapshotRecord: Record<string, string> = Object.create(null)
	for (const file of files) {
		if (file.type === 'tree' || file.type === 'gitlink') continue
		const rawBytes =
			file.data === undefined
				? new Uint8Array()
				: typeof file.data === 'string'
					? new TextEncoder().encode(file.data)
					: Uint8Array.from(file.data)
		snapshotRecord[file.path] = bytesToSnapshotString(rawBytes, file.path)
	}

	return {
		repo,
		objects,
		commitMeta,
		snapshotRecord,
		stats: () => ({
			readCommitCalls: readCommit.mock.calls.length,
			readTreeCalls: readTree.mock.calls.length,
			readBlobCalls: readBlob.mock.calls.length,
			blobBytesRead,
			maxInFlightTrees,
			disposeCalls: dispose.mock.calls.length,
		}),
	}
}

test('native raw read fetches only the target path, bounds oversized blobs before readBlob, and preserves edge-case semantics', async () => {
	vi.clearAllMocks()
	const binaryPng = Uint8Array.from([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff,
	])
	const fixture = createNativeArtifactsFixture([
		{ path: 'README.md', data: '# Root\n' },
		{ path: 'docs/guide.md', data: 'Guide body\n' },
		{ path: 'assets/logo.png', data: binaryPng },
		{ path: 'bin/run.sh', type: 'exec', data: '#!/bin/sh\necho ok\n' },
		{ path: 'link.txt', type: 'symlink', data: '../outside/secret.txt' },
		{ path: 'vendor/sub', type: 'gitlink' },
		{ path: '__proto__', data: 'proto body' },
		{ path: 'constructor', data: 'ctor body' },
		{ path: 'dir/my file café.txt', data: 'unicode body' },
		{
			path: 'media/huge.bin',
			size: maxPackageFilePreviewBytes + 1,
			missingBlob: true,
		},
		{
			path: 'media/huge-no-size.bin',
			data: new Uint8Array(64),
			omitSize: true,
		},
		{ path: 'unrelated/a.txt', data: 'x'.repeat(5000) },
	])
	mocks.resolveExistingArtifactSourceRepo.mockResolvedValue(fixture.repo)

	// Nested binary file: 1 readCommit + 2 readTree + 1 readBlob, 0 Git fetches
	const pngResult = await readNativeArtifactRawFileAtCommit({
		env: {} as Env,
		repoId: 'repo-1',
		commit: treeCommit,
		filePath: 'assets/logo.png',
		maxBytes: maxPackageFilePreviewBytes,
	})
	expect(pngResult).toEqual({ kind: 'ok', bytes: binaryPng })
	expect(fixture.stats()).toMatchObject({
		readCommitCalls: 1,
		readTreeCalls: 2,
		readBlobCalls: 1,
		blobBytesRead: binaryPng.byteLength,
		disposeCalls: 1,
	})
	expect(mocks.fetch).not.toHaveBeenCalled()
	expect(mocks.walk).not.toHaveBeenCalled()

	// Oversized file bounded by tree metadata BEFORE calling readBlob
	const prevBlobCalls = fixture.objects.readBlob.mock.calls.length
	await expect(
		readNativeArtifactRawFileAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: treeCommit,
			filePath: 'media/huge.bin',
			maxBytes: maxPackageFilePreviewBytes,
		}),
	).resolves.toEqual({ kind: 'too-large' })
	expect(fixture.objects.readBlob).toHaveBeenCalledTimes(prevBlobCalls)

	// Oversized file without tree metadata size bounded by blob.size before arrayBuffer
	await expect(
		readNativeArtifactRawFileAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: treeCommit,
			filePath: 'media/huge-no-size.bin',
			maxBytes: 32,
		}),
	).resolves.toEqual({ kind: 'too-large' })

	// Symlink returns raw target bytes without dereferencing
	await expect(
		readNativeArtifactRawFileAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: treeCommit,
			filePath: 'link.txt',
			maxBytes: maxPackageFilePreviewBytes,
		}),
	).resolves.toEqual({
		kind: 'ok',
		bytes: new TextEncoder().encode('../outside/secret.txt'),
	})

	// Exec file readable
	await expect(
		readNativeArtifactRawFileAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: treeCommit,
			filePath: 'bin/run.sh',
			maxBytes: maxPackageFilePreviewBytes,
		}),
	).resolves.toEqual({
		kind: 'ok',
		bytes: new TextEncoder().encode('#!/bin/sh\necho ok\n'),
	})

	// Odd keys: __proto__, constructor, unicode/spaces
	await expect(
		readNativeArtifactRawFileAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: treeCommit,
			filePath: '__proto__',
			maxBytes: maxPackageFilePreviewBytes,
		}),
	).resolves.toEqual({
		kind: 'ok',
		bytes: new TextEncoder().encode('proto body'),
	})
	await expect(
		readNativeArtifactRawFileAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: treeCommit,
			filePath: 'constructor',
			maxBytes: maxPackageFilePreviewBytes,
		}),
	).resolves.toEqual({
		kind: 'ok',
		bytes: new TextEncoder().encode('ctor body'),
	})
	await expect(
		readNativeArtifactRawFileAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: treeCommit,
			filePath: 'dir/my file café.txt',
			maxBytes: maxPackageFilePreviewBytes,
		}),
	).resolves.toEqual({
		kind: 'ok',
		bytes: new TextEncoder().encode('unicode body'),
	})

	// Directory, gitlink, missing path, traversal/.git -> not-found with 0 blob reads
	const blobCallsBeforeMisses = fixture.objects.readBlob.mock.calls.length
	for (const badPath of [
		'docs',
		'vendor/sub',
		'missing.txt',
		'.git/config',
		'../secret',
		'docs//guide.md',
		'',
	]) {
		await expect(
			readNativeArtifactRawFileAtCommit({
				env: {} as Env,
				repoId: 'repo-1',
				commit: treeCommit,
				filePath: badPath,
				maxBytes: maxPackageFilePreviewBytes,
			}),
		).resolves.toEqual({ kind: 'not-found' })
	}
	expect(fixture.objects.readBlob).toHaveBeenCalledTimes(blobCallsBeforeMisses)
})

test('native UI view matches buildPackageFilesView with bounded tree reads and at most one blob', async () => {
	vi.clearAllMocks()
	const pngBytesLocal = Uint8Array.from([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1,
	])
	const files: Array<NativeFixtureFile> = [
		{ path: 'README.md', data: '# Root README\n' },
		{ path: 'README.txt', data: 'Fallback readme\n' },
		{ path: 'docs/README.md', data: '# Docs\n' },
		{ path: 'docs/guide.md', data: 'Guide\n' },
		{ path: 'src/index.ts', data: 'export const ok = true\n' },
		{ path: 'src/bin.sh', type: 'exec', data: '#!/bin/sh\n' },
		{ path: 'src/link.ts', type: 'symlink', data: './index.ts' },
		{ path: 'assets/icon.png', data: pngBytesLocal },
		{ path: '__proto__', data: 'proto' },
		{ path: 'vendor/sub', type: 'gitlink' },
		{ path: 'empty-dir', type: 'tree' },
	]
	const fixture = createNativeArtifactsFixture(files)
	mocks.resolveExistingArtifactSourceRepo.mockResolvedValue(fixture.repo)

	for (const selectedPath of [
		'',
		'docs',
		'src',
		'src/index.ts',
		'src/link.ts',
		'assets/icon.png',
		'__proto__',
		'vendor/sub',
		'empty-dir',
		'nope/missing.ts',
	]) {
		fixture.objects.readBlob.mockClear()
		const result = await readNativeArtifactFilesViewAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: treeCommit,
			selectedPath,
		})
		const expected = buildPackageFilesView({
			files: fixture.snapshotRecord,
			selectedPath,
		})
		expect(result).toEqual({ kind: 'ok', view: expected })
		const expectedBlobReads =
			selectedPath === '' ||
			selectedPath === 'docs' ||
			selectedPath === 'src/index.ts' ||
			selectedPath === 'src/link.ts' ||
			selectedPath === 'assets/icon.png' ||
			selectedPath === '__proto__'
				? 1
				: 0
		expect(fixture.objects.readBlob).toHaveBeenCalledTimes(expectedBlobReads)
	}
	expect(fixture.stats().maxInFlightTrees).toBeLessThanOrEqual(6)
	expect(mocks.fetch).not.toHaveBeenCalled()
	expect(mocks.walk).not.toHaveBeenCalled()

	// Case-variant READMEs in the same directory resolve identically to buildPackageFilesView
	const caseVariantFiles = {
		'README.md': '# Uppercase README',
		'readme.md': '# Lowercase readme',
	}
	const caseFixture = createNativeArtifactsFixture([
		{ path: 'README.md', data: caseVariantFiles['README.md'] },
		{ path: 'readme.md', data: caseVariantFiles['readme.md'] },
	])
	mocks.resolveExistingArtifactSourceRepo.mockResolvedValue(caseFixture.repo)
	const caseView = await readNativeArtifactFilesViewAtCommit({
		env: {} as Env,
		repoId: 'repo-1',
		commit: treeCommit,
		selectedPath: '',
	})
	expect(caseView).toEqual({
		kind: 'ok',
		view: buildPackageFilesView({
			files: caseVariantFiles,
			selectedPath: '',
		}),
	})
	expect(caseView.kind === 'ok' && caseView.view?.content).toBeTruthy()
	expect(caseFixture.stats().readBlobCalls).toBe(1)
})

test('workspace file previews follow one path and preserve file metadata and directory views', async () => {
	const files: Array<NativeFixtureFile> = [
		{ path: 'README.md', data: '# Root' },
		{ path: 'docs/README.md', data: '# Docs' },
		{ path: 'docs/src/small.ts', data: 'const small = true' },
		{ path: 'docs/src/empty.txt', data: '' },
		{ path: 'docs/音楽.mp3', data: Uint8Array.of(1, 2, 3), omitSize: true },
		{ path: 'docs/src/link', type: 'symlink', data: './small.ts' },
		{ path: 'docs/src/run', type: 'exec', data: 'echo hi' },
		{ path: 'docs/module', type: 'gitlink' },
		...Array.from({ length: 96 }, (_, i) => ({
			path: `other/${i}/file.txt`,
			data: 'unrelated',
		})),
	]
	for (const selectedPath of [
		'README.md',
		'docs/src/small.ts',
		'docs/src/empty.txt',
		'docs/音楽.mp3',
		'docs/src/link',
		'docs/src/run',
		'docs/module',
		'docs/src/missing',
		'docs',
		'',
	]) {
		const fixture = createNativeArtifactsFixture(files)
		mocks.resolveExistingArtifactSourceRepo.mockResolvedValue(fixture.repo)
		const input = {
			env: {} as Env,
			repoId: 'repo-1',
			commit: treeCommit,
			selectedPath,
		}
		const result = await readNativeArtifactFilesViewAtCommit({
			...input,
			filePreviewOnly: true,
		})
		const expected = buildPackageFilesView({
			files: fixture.snapshotRecord,
			selectedPath,
		})
		if (expected?.kind === 'file') expected.paths = [selectedPath]
		expect(result).toEqual({ kind: 'ok', view: expected })
		const stats = fixture.stats()
		expect(stats.disposeCalls).toBe(1)
		expect(stats.readBlobCalls).toBe(expected?.contentPath ? 1 : 0)
		if (expected?.kind !== 'directory') {
			expect(stats.readTreeCalls).toBe(selectedPath.split('/').length)
		}
	}
	const fixture = createNativeArtifactsFixture(files)
	mocks.resolveExistingArtifactSourceRepo.mockResolvedValue(fixture.repo)
	const selectedPath = 'docs/src/small.ts'
	const full = await readNativeArtifactFilesViewAtCommit({
		env: {} as Env,
		repoId: 'repo-1',
		commit: treeCommit,
		selectedPath,
	})
	expect(full).toEqual({
		kind: 'ok',
		view: buildPackageFilesView({
			files: fixture.snapshotRecord,
			selectedPath,
		}),
	})
	expect(fixture.stats().readTreeCalls).toBe(100)
	expect(fixture.stats().maxInFlightTrees).toBe(6)
})

test('a failed listing settles in-flight directory reads before disposal and stops scheduling work', async () => {
	const fixture = createNativeArtifactsFixture(
		Array.from({ length: 14 }, (_, i) => ({
			path: `dir-${i}/file.txt`,
			data: 'text',
		})),
	)
	mocks.resolveExistingArtifactSourceRepo.mockResolvedValue(fixture.repo)
	const { readTree } = fixture.objects
	const original = readTree.getMockImplementation()!
	const pending = Promise.withResolvers<void>()
	const started = Promise.withResolvers<void>()
	readTree
		.mockImplementationOnce(original)
		.mockRejectedValueOnce(new Error('tree unavailable'))
		.mockImplementationOnce(async (hash) => {
			started.resolve()
			await pending.promise
			return original(hash)
		})
	const listing = readNativeArtifactFilesViewAtCommit({
		env: {} as Env,
		repoId: 'repo-1',
		commit: treeCommit,
		selectedPath: 'dir-1/file.txt',
	})
	await started.promise
	await new Promise<void>((resolve) => setTimeout(resolve, 0))
	expect(fixture.stats().disposeCalls).toBe(0)
	pending.resolve()
	await expect(listing).rejects.toThrow('tree unavailable')
	expect(fixture.stats()).toMatchObject({
		readTreeCalls: 7,
		readBlobCalls: 0,
		disposeCalls: 1,
	})
})

test('native root README reads only the root tree and at most one blob', async () => {
	vi.clearAllMocks()
	const fixture = createNativeArtifactsFixture([
		{ path: 'README.md', data: '  # Hello World  \n' },
		{ path: 'src/a/b/c.ts', data: 'nested' },
		{ path: 'docs/README.md', data: '# Docs' },
	])
	mocks.resolveExistingArtifactSourceRepo.mockResolvedValue(fixture.repo)

	await expect(
		readNativeArtifactRootReadmeAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: treeCommit,
		}),
	).resolves.toEqual({ kind: 'ok', content: '# Hello World' })
	expect(fixture.stats()).toMatchObject({
		readCommitCalls: 1,
		readTreeCalls: 1,
		readBlobCalls: 1,
		disposeCalls: 1,
	})
})

test('native readers handle missing/mismatched commits, unavailable capabilities, abbreviated SHAs, and fail-closed errors', async () => {
	vi.clearAllMocks()
	const fixture = createNativeArtifactsFixture([
		{ path: 'README.md', data: '# Hi\n' },
		{ path: 'broken.txt', data: 'hi', missingBlob: true },
	])
	mocks.resolveExistingArtifactSourceRepo.mockResolvedValue(fixture.repo)

	// Abbreviated or non-canonical SHA -> unavailable (left on previous path)
	await expect(
		readNativeArtifactRawFileAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: 'deadbee',
			filePath: 'README.md',
			maxBytes: maxPackageFilePreviewBytes,
		}),
	).resolves.toEqual({ kind: 'unavailable' })
	await expect(
		readNativeArtifactFilesViewAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: treeCommit.toUpperCase(),
			selectedPath: '',
		}),
	).resolves.toEqual({ kind: 'unavailable' })

	// No native objects -> unavailable
	mockArtifactRepo()
	await expect(
		readNativeArtifactRawFileAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: treeCommit,
			filePath: 'README.md',
			maxBytes: maxPackageFilePreviewBytes,
		}),
	).resolves.toEqual({ kind: 'unavailable' })

	// Missing commit -> definitive not-found
	mocks.resolveExistingArtifactSourceRepo.mockResolvedValue(fixture.repo)
	await expect(
		readNativeArtifactRawFileAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: '0'.repeat(40),
			filePath: 'README.md',
			maxBytes: maxPackageFilePreviewBytes,
		}),
	).resolves.toEqual({ kind: 'not-found' })
	await expect(
		readNativeArtifactFilesViewAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: '0'.repeat(40),
			selectedPath: '',
		}),
	).resolves.toEqual({ kind: 'not-found' })

	// Mismatched commit hash -> throws (fail closed)
	fixture.objects.readCommit.mockResolvedValueOnce({
		...fixture.commitMeta,
		hash: '1'.repeat(40),
	})
	await expect(
		readNativeArtifactRawFileAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: treeCommit,
			filePath: 'README.md',
			maxBytes: maxPackageFilePreviewBytes,
		}),
	).rejects.toThrow('different commit')

	// Missing blob for known tree entry -> throws (fail closed)
	await expect(
		readNativeArtifactRawFileAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: treeCommit,
			filePath: 'broken.txt',
			maxBytes: maxPackageFilePreviewBytes,
		}),
	).rejects.toThrow('Missing or inconsistent Git blob')
})

test('synthetic multi-file fixture proves native reads avoid full-tree blob materialization', async () => {
	vi.clearAllMocks()
	const files: Array<NativeFixtureFile> = [
		{ path: 'README.md', data: '# Repo\n' },
		{ path: 'src/app.ts', data: 'export const app = 1\n' },
		{
			path: 'media/huge.mp4',
			size: maxPackageFilePreviewBytes + 1024,
			missingBlob: true,
		},
		...Array.from({ length: 48 }, (_, i) => ({
			path: `pkg-${i % 8}/file-${i}.txt`,
			data: 'x'.repeat(50_000),
		})),
	]
	const fixture = createNativeArtifactsFixture(files)
	mocks.resolveExistingArtifactSourceRepo.mockResolvedValue(fixture.repo)

	// 1. Raw read of one small nested file: 1 commit + 2 trees + 1 blob (21 bytes)
	const raw = await readNativeArtifactRawFileAtCommit({
		env: {} as Env,
		repoId: 'repo-1',
		commit: treeCommit,
		filePath: 'src/app.ts',
		maxBytes: maxPackageFilePreviewBytes,
	})
	expect(raw).toMatchObject({ kind: 'ok' })
	expect(fixture.stats()).toMatchObject({
		readCommitCalls: 1,
		readTreeCalls: 2,
		readBlobCalls: 1,
		blobBytesRead: 21,
	})

	// 2. Raw read of oversized media file: 0 blob reads, 0 bytes materialized
	const blobsBeforeLarge = fixture.stats().readBlobCalls
	await expect(
		readNativeArtifactRawFileAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: treeCommit,
			filePath: 'media/huge.mp4',
			maxBytes: maxPackageFilePreviewBytes,
		}),
	).resolves.toEqual({ kind: 'too-large' })
	expect(fixture.stats().readBlobCalls).toBe(blobsBeforeLarge)

	// 3. UI view of one small nested file: 1 blob read (21 bytes) vs 48 * 50KB = 2.4MB
	const blobsBeforeUi = fixture.stats().readBlobCalls
	const bytesBeforeUi = fixture.stats().blobBytesRead
	const ui = await readNativeArtifactFilesViewAtCommit({
		env: {} as Env,
		repoId: 'repo-1',
		commit: treeCommit,
		selectedPath: 'src/app.ts',
	})
	expect(ui.kind).toBe('ok')
	expect(ui.kind === 'ok' && ui.view?.paths).toHaveLength(51)
	expect(fixture.stats().readBlobCalls - blobsBeforeUi).toBe(1)
	expect(fixture.stats().blobBytesRead - bytesBeforeUi).toBe(21)
	expect(fixture.stats().maxInFlightTrees).toBeLessThanOrEqual(6)
})

test('native explorer avoids copying binary and media bytes already classified by path and size', async () => {
	for (const [path, size, contentKind] of [
		['image.png', 77, 'image'],
		['movie.mp4', maxPackageFilePreviewBytes, 'video'],
		['movie.mp4', maxPackageFilePreviewBytes + 1, 'binary'],
		['audio.ogg', 99, 'audio'],
		['downloads/archive.ZIP', 0, 'binary'],
	] as const) {
		const fixture = createNativeArtifactsFixture([{ path, omitSize: true }])
		mocks.resolveExistingArtifactSourceRepo.mockResolvedValue(fixture.repo)
		const blob = new Blob([new Uint8Array(size)])
		const materialize = vi.spyOn(blob, 'arrayBuffer')
		fixture.objects.readBlob.mockResolvedValue(blob)
		const result = await readNativeArtifactFilesViewAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: treeCommit,
			selectedPath: path,
		})
		expect(result).toMatchObject({
			kind: 'ok',
			view: { content: null, contentKind, contentByteLength: size },
		})
		expect(materialize).not.toHaveBeenCalled()
		expect(fixture.stats().disposeCalls).toBe(1)
	}
})

test('native explorer still reads SVG, text, and unknown binary formats for classification', async () => {
	for (const [path, data] of [
		['vector.svg', '<svg />'],
		['source.svg', 'plain text'],
		['guide.txt', 'Résumé'],
		['data.unknown', 'bytes\0here'],
	] as const) {
		const fixture = createNativeArtifactsFixture([{ path, data }])
		mocks.resolveExistingArtifactSourceRepo.mockResolvedValue(fixture.repo)
		const result = await readNativeArtifactFilesViewAtCommit({
			env: {} as Env,
			repoId: 'repo-1',
			commit: treeCommit,
			selectedPath: path,
		})
		expect(result).toEqual({
			kind: 'ok',
			view: buildPackageFilesView({
				files: fixture.snapshotRecord,
				selectedPath: path,
			}),
		})
	}
})

test('native counters match calls including a selected blob rejected after its size is known', async () => {
	const fixture = createNativeArtifactsFixture([
		{ path: 'deep/path/small.txt', data: 'selected' },
		{ path: 'big.txt', data: 'too many bytes', omitSize: true },
		{ path: 'README.md', data: '# Hello' },
	])
	mocks.resolveExistingArtifactSourceRepo.mockResolvedValue(fixture.repo)
	const trace = startRepoRead(
		new Request('https://example.com'),
		ownerIdFromStored('a'.repeat(64)),
		'repo_raw',
	)
	const treeCalls = vi.spyOn(trace, 'treeRead')
	const blobs = vi.spyOn(trace, 'blob')
	const options = {
		env: {} as Env,
		repoId: 'repo-1',
		commit: treeCommit,
		trace,
	}
	const preview = await readNativeArtifactFilesViewAtCommit({
		...options,
		selectedPath: 'deep/path/small.txt',
		filePreviewOnly: true,
	})
	expect(preview).toMatchObject({
		kind: 'ok',
		view: { paths: ['deep/path/small.txt'] },
	})
	const raw = await readNativeArtifactRawFileAtCommit({
		...options,
		filePath: 'big.txt',
		maxBytes: 10,
	})
	expect(raw.kind).toBe('too-large')
	const readme = await readNativeArtifactRootReadmeAtCommit(options)
	expect(readme).toMatchObject({ kind: 'ok', content: '# Hello' })
	const full = await readNativeArtifactFilesViewAtCommit({
		...options,
		selectedPath: '',
	})
	expect(full).toMatchObject({ kind: 'ok', view: { kind: 'directory' } })
	expect(treeCalls).toHaveBeenCalledTimes(fixture.stats().readTreeCalls)
	expect(treeCalls).toHaveBeenCalledTimes(8)
	expect(blobs.mock.calls.map(([bytes]) => bytes)).toEqual([8, 14, 7, 7])
	expect(fixture.stats()).toMatchObject({ disposeCalls: 4, blobBytesRead: 36 })
})
