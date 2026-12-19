import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import {
	invalidateWorkspaceOpenMergeRequests,
	mergeRequestListRefetchInterval,
} from './package-merge-request-query.ts'
import { createPageQuery, ensurePageQuery } from './page-query.ts'

vi.mock('#start/server/package-merge-request-review', () => ({
	loadPackageMergeRequestDiff: vi.fn(),
	loadPackageMergeRequestReview: vi.fn(),
}))

test('polls a cached idle overview only for its own pending client merges', () => {
	const interval = (pending: Array<string>) =>
		mergeRequestListRefetchInterval(
			'package-1',
			[{ checkStatus: 'passed' }],
			pending,
		)
	expect(interval(['package-2'])).toBe(false)
	expect(interval(['package-2', 'package-1'])).toBe(5_000)
	expect(interval([])).toBe(false)
})

test('polls for running server activity but not idle or empty overviews', () => {
	expect(
		mergeRequestListRefetchInterval('package-1', [{ merging: true }], []),
	).toBe(5_000)
	expect(
		mergeRequestListRefetchInterval(
			'package-1',
			[{ checkStatus: 'running' }],
			[],
		),
	).toBe(5_000)
	expect(
		mergeRequestListRefetchInterval(
			'package-1',
			[{ checkStatus: 'failed' }],
			[],
		),
	).toBe(false)
	expect(mergeRequestListRefetchInterval('package-1', [], [])).toBe(false)
})

test.each([true, false])(
	'refreshes pending overview reads and invalidates only the matching workspace and actor (observed: %s)',
	async (observed) => {
		const client = new QueryClient()
		const key = (
			actor: string,
			slug: string,
			includeOpenMergeRequests = true,
		) => [
			'page',
			actor,
			'loadOrgRepositories',
			{ slug, includeOpenMergeRequests },
		]
		const cachedKey = key('actor', 'example')
		const pendingKey = key('actor', 'EXAMPLE')
		const unrelatedKeys = [
			key('actor', 'other'),
			key('other-actor', 'example'),
			key('actor', 'example', false),
		]
		for (const queryKey of [cachedKey, ...unrelatedKeys]) {
			client.setQueryData(queryKey, ['old request'])
		}
		let resolveStaleResponse: (value: Array<string>) => void = () => {}
		const staleResponse = new Promise<Array<string>>((resolve) => {
			resolveStaleResponse = resolve
		})
		const load = vi
			.fn<() => Promise<Array<string>>>()
			.mockImplementationOnce(() => staleResponse)
			.mockResolvedValue(['fresh request'])
		const query = createPageQuery('loadOrgRepositories', load, {
			restartPendingReads: true,
		})('actor', { slug: 'EXAMPLE', includeOpenMergeRequests: true })
		const unsubscribe = observed
			? new QueryObserver(client, query).subscribe(() => {})
			: () => {}
		const read = ensurePageQuery(client, query, false)
		void read.catch(() => {})

		try {
			const invalidation = invalidateWorkspaceOpenMergeRequests(
				client,
				'actor',
				'example',
			)
			expect(load).toHaveBeenCalledTimes(1)
			resolveStaleResponse(['old request'])
			await expect(read).resolves.toEqual(['fresh request'])
			await invalidation
			expect(load).toHaveBeenCalledTimes(2)
			expect(client.getQueryData(pendingKey)).toEqual(['fresh request'])
			expect(client.getQueryState(cachedKey)?.isInvalidated).toBe(true)
			for (const queryKey of unrelatedKeys) {
				expect(client.getQueryState(queryKey)?.isInvalidated).toBe(false)
			}
		} finally {
			unsubscribe()
			client.clear()
		}
	},
)
