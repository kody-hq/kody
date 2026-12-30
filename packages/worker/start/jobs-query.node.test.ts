import { QueryClient } from '@tanstack/react-query'
import { beforeEach, expect, it, vi } from 'vitest'
import { loadJobDetail, loadJobsPage } from '#start/server/account-collections'
import {
	absolutizeDocumentHead,
	resolveDocumentHead,
} from '#universal/document-head.ts'
import { loadJobsQuery, jobsSearch } from './jobs-query.ts'

vi.mock('#start/server/account-collections', () => ({
	loadJobsPage: vi.fn(),
	loadJobDetail: vi.fn(),
	loadJobParams: vi.fn(),
	loadJobRecentRuns: vi.fn(),
}))

beforeEach(() => {
	vi.mocked(loadJobsPage).mockReset()
	vi.mocked(loadJobDetail).mockReset()
})

it('reuses the current list page when selecting and revisiting jobs', async () => {
	const list = vi.mocked(loadJobsPage)
	const detail = vi.mocked(loadJobDetail)
	const listResult = {
		head: absolutizeDocumentHead(
			resolveDocumentHead('orgJobs', '/@team/-/jobs'),
			'https://example.com',
		),
		payload: {
			ok: true as const,
			username: 'team',
			teamOrg: true,
			jobs: [],
			idleJobs: [],
			hourlyJobIds: [],
			page: 2,
			pageSize: 25,
			hasNextPage: false,
		},
	}
	list.mockResolvedValue(listResult)
	detail.mockResolvedValue(null)
	const client = new QueryClient()
	const input = { orgSlug: 'team', page: 2, jobId: null }
	await loadJobsQuery(client, 'actor', input, false)
	await loadJobsQuery(client, 'actor', { ...input, jobId: 'one' }, false)
	await loadJobsQuery(client, 'actor', { ...input, jobId: 'two' }, false)
	await loadJobsQuery(client, 'actor', { ...input, jobId: 'one' }, false)
	expect(list).toHaveBeenCalledTimes(1)
	expect(list.mock.calls[0]?.[0].data).toEqual({ orgSlug: 'team', page: 2 })
	expect(detail.mock.calls.map(([call]) => call.data)).toEqual([
		{ orgSlug: 'team', jobId: 'one' },
		{ orgSlug: 'team', jobId: 'two' },
	])
	const { work } = jobsSearch({ work: '123', q: 'daily' })
	await loadJobsQuery(client, 'actor', { ...input, work }, false)
	expect(list).toHaveBeenCalledTimes(2)
	expect(list.mock.lastCall?.[0].data).toEqual({
		orgSlug: 'team',
		page: 2,
		work: '123',
	})
	await loadJobsQuery(
		client,
		'actor',
		{ ...input, work, jobId: 'filtered' },
		false,
	)
	expect(detail.mock.lastCall?.[0].data).toEqual({
		orgSlug: 'team',
		jobId: 'filtered',
		work: '123',
	})
	await loadJobsQuery(client, 'actor', { ...input, jobId: 'filtered' }, false)
	expect(detail).toHaveBeenCalledTimes(3)
	client.clear()

	const cold = new QueryClient()
	list.mockResolvedValueOnce({
		...listResult,
		payload: {
			...listResult.payload,
			selection: { jobId: 'direct', detail: null },
		},
	})
	await loadJobsQuery(cold, 'actor', { ...input, jobId: 'direct' }, false)
	expect(list.mock.lastCall?.[0].data).toEqual({
		orgSlug: 'team',
		page: 2,
		jobId: 'direct',
	})
	expect(detail).toHaveBeenCalledTimes(3)
	expect(
		cold.getQueryData([
			'page',
			'actor',
			'loadJobDetail',
			{ orgSlug: 'team', jobId: 'direct' },
		]),
	).toBeNull()
	cold.clear()
})
