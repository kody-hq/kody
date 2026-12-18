import { QueryClient, QueryObserver } from '@tanstack/react-query'
import type * as ReactQuery from '@tanstack/react-query'
import { notFound } from '@tanstack/react-router'
import { expect, test, vi } from 'vitest'
import { createPageQuery } from '../page-query.ts'

const mocks = vi.hoisted(() => ({
	actorKey: 'alice' as string | null,
	useQueryOptions: undefined as Record<string, unknown> | undefined,
	loadOrgRepositories: vi.fn(
		async ({
			data,
		}: {
			data: {
				slug: string
				query: string
				includeSignifierCounts?: boolean
			}
		}) => ({
			ok: true as const,
			profile: { username: data.slug },
			packages: [
				{
					kodyId: 'pkg-1',
					name: 'demo-package',
					canOpenDetail: true,
					...(data.includeSignifierCounts === false ? {} : { forkCount: 4 }),
				},
			],
		}),
	),
}))

vi.mock('@tanstack/react-query', async (original) => {
	const actual = await original<typeof ReactQuery>()
	return {
		...actual,
		useQuery: (options: Record<string, unknown>) => {
			mocks.useQueryOptions = options
			return { data: undefined }
		},
	}
})
vi.mock('../use-matched-page-scope.ts', () => ({
	useMatchedPageScope: () => ({ actorKey: mocks.actorKey }),
}))
vi.mock('#start/server/org-management', () => ({
	loadOrgRepositories: mocks.loadOrgRepositories,
}))

import {
	useWorkspacePackages,
	workspacePackagesQuery,
} from './workspace-packages.tsx'

test('workspacePackagesQuery disables signifier counts and isolates its cache key from count-bearing views', async () => {
	mocks.loadOrgRepositories.mockClear()
	const client = new QueryClient()
	const countBearingQuery = createPageQuery(
		'loadOrgRepositories',
		mocks.loadOrgRepositories,
	)
	const filesTree = workspacePackagesQuery('alice', 'team')
	const withDefaultCounts = countBearingQuery('alice', {
		slug: 'team',
		query: '',
	})
	const withExplicitCounts = countBearingQuery('alice', {
		slug: 'team',
		query: '',
		includeSignifierCounts: true,
	})

	try {
		expect(filesTree.queryKey).toEqual([
			'page',
			'alice',
			'loadOrgRepositories',
			{ slug: 'team', query: '', includeSignifierCounts: false },
		])
		expect(filesTree.queryKey).not.toEqual(withDefaultCounts.queryKey)
		expect(filesTree.queryKey).not.toEqual(withExplicitCounts.queryKey)

		const countsData = await client.fetchQuery(withDefaultCounts)
		const treeData = await client.fetchQuery(filesTree)

		expect(mocks.loadOrgRepositories).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				data: { slug: 'team', query: '' },
			}),
		)
		expect(mocks.loadOrgRepositories).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				data: { slug: 'team', query: '', includeSignifierCounts: false },
			}),
		)
		expect(countsData.packages[0]).toMatchObject({ forkCount: 4 })
		expect(treeData.packages[0]).not.toHaveProperty('forkCount')
		expect(client.getQueryData(withDefaultCounts.queryKey)).toEqual(countsData)
	} finally {
		client.clear()
	}
})

test('useWorkspacePackages preserves foreground refresh, retry, and repository-create invalidation behavior', async () => {
	mocks.loadOrgRepositories.mockClear()
	mocks.actorKey = 'alice'

	useWorkspacePackages('team', true)
	expect(mocks.useQueryOptions).toMatchObject({
		queryKey: [
			'page',
			'alice',
			'loadOrgRepositories',
			{ slug: 'team', query: '', includeSignifierCounts: false },
		],
		enabled: true,
		refetchOnWindowFocus: true,
		refetchInterval: 30_000,
	})
	const retry = mocks.useQueryOptions?.retry as (
		count: number,
		error: unknown,
	) => boolean
	expect(retry(0, notFound())).toBe(false)
	expect(retry(0, new Error('transient'))).toBe(true)
	expect(retry(3, new Error('transient'))).toBe(false)

	useWorkspacePackages('team', false)
	expect(mocks.useQueryOptions).toMatchObject({
		enabled: false,
		refetchInterval: false,
	})

	const client = new QueryClient()
	const aliceTree = workspacePackagesQuery('alice', 'team')
	const bobTree = workspacePackagesQuery('bob', 'team')
	await Promise.all([client.fetchQuery(aliceTree), client.fetchQuery(bobTree)])
	const stop = new QueryObserver(client, {
		...aliceTree,
		refetchOnMount: false,
	}).subscribe(() => {})
	mocks.loadOrgRepositories.mockClear()

	try {
		await client.invalidateQueries({
			queryKey: ['page', 'alice', 'loadOrgRepositories'],
		})
		expect(mocks.loadOrgRepositories).toHaveBeenCalledTimes(1)
		expect(mocks.loadOrgRepositories).toHaveBeenCalledWith(
			expect.objectContaining({
				data: { slug: 'team', query: '', includeSignifierCounts: false },
			}),
		)
		expect(client.getQueryState(bobTree.queryKey)?.isInvalidated).toBe(false)
	} finally {
		stop()
		client.clear()
	}
})
