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
	expect(commitsAfter(log, 'f'.repeat(40), 1)).toBeNull()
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

function mockArtifactHistory(entries: Array<ReturnType<typeof historyEntry>>) {
	const commits = new Map(entries.map((entry) => [entry.hash, entry]))
	const log = vi.fn(async ({ ref, limit }: { ref: string; limit: number }) => {
		const result: Array<ReturnType<typeof historyEntry>> = []
		let current = commits.get(ref)
		while (current && result.length < limit) {
			result.push(current)
			current = commits.get(current.parents[0] ?? '')
		}
		return result
	})
	const readCommit = vi.fn(async (oid: string) => commits.get(oid))
	resolveExistingArtifactSourceRepo.mockResolvedValue({
		objects: { log, readCommit, [Symbol.dispose]() {} },
	})
	return { log, readCommit }
}

function historyEntry(
	hash: string,
	committedAt: number,
	...parents: Array<string>
) {
	return { hash, parents, committedAt, authoredAt: committedAt, message: hash }
}

test('a shared ancestor of a published merge does not consume a slot ahead of older pending work', async () => {
	const head = 'a'.repeat(40)
	const published = 'b'.repeat(40)
	const main = 'c'.repeat(40)
	const side = 'd'.repeat(40)
	const previous = 'e'.repeat(40)
	const common = 'f'.repeat(40)
	const older = '1'.repeat(40)
	// The published second parent is outside the first-parent page. Its
	// ancestor would take the last slot before the older pending branch.
	const { log, readCommit } = mockArtifactHistory([
		historyEntry(head, 7, published, side, older),
		historyEntry(published, 6, main, previous),
		historyEntry(main, 5),
		historyEntry(side, 4, common),
		historyEntry(previous, 3, common),
		historyEntry(common, 2),
		historyEntry(older, 1, published),
	])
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
		older,
	])
	expect(result?.truncated).toBe(false)
	expect([
		...log.mock.calls.map(([{ ref }]) => ref),
		...readCommit.mock.calls.flat(),
	]).toContain(previous)
	const limited = await listArtifactCommitsAfter({ ...query, limit: 2 })
	expect(limited?.commits.map((item) => item.commit)).toEqual([head, side])
	expect(limited?.truncated).toBe(true)
})

test('the picker pages through long history without reading a commit at a time', async () => {
	const id = (index: number) => index.toString(16).padStart(40, '0')
	const entries = Array.from({ length: 600 }, (_, index) =>
		historyEntry(id(index + 1), index, ...(index ? [id(index)] : [])),
	)
	const { log, readCommit } = mockArtifactHistory(entries)
	const result = await listArtifactCommitsAfter({
		env: {} as Env,
		repoId: 'repo-1',
		head: id(600),
		after: id(300),
		limit: 20,
	})
	expect(result?.commits.map(({ commit }) => commit)).toEqual(
		Array.from({ length: 20 }, (_, index) => id(600 - index)),
	)
	expect(result?.truncated).toBe(true)
	expect(log.mock.calls.length).toBeLessThan(10)
	expect(readCommit.mock.calls.length).toBeLessThan(3)
})

test('a force push with enough commits to fill the picker still has to reach the published commit', async () => {
	const id = (index: number) => index.toString(16).padStart(40, '0')
	const head = id(150)
	const published = id(151)
	const history = Array.from({ length: 150 }, (_, index) =>
		historyEntry(id(index + 1), index, ...(index ? [id(index)] : [])),
	)
	// Published and pending share a base, but pending no longer descends
	// from published. Changing the display limit must not change that.
	mockArtifactHistory([...history, historyEntry(published, 3, id(1))])
	const query = { env: {} as Env, repoId: 'repo-1', head, after: published }
	for (const limit of [1, 20, 200]) {
		expect(await listArtifactCommitsAfter({ ...query, limit })).toBeNull()
	}
})
