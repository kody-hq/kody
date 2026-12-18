import { expect, test, vi } from 'vitest'
import { snapshotStringToBytes } from '#universal/package-file-media.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { collectArtifactPublishFiles } from './artifact-publish-source.ts'
import {
	artifactTreeEntries,
	isArtifactAncestor,
	readArtifactBranchHead,
	readPinnedArtifactCommit,
	type ArtifactObjectReader,
	type ArtifactTreeItem,
} from './artifact-objects.ts'
import {
	ignoredDeclarationDetailLimit,
	repoChecksSourceMaxFiles,
	repoChecksSourceMaxTotalBytes,
} from './publish-source-limits.ts'
import { maxRepoSourceFileBytes } from './large-file-policy.ts'

function metadata(
	hash: string,
	...parents: Array<string>
): ArtifactsCommitMetadata {
	const author = { name: 'test', email: 'test@example.com' }
	return {
		hash,
		treeHash: 'a'.repeat(40),
		parents,
		author,
		committer: author,
		authoredAt: 0,
		committedAt: 0,
		message: '',
	}
}
const commit = metadata('b'.repeat(40))

type File = {
	path: string
	data?: string | Uint8Array
	size?: number
	type?: ArtifactsTreeEntryType
}

function fixture(files: Array<File>) {
	const blobs = new Map<string, Blob>()
	const entries = files.map(({ path, data, size, type = 'blob' }, i) => {
		const hash = i.toString(16).padStart(40, '0')
		const blob =
			data === undefined
				? null
				: new Blob([typeof data === 'string' ? data : Uint8Array.from(data)])
		if (blob) blobs.set(hash, blob)
		return {
			name: path.split('/').at(-1)!,
			path,
			hash,
			type,
			mode: '100644',
			size: size ?? blob?.size,
		} satisfies ArtifactTreeItem
	})
	const byPath = new Map<string, ArtifactTreeItem>(
		entries.map((entry) => [entry.path, entry]),
	)
	const trees = new Map<string, Array<ArtifactTreeItem>>()
	const root: Array<ArtifactTreeItem> = []
	trees.set(commit.treeHash, root)
	function directoryEntries(path: string): Array<ArtifactTreeItem> {
		if (!path) return root
		const slash = path.lastIndexOf('/')
		const parent = directoryEntries(slash < 0 ? '' : path.slice(0, slash))
		const entry = byPath.get(path) ?? {
			path,
			name: path.slice(slash + 1),
			hash: (files.length + byPath.size).toString(16).padStart(40, '0'),
			type: 'tree',
			mode: '040000',
		}
		if (!parent.includes(entry)) parent.push(entry)
		byPath.set(path, entry)
		if (!trees.has(entry.hash)) trees.set(entry.hash, [])
		return trees.get(entry.hash)!
	}
	for (const entry of entries) {
		const slash = entry.path.lastIndexOf('/')
		if (entry.type === 'tree') directoryEntries(entry.path)
		else
			directoryEntries(slash < 0 ? '' : entry.path.slice(0, slash)).push(entry)
	}
	const readTree = vi.fn<ArtifactObjectReader['readTree']>(
		async (hash) =>
			trees.get(hash)?.map(({ path: _path, ...entry }) => entry) ?? null,
	)
	const readBlob = vi.fn<ArtifactObjectReader['readBlob']>(async (hash) => {
		if (!blobs.has(hash)) throw new Error('Unexpected blob read')
		return blobs.get(hash)!
	})
	const objects = {
		listRefs: vi.fn<ArtifactObjectReader['listRefs']>(),
		readTree,
		readBlob,
		readCommit: vi
			.fn<ArtifactObjectReader['readCommit']>()
			.mockResolvedValue(commit),
		readFile: vi.fn<ArtifactObjectReader['readFile']>(),
		log: vi.fn<ArtifactObjectReader['log']>(),
	} satisfies ArtifactObjectReader
	return {
		objects,
		entries,
		treeHash: (path: string) => byPath.get(path)!.hash,
		collect: (sourceRoot = '/') =>
			collectArtifactPublishFiles({ objects, commit, sourceRoot }),
	}
}

test('walks past thousands of tracked assets without fetching them, including before the ignore file', async () => {
	const png = Uint8Array.from([137, 80, 78, 71, 0, 255])
	const { objects, collect, treeHash } = fixture([
		...Array.from({ length: 2200 }, (_, i) => ({
			path: `media/${i}.png`,
			size: 15 * 1024 * 1024,
		})),
		{ path: 'media/hidden.d.ts', size: 200 },
		{
			path: '.kodyignore',
			data: 'media/*\n!media/keep.png\npackage.json\n.kodyignore\n',
		},
		{ path: 'package.json', data: '{}' },
		{ path: 'media/keep.png', data: png },
		{ path: 'src/run.sh', type: 'exec', data: 'echo hi' },
		{ path: '__proto__', data: 'ordinary file' },
		{ path: 'vendor', type: 'gitlink' },
	])
	const { files, ignoredPaths } = await collect()
	expect(Object.keys(files)).toEqual([
		'.kodyignore',
		'media/keep.png',
		'package.json',
		'src/run.sh',
		'__proto__',
	])
	expect(
		snapshotStringToBytes(files['media/keep.png']!, 'media/keep.png'),
	).toEqual(png)
	expect(ignoredPaths).toEqual(['media/hidden.d.ts'])
	expect(objects.readBlob).toHaveBeenCalledTimes(5)
	expect(objects.readTree.mock.calls).toEqual([
		[commit.treeHash],
		[commit.treeHash],
		[treeHash('media')],
		[treeHash('src')],
	])
	expect(objects.readFile).not.toHaveBeenCalled()
})

test('a large ignored declaration tree only contributes bounded diagnostic hints', async () => {
	const { objects, collect } = fixture([
		{ path: '.kodyignore', data: 'generated/\n' },
		...Array.from({ length: 2500 }, (_, i) => ({
			path: `generated/${i}.d.ts`,
			size: 1,
		})),
		{ path: 'package.json', data: '{}' },
	])
	const { files, ignoredPaths } = await collect()
	expect(ignoredPaths).toHaveLength(ignoredDeclarationDetailLimit + 1)
	expect(ignoredPaths[0]).toBe('generated/0.d.ts')
	expect(Object.keys(files)).toEqual(['.kodyignore', 'package.json'])
	expect(objects.readBlob).toHaveBeenCalledTimes(2)
})

test('uses only the nested root ignore file, preserving other paths and resolving links in the pinned tree', async () => {
	const { collect } = fixture([
		{ path: '.kodyignore', data: '**' },
		{ path: 'art/banner.png', data: 'outside' },
		{ path: 'app/.kodyignore', data: 'art/\n' },
		{ path: 'app/package.json', data: '{}' },
		{ path: 'app/art', type: 'tree' },
		{ path: 'app/art/types.d.mts', size: 300 },
		{ path: 'app/art/index.ts', data: 'export default 5' },
		{ path: 'app/art/missing', type: 'symlink' },
		{ path: 'app/src/link.ts', type: 'symlink', data: '../art/index.ts' },
	])
	await expect(collect('/app/')).resolves.toEqual({
		files: {
			'.kodyignore': '**',
			'app/.kodyignore': 'art/\n',
			'art/banner.png': 'outside',
			'app/package.json': '{}',
			'app/src/link.ts': 'export default 5',
		},
		ignoredPaths: ['art/types.d.mts'],
	})
})

test('expands intermediate links before .. and reads only the real target under a retained name', async () => {
	const { collect, objects } = fixture([
		{ path: '.kodyignore', data: 'art/\n' },
		{ path: 'index.ts', type: 'symlink', data: 'art/link/../value.ts' },
		{ path: 'art', type: 'tree' },
		{ path: 'art/link', type: 'symlink', data: 'sub/deeper' },
		{ path: 'art/sub', type: 'tree' },
		{ path: 'art/sub/deeper', type: 'tree' },
		// Lexical normalization would choose this unavailable decoy.
		{ path: 'art/value.ts', size: maxRepoSourceFileBytes + 1 },
		{ path: 'art/sub/value.ts', data: 'export default 1' },
	])
	expect((await collect()).files).toEqual({
		'.kodyignore': 'art/\n',
		'index.ts': 'export default 1',
	})
	expect(objects.readBlob).toHaveBeenCalledTimes(4)
})

test('rejects an invalid UTF-8 symlink as a caller error without following a replacement character', async () => {
	const { collect } = fixture([
		{ path: 'alias', type: 'symlink', data: Uint8Array.of(0xff) },
		{ path: '\ufffd', data: 'decoy' },
	])
	const result = collect()
	await expect(result).rejects.toBeInstanceOf(McpCallerError)
	await expect(result).rejects.toThrow(/alias.*not valid UTF-8/)
})

test('reuses pinned metadata when a link traverses the same directory hundreds of times', async () => {
	const { collect, objects } = fixture([
		{ path: '.kodyignore', data: 'ignored*/\n' },
		...Array.from({ length: 1020 }, (_, index) => ({
			path: 'ignored' + index,
			type: 'tree' as const,
		})),
		{ path: 'alias', type: 'symlink', data: 'zz/../'.repeat(600) + 'value.ts' },
		{ path: 'zz', type: 'tree' },
		{ path: 'value.ts', data: 'export default 1' },
	])
	expect((await collect()).files.alias).toBe('export default 1')
	expect(
		objects.readTree.mock.calls.filter(([hash]) => hash === commit.treeHash)
			.length,
	).toBeLessThanOrEqual(5)
})

test('shares directory reads across hundreds of different link targets', async () => {
	const { collect, objects } = fixture([
		{ path: '.kodyignore', data: 'ignored-*\n' },
		...Array.from({ length: 2000 }, (_, i) => ({ path: 'ignored-art-' + i })),
		...Array.from({ length: 900 }, (_, i) => ({
			path: 'ignored-value-' + i,
			data: 'target ' + i,
		})),
		...Array.from({ length: 900 }, (_, i) => ({
			path: 'alias-' + i,
			type: 'symlink' as const,
			data: 'ignored-value-' + (899 - i),
		})),
	])
	const { files } = await collect()
	expect(Object.keys(files)).toHaveLength(901)
	expect(files['alias-0']).toBe('target 899')
	expect(files['alias-899']).toBe('target 0')
	expect(objects.readTree.mock.calls.length).toBeLessThanOrEqual(17)
	expect(objects.readBlob).toHaveBeenCalledTimes(1801)
})

test('bounds symlink reads even without a size in the tree listing', async () => {
	const { collect, entries } = fixture([
		{ path: 'loop', type: 'symlink', data: 'x'.repeat(4097) },
	])
	delete entries[0]!.size
	await expect(collect()).rejects.toThrow(/excessively long/)
})

test.each([
	['/etc/file', 'outside'],
	['../outside', 'outside'],
	['./missing', 'missing'],
	['missing/../file', 'missing'],
	['file/../file', 'not a directory'],
	['file/', 'not a directory'],
	['file\0', 'invalid'],
	['dir', 'directory'],
	['loop', 'circular'],
])('rejects a tracked link to %s', async (target, reason) => {
	const { collect } = fixture([
		{ path: 'loop', type: 'symlink', data: target },
		{ path: 'dir', type: 'tree' },
		{ path: 'file', data: 'present' },
	])
	await expect(collect()).rejects.toThrow(reason)
})

test('rejects large included blobs from metadata without inflating them', async () => {
	const { objects, collect } = fixture([
		{ path: 'art.png', size: maxRepoSourceFileBytes + 1 },
	])
	await expect(collect()).rejects.toThrow(
		/art.png.*per-file limit.*\.kodyignore/,
	)
	expect(objects.readBlob).not.toHaveBeenCalled()
})

test('preflights totals, file counts and unknown sizes against the same source policy as checks', async () => {
	const half = repoChecksSourceMaxTotalBytes / 2
	const large = fixture([
		{ path: 'a', size: half },
		{ path: 'b', size: half + 1 },
	])
	large.objects.readBlob.mockResolvedValue(new Blob([new Uint8Array(half)]))
	await expect(large.collect()).rejects.toThrow(/15 MiB/)
	expect(large.objects.readBlob).toHaveBeenCalledTimes(1)
	const many = fixture(
		Array.from({ length: repoChecksSourceMaxFiles + 1 }, (_, i) => ({
			path: String(i),
			data: '',
		})),
	)
	await expect(many.collect()).rejects.toThrow(/2000-file/)
	const unknown = fixture([{ path: 'unknown' }])
	unknown.objects.readBlob.mockResolvedValue(
		new Blob([new Uint8Array(maxRepoSourceFileBytes + 1)]),
	)
	await expect(unknown.collect()).rejects.toBeInstanceOf(McpCallerError)
})

test('keeps at most six small reads in flight and large or unsized blobs alone', async () => {
	const big = new Uint8Array(1024 * 1024 + 1)
	const { objects, collect, entries } = fixture([
		...Array.from({ length: 13 }, (_, i) => ({ path: String(i), data: 'x' })),
		{ path: 'big.png', data: big },
		{ path: 'unknown', data: 'x' },
		{ path: 'last', data: 'x' },
	])
	delete entries[14]!.size
	let peak = 0,
		active = 0
	const original = objects.readBlob.getMockImplementation()!
	objects.readBlob.mockImplementation(async (hash) => {
		const item = entries.find((entry) => entry.hash === hash)!
		peak = Math.max(peak, ++active)
		const blob = await original(hash)
		if (!item.size || item.size > 1024 * 1024) expect(active).toBe(1)
		active--
		return blob
	})
	await collect()
	expect(peak).toBe(6)
})

test('walks a nested directory by hash and recurses only into trees', async () => {
	const { objects, treeHash } = fixture([
		{ path: 'packages/demo/a.ts', data: 'a' },
		{ path: 'packages/demo/nested/b.ts', data: 'b' },
		{ path: 'packages/demo/vendor', type: 'gitlink' },
		{ path: 'packages/demo/.git/config', data: 'ignored' },
	])
	const directory = 'packages/demo'
	const directoryReads = [
		commit.treeHash,
		treeHash('packages'),
		treeHash(directory),
	]
	const immediate = ['a.ts', 'nested', 'vendor']
	const paths = async (recursive: boolean) => {
		const result = []
		for await (const entry of artifactTreeEntries(objects, commit, {
			directory,
			recursive,
		}))
			result.push(entry.path)
		return result
	}
	expect(await paths(false)).toEqual(
		immediate.map((name) => directory + '/' + name),
	)
	expect(objects.readTree.mock.calls.flat()).toEqual(directoryReads)
	objects.readTree.mockClear()
	expect(await paths(true)).toEqual(
		['a.ts', 'nested', 'nested/b.ts', 'vendor'].map(
			(name) => directory + '/' + name,
		),
	)
	expect(objects.readTree.mock.calls.flat()).toEqual([
		...directoryReads,
		treeHash(directory + '/nested'),
	])
})

test('walks beyond the old listing depth but fails closed at the traversal limit', async () => {
	const directory = Array(65).fill('x').join('/')
	const { collect } = fixture([{ path: directory + '/a.ts', data: 'deep' }])
	expect((await collect()).files).toEqual({ [directory + '/a.ts']: 'deep' })

	const tooDeep = Array(257).fill('x').join('/')
	await expect(
		fixture([{ path: tooDeep + '/a.ts', data: 'deep' }]).collect(),
	).rejects.toThrow('traversal depth limit')
})

test('fails closed on missing or truncated blobs', async () => {
	const { objects, collect } = fixture([{ path: 'missing.ts', size: 5 }])
	objects.readBlob
		.mockResolvedValueOnce(null)
		.mockResolvedValueOnce(new Blob(['bad']))
	await expect(collect()).rejects.toThrow(/inconsistent Git blob/)
	await expect(collect()).rejects.toThrow(/inconsistent Git blob/)
})

test.each(['root', 'child'] as const)(
	'retries a known %s tree by the same hash',
	async (tree) => {
		const { objects, collect, treeHash } = fixture([
			{ path: 'nested/a.ts', data: 'a' },
		])
		const hash = tree === 'root' ? commit.treeHash : treeHash('nested')
		const readTree = objects.readTree.getMockImplementation()!
		let failed = false
		objects.readTree.mockImplementation(async (requested) => {
			if (requested === hash && !failed) {
				failed = true
				return null
			}
			return readTree(requested)
		})
		expect((await collect()).files).toEqual({ 'nested/a.ts': 'a' })
		const calls = objects.readTree.mock.calls.flat()
		expect(calls[calls.indexOf(hash) + 1]).toBe(hash)
		expect(calls.filter((requested) => requested === hash)).toHaveLength(
			tree === 'root' ? 3 : 2,
		)
		expect(objects.readBlob).toHaveBeenCalledTimes(1)
	},
)

test('exhausts missing tree retries with only safe diagnostics', async () => {
	const directory = 'example/nested'
	const { objects, treeHash } = fixture([
		{ path: directory + '/a.ts', data: 'a' },
	])
	const hash = treeHash(directory)
	const readTree = objects.readTree.getMockImplementation()!
	objects.readTree.mockImplementation(async (requested) =>
		requested === hash ? null : readTree(requested),
	)
	const listing = artifactTreeEntries(objects, commit, {
		directory,
		recursive: true,
	})
	await expect(listing.next()).rejects.toThrow(
		new Error(
			'Artifacts returned an incomplete or inconsistent Git tree. reason=missing_page recursive=true depth=2 continuation=false',
		),
	)
	expect(objects.readTree.mock.calls.flat()).toEqual([
		commit.treeHash,
		treeHash('example'),
		hash,
		hash,
		hash,
	])
})

test.each(['absent', 'file'])(
	'returns empty without retrying a nested directory segment that is %s',
	async (segment) => {
		const { objects, treeHash } = fixture([
			{ path: 'example/file', data: 'file' },
		])
		const listing = artifactTreeEntries(objects, commit, {
			directory: 'example/' + segment + '/nested',
		})
		await expect(listing.next()).resolves.toMatchObject({ done: true })
		expect(objects.readTree.mock.calls.flat()).toEqual([
			commit.treeHash,
			treeHash('example'),
		])
	},
)

test('rejects invalid immediate entry names without retrying', async () => {
	const { objects } = fixture([{ path: 'a.ts', data: 'a' }])
	objects.readTree.mockResolvedValue([
		{ name: 'invalid/name', type: 'blob', mode: '100644', hash: 'file' },
	])
	await expect(artifactTreeEntries(objects, commit).next()).rejects.toThrow(
		'invalid tree metadata',
	)
	expect(objects.readTree).toHaveBeenCalledExactlyOnceWith(commit.treeHash)
})

test('pins the exact commit and walks every merge parent across partial first-parent log pages', async () => {
	const { objects } = fixture([])
	await expect(readPinnedArtifactCommit(objects, 'main')).rejects.toThrow(
		'requested commit',
	)
	objects.readCommit.mockResolvedValueOnce(null)
	await expect(readPinnedArtifactCommit(objects, commit.hash)).rejects.toThrow(
		'requested commit',
	)
	await expect(readPinnedArtifactCommit(objects, commit.hash)).resolves.toEqual(
		commit,
	)
	const history = [
		metadata('a', 'b', 'c'),
		metadata('b', 'root'),
		metadata('c', 'side'),
		metadata('side', 'root'),
		metadata('root'),
	]
	objects.log.mockImplementation(async (options) =>
		history.filter((e) => e.hash === options?.ref),
	)
	const head = metadata('head', 'a')
	await expect(isArtifactAncestor(objects, head, 'side')).resolves.toBe(true)
	await expect(isArtifactAncestor(objects, head, 'other')).resolves.toBe(false)
	await expect(
		isArtifactAncestor(objects, metadata('head', 'lost'), 'other'),
	).rejects.toThrow('resolve a parent')
	expect(objects.readBlob).not.toHaveBeenCalled()
})

test('resolves default and explicit branch tips, including a missing exact match and a long UTF-8 name', async () => {
	const { objects } = fixture([])
	const head = { target: 'refs/heads/main', hash: 'main-tip' }
	objects.listRefs.mockResolvedValue({
		head,
		refs: [{ name: 'refs/heads/dev-next', hash: 'next-tip' }],
	})
	await expect(readArtifactBranchHead(objects)).resolves.toBe('main-tip')
	await expect(readArtifactBranchHead(objects, 'dev')).resolves.toBeNull()
	const branch = '🍒'.repeat(70)
	objects.listRefs
		.mockResolvedValueOnce({ head, refs: [], cursor: 'page' })
		.mockResolvedValueOnce({
			head,
			refs: [{ name: 'refs/heads/' + branch, hash: 'match' }],
		})
	await expect(readArtifactBranchHead(objects, branch)).resolves.toBe('match')
})
