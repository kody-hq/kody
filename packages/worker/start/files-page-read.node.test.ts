import { QueryClient, QueryObserver } from '@tanstack/react-query'
import type * as ReactQuery from '@tanstack/react-query'
import type * as ReactRouter from '@tanstack/react-router'
import type * as React from 'react'
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { filesPageQuery, filesPageResources } from './files-query.ts'
import { usePageInvalidation } from './page-invalidation.ts'
import { loadPageQuery } from './page-query.ts'
import { filesPageList } from './server/files-page-list.ts'

type Listed = { id: string; name: string; trashedAt?: string }
type Input = {
	orgSlug: string
	fileId?: string
	includeTrash?: true
	knownList?: string
}

const server = vi.hoisted(() => ({
	client: undefined as QueryClient | undefined,
	/** What each workspace holds now, as the reader may see it. */
	workspaces: new Map<string, Array<Listed>>(),
	/** Every answer sent, in order. */
	answers: [] as Array<{ input: Input; bytes: number; listed: number }>,
	fail: undefined as Error | undefined,
	forgetList: false,
}))

vi.mock('react', async (original) => ({
	...(await original<typeof React>()),
	useCallback: (callback: unknown) => callback,
}))
vi.mock('@tanstack/react-query', async (original) => ({
	...(await original<typeof ReactQuery>()),
	useQueryClient: () => server.client,
}))
vi.mock('@tanstack/react-router', async (original) => ({
	...(await original<typeof ReactRouter>()),
	useRouter: () => ({ state: { matches: [] }, invalidate: vi.fn() }),
}))
vi.mock('./use-matched-page-scope.ts', () => ({
	useMatchedPageScope: () => ({
		actorKey: 'alice',
		orgSlug: 'acme',
		pageLocation: { href: '/@acme/-/files' },
	}),
}))
vi.mock('./shell-query.ts', () => ({ invalidateShellQueries: vi.fn() }))
// The server side of the read: the real list answer over a workspace the test
// can change, as another person or a write would.
vi.mock('#start/server/files', () => ({
	readFilePreview: vi.fn(),
	loadFilesPage: async ({ data }: { data: Input }) => {
		const all = server.workspaces.get(data.orgSlug) ?? []
		if (server.fail && data.fileId) throw server.fail
		const forgetList = server.forgetList
		server.forgetList = false
		const page = {
			enabled: true as const,
			orgSlug: data.orgSlug,
			selected: data.fileId ? { file: { id: data.fileId } } : null,
			...(await filesPageList(
				all.filter((file) => data.includeTrash || !file.trashedAt),
				data.knownList,
			)),
			...(forgetList && { files: [], trashed: [], listOmitted: true }),
		}
		server.answers.push({
			input: data,
			bytes: JSON.stringify(page).length,
			listed: page.files.length + page.trashed.length,
		})
		return page
	},
}))

const note = (n: number, change: Partial<Listed> = {}): Listed => ({
	id: `file-${n}`,
	name: `Note ${n}.md with a name about as long as a real one`,
	...change,
})
const large = () => Array.from({ length: 2000 }, (_, n) => note(n))
const fileQuery = (fileId?: string, actor = 'alice', orgSlug = 'acme') =>
	filesPageQuery(actor, { orgSlug, fileId })
type Page = {
	files: Array<Listed>
	trashed: Array<Listed>
	listVersion: string
}
let client: QueryClient
const cached = (query: { queryKey: ReadonlyArray<unknown> }) =>
	client.getQueryData(query.queryKey) as Page
/** What a read that names no list would get: the answer before this change. */
async function wholeAnswer(orgSlug = 'acme', includeTrash = false) {
	const all = server.workspaces.get(orgSlug) ?? []
	const { files, trashed } = await filesPageList(
		all.filter((file) => includeTrash || !file.trashedAt),
	)
	return { files, trashed }
}

beforeEach(() => {
	client = new QueryClient()
	server.client = client
	server.workspaces = new Map([['acme', large()]])
	server.answers = []
	server.fail = undefined
	server.forgetList = false
	return () => client.clear()
})

test('a run of opens and hovers downloads the file list once', async () => {
	// Land on Files, then hover and open files one after another.
	await loadPageQuery(client, fileQuery(), false)
	for (const id of ['file-1', 'file-2', 'file-3']) {
		await loadPageQuery(client, fileQuery(id), true)
		await loadPageQuery(client, fileQuery(id), false)
	}
	await loadPageQuery(client, fileQuery('file-4'), true)

	const [first, ...later] = server.answers
	expect(first).toMatchObject({ listed: 2000 })
	expect(first!.bytes).toBeGreaterThan(100_000)
	expect(later.length).toBeGreaterThanOrEqual(4)
	for (const answer of later) {
		expect(answer.listed).toBe(0)
		expect(answer.bytes).toBeLessThan(400)
	}
	expect(server.answers.filter((answer) => answer.listed > 0)).toHaveLength(1)

	// Every page still shows the whole list, and they share one copy of it.
	const list = cached(fileQuery()).files
	expect(list).toHaveLength(2000)
	for (const id of ['file-1', 'file-2', 'file-3', 'file-4']) {
		expect(cached(fileQuery(id)).files).toBe(list)
		expect(cached(fileQuery(id))).toMatchObject({
			selected: { file: { id } },
			listOmitted: false,
		})
	}
})

test.each([
	['creates a file', (all: Array<Listed>) => [...all, note(2000)]],
	[
		'renames a file',
		(all: Array<Listed>) => all.with(5, note(5, { name: 'Renamed.md' })),
	],
	['moves a file', (all: Array<Listed>) => [all[9]!, ...all.toSpliced(9, 1)]],
	['trashes a file', (all: Array<Listed>) => all.toSpliced(5, 1)],
])('when another person %s, the next open shows it', async (_, change) => {
	await loadPageQuery(client, fileQuery(), false)
	await loadPageQuery(client, fileQuery('file-1'), false)
	server.workspaces.set('acme', change(server.workspaces.get('acme')!))
	server.answers = []

	await loadPageQuery(client, fileQuery('file-2'), false)

	// The one read of the open carries the new list, as it did before.
	expect(server.answers).toHaveLength(1)
	expect(cached(fileQuery('file-2'))).toMatchObject(await wholeAnswer())
	// And the next open is back to the file alone.
	await loadPageQuery(client, fileQuery('file-3'), false)
	expect(server.answers.at(-1)).toMatchObject({ listed: 0 })
	expect(cached(fileQuery('file-3')).files).toBe(
		cached(fileQuery('file-2')).files,
	)
})

test.each([
	['creating', (all: Array<Listed>) => [...all, note(2000)]],
	[
		'renaming',
		(all: Array<Listed>) => all.with(5, note(5, { name: 'Renamed.md' })),
	],
	['moving', (all: Array<Listed>) => [all[9]!, ...all.toSpliced(9, 1)]],
	[
		'trashing',
		(all: Array<Listed>) =>
			all.with(5, note(5, { trashedAt: '2026-12-02T00:00:00.000Z' })),
	],
])(
	'after %s a file the open page shows the new list at once',
	async (_, change) => {
		const open = fileQuery('file-1')
		await loadPageQuery(client, open, false)
		const unsubscribe = new QueryObserver(client, {
			...open,
			refetchOnMount: false,
		}).subscribe(() => {})
		try {
			server.workspaces.set('acme', change(server.workspaces.get('acme')!))
			await usePageInvalidation(filesPageResources)()
			expect(cached(open)).toMatchObject(await wholeAnswer())
			expect(server.answers.at(-1)!.listed).toBeGreaterThan(0)
		} finally {
			unsubscribe()
		}
	},
)

test('restoring a file from Trash refreshes Trash and the file list', async () => {
	const trashedAt = '2026-12-02T00:00:00.000Z'
	server.workspaces.set('acme', [note(1), note(2, { trashedAt })])
	const trash = filesPageQuery('alice', { orgSlug: 'acme', includeTrash: true })
	await loadPageQuery(client, trash, false)
	expect(cached(trash)).toMatchObject({
		files: [note(1)],
		trashed: [note(2, { trashedAt })],
	})
	const unsubscribe = new QueryObserver(client, {
		...trash,
		refetchOnMount: false,
	}).subscribe(() => {})
	try {
		server.workspaces.set('acme', [note(1), note(2)])
		await usePageInvalidation(filesPageResources)()
		expect(cached(trash)).toMatchObject({
			files: [note(1), note(2)],
			trashed: [],
		})
		// The file list page was loaded before the restore and reads again.
		await loadPageQuery(client, fileQuery(), false)
		expect(cached(fileQuery())).toMatchObject({ files: [note(1), note(2)] })
	} finally {
		unsubscribe()
	}
})

test('any sequence of changes and opens shows what a whole read would', async () => {
	let seed = 7
	const random = (below: number) =>
		(seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % below
	server.workspaces.set(
		'acme',
		Array.from({ length: 40 }, (_, n) => note(n)),
	)
	await loadPageQuery(client, fileQuery(), false)
	// Each step is a visit well after the one before, so no freshness window
	// stands between a change and the read that shows it.
	vi.useFakeTimers({ toFake: ['Date'] })
	onTestFinished(() => void vi.useRealTimers())
	for (let step = 0; step < 60; step++) {
		vi.setSystemTime(Date.now() + 60_000)
		const all = server.workspaces.get('acme')!
		const at = random(all.length)
		const kind = random(5)
		if (kind === 0) all.push(note(1000 + step))
		if (kind === 1) all[at] = { ...all[at]!, name: `Renamed ${step}.md` }
		if (kind === 2 && all.length > 5) all.splice(at, 1)
		if (kind === 3)
			all[at] = { ...all[at]!, trashedAt: '2026-12-02T00:00:00.000Z' }
		// kind 4: nothing changed since the last read.
		const includeTrash = random(4) === 0
		const query = filesPageQuery('alice', {
			orgSlug: 'acme',
			fileId: includeTrash ? undefined : all[random(all.length)]!.id,
			includeTrash: includeTrash ? true : undefined,
		})
		await loadPageQuery(client, query, random(2) === 0)
		// A hover shows what is cached and reads again behind it.
		await vi.waitFor(() => expect(client.isFetching()).toBe(0))
		expect(cached(query)).toMatchObject(await wholeAnswer('acme', includeTrash))
	}
	expect(server.answers.some((answer) => answer.listed === 0)).toBe(true)
})

test.each([
	['is missing', new Error('File not found.')],
	['is in Trash', new Error('File not found.')],
	['may not be read', new Error('File access was revoked.')],
])(
	'opening a file that %s fails as before and leaves the list alone',
	async (_, failure) => {
		await loadPageQuery(client, fileQuery(), false)
		const list = cached(fileQuery()).files
		server.fail = failure
		await expect(
			loadPageQuery(client, fileQuery('file-gone'), false),
		).rejects.toBe(failure)
		expect(client.getQueryData(fileQuery('file-gone').queryKey)).toBeUndefined()
		expect(cached(fileQuery()).files).toBe(list)
		// The same link read cold, as a reload or a second tab would.
		client.clear()
		await expect(
			loadPageQuery(client, fileQuery('file-gone'), false),
		).rejects.toBe(failure)
	},
)

test('a reload or a second tab starts from the whole list', async () => {
	await loadPageQuery(client, fileQuery('file-1'), false)
	client.clear()
	server.answers = []
	await loadPageQuery(client, fileQuery('file-1'), false)
	expect(server.answers).toEqual([
		expect.objectContaining({
			input: { orgSlug: 'acme', fileId: 'file-1' },
			listed: 2000,
		}),
	])
})

test('a list is only named to the account and workspace it was loaded for', async () => {
	server.workspaces.set('other', large())
	await loadPageQuery(client, fileQuery(), false)
	server.answers = []

	await loadPageQuery(client, fileQuery('file-1', 'bob'), false)
	await loadPageQuery(client, fileQuery('file-1', 'alice', 'other'), false)
	await loadPageQuery(
		client,
		filesPageQuery('alice', { orgSlug: 'acme', includeTrash: true }),
		false,
	)

	for (const answer of server.answers) {
		expect(answer.input.knownList).toBeUndefined()
		expect(answer.listed).toBe(2000)
	}
})

test('an answer without a list that names none is read again in full', async () => {
	server.forgetList = true
	await loadPageQuery(client, fileQuery('file-1'), false)
	expect(server.answers.map((answer) => answer.listed)).toEqual([0, 2000])
	expect(cached(fileQuery('file-1')).files).toHaveLength(2000)
})
