import { expect, test, vi } from 'vitest'
import {
	commitsAfter,
	listArtifactCommitsAfter,
} from './artifact-commit-log.ts'

const resolveExistingArtifactSourceRepo = vi.hoisted(() => vi.fn())
vi.mock('./artifacts.ts', () => ({ resolveExistingArtifactSourceRepo }))

function entry(oid: string, message: string, ...parent: Array<string>) {
	return {
		oid,
		commit: { message, parent, author: { timestamp: 1_700_000_000 } },
	}
}

test('commitsAfter stops at the published commit, newest first', () => {
	const log = [
		entry('c'.repeat(40), 'Third\n\nbody', 'b'.repeat(40)),
		entry('b'.repeat(40), 'Second', 'a'.repeat(40)),
		entry('a'.repeat(40), 'First'),
	]
	expect(commitsAfter(log, 'B'.repeat(40), 20)).toEqual({
		truncated: false,
		commits: [
			{
				commit: 'c'.repeat(40),
				subject: 'Third',
				authoredAt: '2023-11-14T22:13:20.000Z',
			},
		],
	})
	expect(commitsAfter(log, null, 20)?.commits).toHaveLength(3)
})

test('commitsAfter flags truncation when more commits wait than the limit', () => {
	const log = [
		entry('c'.repeat(40), 'Third', 'b'.repeat(40)),
		entry('b'.repeat(40), 'Second', 'a'.repeat(40)),
		entry('a'.repeat(40), 'First'),
	]
	const result = commitsAfter(log, 'a'.repeat(40), 1)
	expect(result?.truncated).toBe(true)
	expect(result?.commits.map((c) => c.subject)).toEqual(['Third'])
	expect(commitsAfter(log, 'a'.repeat(40), 2)).toMatchObject({
		truncated: false,
	})
})

test('commitsAfter returns null when head history never reaches the published commit', () => {
	const log = [entry('c'.repeat(40), 'third'), entry('a'.repeat(40), 'first')]
	expect(commitsAfter(log, 'f'.repeat(40), 20)).toBeNull()
})

test('an older merged branch is unpublished, but ancestors of either published parent are excluded', () => {
	const graphEntry = (oid: string, ...parent: Array<string>) => {
		return entry(oid, oid, ...parent)
	}
	const log = [
		graphEntry('head', 'new', 'side'),
		graphEntry('new', 'published'),
		graphEntry('published', 'base', 'other'),
		graphEntry('base', 'root'),
		graphEntry('side', 'root'),
		graphEntry('other', 'root'),
		graphEntry('root'),
	]
	expect(
		commitsAfter(log, 'published', 3)?.commits.map((c) => c.commit),
	).toEqual(['head', 'new', 'side'])
	expect(commitsAfter(log, 'published', 2)?.truncated).toBe(true)
})

test('the unpublished commit picker reads metadata across merges without fetching packs', async () => {
	const head = 'a'.repeat(40)
	const first = 'b'.repeat(40)
	const side = 'c'.repeat(40)
	const published = 'd'.repeat(40)
	const summary = (
		hash: string,
		committedAt: number,
		...parents: Array<string>
	) => ({
		hash,
		committedAt,
		authoredAt: 1_700_000_000,
		parents,
		message: hash[0] + '\n\nbody',
	})
	const log = vi.fn(async () => [
		summary(head, 4, first, side),
		summary(first, 2, published),
		summary(published, 1),
	])
	const readCommit = vi.fn(async (oid: string) => {
		expect(oid).toBe(side)
		return summary(side, 3, published)
	})
	const dispose = vi.fn()
	const createToken = vi.fn()
	resolveExistingArtifactSourceRepo.mockResolvedValue({
		objects: { log, readCommit, [Symbol.dispose]: dispose },
		createToken,
	})
	const query = {
		env: {} as Env,
		repoId: 'repo-1',
		head,
		after: published,
		limit: 20,
	}
	const result = await listArtifactCommitsAfter(query)
	expect(result?.commits.map((item) => item.commit)).toEqual([
		head,
		side,
		first,
	])
	expect(result?.commits[1]).toMatchObject({
		subject: 'c',
		authoredAt: '2023-11-14T22:13:20.000Z',
	})
	expect(result?.truncated).toBe(false)
	expect(log).toHaveBeenCalledWith({ ref: head, limit: 21 })
	expect(readCommit).toHaveBeenCalledExactlyOnceWith(side)
	expect(createToken).not.toHaveBeenCalled()
	expect(dispose).toHaveBeenCalledOnce()
	expect(
		(await listArtifactCommitsAfter({ ...query, after: side }))?.commits.map(
			(item) => item.commit,
		),
	).toEqual([head, first])
	// Sorting by time visits published before the older, still pending side.
	readCommit.mockResolvedValueOnce(summary(side, 0, published))
	expect(
		(await listArtifactCommitsAfter(query))?.commits.map((c) => c.commit),
	).toEqual([head, first, side])
	expect(
		(await listArtifactCommitsAfter({ ...query, limit: 1 }))?.truncated,
	).toBe(true)
	log.mockResolvedValueOnce([])
	await expect(listArtifactCommitsAfter(query)).rejects.toThrow(
		'resolve the requested head',
	)
})

test('a shared ancestor reached through a published merge is not a pending change', async () => {
	const head = 'a'.repeat(40)
	const published = 'b'.repeat(40)
	const main = 'c'.repeat(40)
	const side = 'd'.repeat(40)
	const previous = 'e'.repeat(40)
	const common = 'f'.repeat(40)
	const entryFor = (
		hash: string,
		committedAt: number,
		...parents: Array<string>
	) => ({
		hash,
		parents,
		committedAt,
		authoredAt: committedAt,
		message: hash,
	})
	// The published second parent is outside the first-parent page.
	const log = vi.fn(async () => [
		entryFor(head, 6, published, side),
		entryFor(published, 5, main, previous),
		entryFor(main, 4),
	])
	const readCommit = vi.fn(async (oid: string) => {
		if (oid === side) return entryFor(side, 3, common)
		if (oid === previous) return entryFor(previous, 2, common)
		if (oid === common) return entryFor(common, 1)
		throw new Error('Unexpected history read.')
	})
	resolveExistingArtifactSourceRepo.mockResolvedValue({
		objects: { log, readCommit, [Symbol.dispose]() {} },
	})
	const result = await listArtifactCommitsAfter({
		env: {} as Env,
		repoId: 'repo-1',
		head,
		after: published,
		limit: 20,
	})
	expect(result?.commits.map((item) => item.commit)).toEqual([head, side])
	expect(readCommit).toHaveBeenCalledWith(previous)
})
