import { InMemoryFs } from '@cloudflare/shell'
import rawGit from 'isomorphic-git'
import { expect, test } from 'vitest'
import { removeGitIndexEntries } from './git-index-file.ts'
import { createIsomorphicGitFs } from './isomorphic-git-fs.ts'

const dir = '/repo'
const indexPath = `${dir}/.git/index`

type RawFs = Parameters<typeof rawGit.init>[0]['fs']

/** A small seeded generator (mulberry32), so every run sees the same cases. */
function seededRandom(seed: number) {
	let state = seed
	return () => {
		state = (state + 0x6d2b79f5) | 0
		let value = Math.imul(state ^ (state >>> 15), 1 | state)
		value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
		return ((value ^ (value >>> 14)) >>> 0) / 4294967296
	}
}

const nameParts = ['a', 'b', 'src', 'ünï', 'with space', 'x'.repeat(40), '😀']

function randomPaths(random: () => number, count: number) {
	const paths = new Set<string>()
	while (paths.size < count) {
		const depth = 1 + Math.floor(random() * 3)
		const parts = Array.from(
			{ length: depth },
			() => nameParts[Math.floor(random() * nameParts.length)]!,
		)
		// A numbered leaf keeps a file from sharing a name with a directory.
		paths.add(`${parts.join('/')}/f${Math.floor(random() * 50)}.txt`)
	}
	return [...paths]
}

async function createIndexedRepo(paths: Array<string>) {
	const fileSystem = new InMemoryFs()
	await fileSystem.mkdir(dir, { recursive: true })
	const fs = createIsomorphicGitFs(fileSystem) as RawFs
	await rawGit.init({ fs, dir })
	for (const path of paths) {
		const full = `${dir}/${path}`
		await fileSystem.mkdir(full.slice(0, full.lastIndexOf('/')), {
			recursive: true,
		})
		await fileSystem.writeFile(full, `content of ${path}\n`)
	}
	if (paths.length > 0) await rawGit.add({ fs, dir, filepath: paths })
	return { fileSystem, fs }
}

test('removing index entries gives the same bytes as git.remove for 150 random change sets', async () => {
	const random = seededRandom(20261225)
	let removedInTotal = 0
	for (let round = 0; round < 150; round += 1) {
		const paths = randomPaths(random, 1 + Math.floor(random() * 40))
		const { fileSystem, fs } = await createIndexedRepo(paths)
		const before = await fileSystem.readFileBytes(indexPath)
		// From none of the paths to all of them.
		const share = random()
		const gone = paths.filter(() => random() < share)
		// A path with no entry is skipped.
		const actual = await removeGitIndexEntries(
			before,
			new Set([...gone, 'not/staged.txt']),
		)

		for (const filepath of gone) await rawGit.remove({ fs, dir, filepath })
		const expected = await fileSystem.readFileBytes(indexPath)
		expect(Buffer.from(actual!).toString('hex')).toBe(
			Buffer.from(expected).toString('hex'),
		)
		removedInTotal += gone.length
	}
	expect(removedInTotal).toBeGreaterThan(1_000)
})

test('removing index entries leaves an index it does not fully understand alone', async () => {
	const { fileSystem } = await createIndexedRepo(['a.txt', 'dir/b.txt'])
	const index = await fileSystem.readFileBytes(indexPath)
	const gone = new Set(['a.txt'])
	const body = index.subarray(0, -20)
	const withChecksum = async (bytes: Uint8Array) => {
		const sum = await crypto.subtle.digest(
			'SHA-1',
			bytes as Uint8Array<ArrayBuffer>,
		)
		return new Uint8Array([...bytes, ...new Uint8Array(sum)])
	}

	expect(await removeGitIndexEntries(index, gone)).not.toBeNull()
	// Nothing to remove: the same bytes come back.
	expect(await removeGitIndexEntries(index, new Set(['dir']))).toBe(index)

	const versionThree = body.slice()
	versionThree[7] = 3
	const extension = new Uint8Array([...body, ...Buffer.from('TREE\0\0\0\0')])
	const extendedFlags = body.slice()
	extendedFlags[12 + 60] = extendedFlags[12 + 60]! | 0x40
	const wrongCount = body.slice()
	wrongCount[11] = 3
	const badChecksum = index.slice()
	badChecksum[badChecksum.length - 1] = badChecksum.at(-1)! ^ 1
	const unsupported = [
		await withChecksum(versionThree),
		await withChecksum(extension),
		await withChecksum(extendedFlags),
		await withChecksum(wrongCount),
		await withChecksum(body.subarray(0, -8)),
		badChecksum,
		index.subarray(0, 30),
		new Uint8Array(),
	]
	for (const bytes of unsupported) {
		expect(await removeGitIndexEntries(bytes, gone)).toBeNull()
	}
})
