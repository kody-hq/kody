import { QueryClient, QueryObserver } from '@tanstack/react-query'
import type * as ReactQuery from '@tanstack/react-query'
import type * as ReactRouter from '@tanstack/react-router'
import type * as React from 'react'
import { expect, test, vi } from 'vitest'
import {
	filesAccessResources,
	filesDocumentQuery,
	filesPageFreshMs,
	filesPageResources,
	filesPageQuery,
	withLatestFileMetadata,
} from './files-query.ts'
import { usePageInvalidation } from './page-invalidation.ts'
import { loadPageQuery } from './page-query.ts'

const mocks = vi.hoisted(() => ({
	client: undefined as QueryClient | undefined,
	invalidateRoute: vi.fn(),
	list: vi.fn(async (_org: string) => ['before']),
	preview: vi.fn(async (_org: string) => 'before'),
}))

vi.mock('react', async (original) => ({
	...(await original<typeof React>()),
	useCallback: (callback: unknown) => callback,
}))
vi.mock('@tanstack/react-query', async (original) => ({
	...(await original<typeof ReactQuery>()),
	useQueryClient: () => mocks.client,
}))
vi.mock('@tanstack/react-router', async (original) => ({
	...(await original<typeof ReactRouter>()),
	useRouter: () => ({
		state: { matches: [] },
		invalidate: mocks.invalidateRoute,
	}),
}))
vi.mock('./use-matched-page-scope.ts', () => ({
	useMatchedPageScope: () => ({
		actorKey: 'alice',
		orgSlug: 'first',
		pageLocation: { href: '/@first/-/files' },
	}),
}))
vi.mock('./shell-query.ts', () => ({ invalidateShellQueries: vi.fn() }))
vi.mock('#start/server/files', () => ({
	loadFilesPage: async ({
		data,
	}: {
		data: { orgSlug: string; fileId?: string }
	}) => {
		const [files, selected] = await Promise.all([
			mocks.list(data.orgSlug),
			data.fileId ? mocks.preview(data.orgSlug) : null,
		])
		return { files, selected }
	},
	readFilePreview: ({ data }: { data: { orgSlug: string } }) =>
		mocks.preview(data.orgSlug),
}))

test('a Files access mutation refreshes each visible read once and only stales variants in the submitted actor and org', async () => {
	const client = new QueryClient()
	mocks.client = client
	const first = filesPageQuery('alice', { orgSlug: 'first', fileId: 'open' })
	const firstFolder = filesPageQuery('alice', { orgSlug: 'first' })
	const firstPreview = filesDocumentQuery('alice', {
		orgSlug: 'first',
		fileId: 'inline',
	})
	const second = filesPageQuery('alice', { orgSlug: 'second', fileId: 'open' })
	const secondPreview = filesDocumentQuery('alice', {
		orgSlug: 'second',
		fileId: 'inline',
	})
	const otherActor = filesPageQuery('bob', { orgSlug: 'first', fileId: 'open' })
	const page = await client.fetchQuery(first)
	await Promise.all([
		client.fetchQuery(firstFolder),
		client.fetchQuery(firstPreview),
		client.fetchQuery(second),
		client.fetchQuery(secondPreview),
		client.fetchQuery(otherActor),
	])
	const subscriptions = [
		new QueryObserver(client, { ...first, refetchOnMount: false }).subscribe(
			() => {},
		),
		new QueryObserver(client, {
			...firstPreview,
			refetchOnMount: false,
		}).subscribe(() => {}),
	]
	mocks.list.mockClear()
	mocks.preview.mockClear()
	try {
		const refreshAfterMutation = usePageInvalidation(filesAccessResources)
		const revokeAccess = async () => {
			mocks.list.mockResolvedValue(['after'])
			mocks.preview.mockResolvedValue('after')
		}
		await revokeAccess()
		await refreshAfterMutation()

		expect(mocks.list.mock.calls).toEqual([['first']])
		expect(mocks.preview.mock.calls).toEqual([['first'], ['first']])
		expect(mocks.invalidateRoute).not.toHaveBeenCalled()
		expect(client.getQueryData(first.queryKey)).not.toEqual(page)
		expect(client.getQueryData(firstPreview.queryKey)).toBe('after')
		expect(client.getQueryState(firstFolder.queryKey)?.isInvalidated).toBe(true)
		for (const { queryKey } of [second, secondPreview, otherActor])
			expect(client.getQueryState(queryKey)?.isInvalidated).toBe(false)
	} finally {
		for (const unsubscribe of subscriptions) unsubscribe()
		client.clear()
	}
})

test('navigating into Trash after a mutation replaces an uncached pre-mutation preload', async () => {
	const client = new QueryClient()
	mocks.client = client
	const trash = filesPageQuery('alice', {
		orgSlug: 'first',
		includeTrash: true,
	})
	let release!: (files: Array<string>) => void
	mocks.list.mockImplementationOnce(
		() =>
			new Promise<Array<string>>((resolve) => {
				release = resolve
			}),
	)
	const preload = loadPageQuery(client, trash, true)
	const invalidate = usePageInvalidation(filesPageResources, {
		refetchType: 'none',
		restartPendingReads: true,
	})
	try {
		await invalidate()
		mocks.list.mockResolvedValueOnce(['newly trashed'])
		const navigation = loadPageQuery(client, trash, false)
		release([])
		await Promise.all([preload, navigation])
		expect(client.getQueryData(trash.queryKey)).toMatchObject({
			files: ['newly trashed'],
		})
	} finally {
		client.clear()
	}
})

test('a Files mutation does not reject an uncached navigation already loading', async () => {
	const client = new QueryClient()
	mocks.client = client
	const folder = filesPageQuery('alice', { orgSlug: 'first', fileId: 'folder' })
	let reject!: (error: Error) => void
	mocks.list.mockImplementationOnce(
		() =>
			new Promise<Array<string>>((_, fail) => {
				reject = fail
			}),
	)
	const navigation = loadPageQuery(client, folder, false)
	const invalidate = usePageInvalidation(filesPageResources, {
		refetchType: 'none',
		restartPendingReads: true,
	})
	try {
		const settled = expect(navigation).resolves.toBeDefined()
		await invalidate()
		mocks.list.mockResolvedValueOnce(['after mutation'])
		reject(new Error('The pre-mutation read failed'))
		await settled
		expect(client.getQueryData(folder.queryKey)).toMatchObject({
			files: ['after mutation'],
		})
	} finally {
		client.clear()
	}
})

test('opening a file reads the page once across hover, press and click', async () => {
	vi.useFakeTimers()
	const client = new QueryClient()
	mocks.client = client
	const file = filesPageQuery('alice', { orgSlug: 'first', fileId: 'open' })
	const settle = () => vi.advanceTimersByTimeAsync(0)
	mocks.list.mockReset().mockResolvedValue(['listed'])
	mocks.preview.mockReset().mockResolvedValue('content')
	try {
		const hover = await loadPageQuery(client, file, true)
		await vi.advanceTimersByTimeAsync(300)
		const press = await loadPageQuery(client, file, true)
		await vi.advanceTimersByTimeAsync(100)
		const click = await loadPageQuery(client, file, false)
		await settle()

		expect(mocks.list).toHaveBeenCalledTimes(1)
		expect(mocks.preview).toHaveBeenCalledTimes(1)
		expect(press).toEqual(hover)
		expect(click).toEqual(hover)
		expect(client.getQueryData(file.queryKey)).toEqual({
			files: ['listed'],
			selected: 'content',
		})

		// A write still replaces the read at once.
		mocks.list.mockResolvedValue(['after write'])
		await usePageInvalidation(filesPageResources, {
			refetchType: 'none',
			restartPendingReads: true,
		})()
		await loadPageQuery(client, file, false)
		await settle()
		expect(mocks.list).toHaveBeenCalledTimes(2)
		expect(client.getQueryData(file.queryKey)).toMatchObject({
			files: ['after write'],
		})

		// So does a visit after the window.
		mocks.list.mockResolvedValue(['later'])
		await vi.advanceTimersByTimeAsync(filesPageFreshMs)
		await loadPageQuery(client, file, false)
		await settle()
		expect(mocks.list).toHaveBeenCalledTimes(3)
		expect(client.getQueryData(file.queryKey)).toMatchObject({
			files: ['later'],
		})
	} finally {
		client.clear()
		vi.useRealTimers()
		mocks.list.mockReset().mockImplementation(async () => ['before'])
		mocks.preview.mockReset().mockImplementation(async () => 'before')
	}
})

test('inline preview actions use the renamed file metadata without re-reading content', () => {
	const preview = {
		id: 'file',
		name: 'before.md',
		metadataVersion: 1,
		mediaType: 'text/markdown',
		revisionId: 'revision',
		revisions: [],
		createdAt: '2026-12-12',
		updatedAt: '2026-12-12',
		content: '# Existing preview',
	}
	const { content: _, ...metadata } = preview
	const renamed = {
		...metadata,
		name: 'after.md',
		metadataVersion: 2,
		updatedAt: '2026-12-13',
	}
	const query = (file: typeof metadata) =>
		filesDocumentQuery('alice', {
			orgSlug: 'first',
			fileId: file.id,
			version: file.revisionId,
		}).queryKey
	expect(query(renamed)).toEqual(query(metadata))
	expect(withLatestFileMetadata(preview, renamed)).toEqual({
		...preview,
		...renamed,
	})
	expect(withLatestFileMetadata(preview, { ...renamed, id: 'next' })).toBe(
		preview,
	)
	expect(
		withLatestFileMetadata({ ...preview, ...renamed }, metadata),
	).toMatchObject(renamed)
})
