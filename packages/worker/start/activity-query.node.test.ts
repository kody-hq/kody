import {
	absolutizeDocumentHead,
	resolveDocumentHead,
} from '#universal/document-head.ts'
import { expect, it, vi } from 'vitest'
import { InfiniteQueryObserver, QueryClient } from '@tanstack/react-query'
import {
	activityQuery,
	activityRunQuery,
	loadActivityQuery,
} from './activity-query.ts'
import { activityInput } from './activity-input.ts'
import {
	loadActivityPage,
	loadActivityRows,
	loadActivityRun,
	loadActivitySummary,
} from '#start/server/account-collections'

vi.mock('#start/server/account-collections', () => ({
	loadActivityPage: vi.fn(),
	loadActivityRows: vi.fn(),
	loadActivityRun: vi.fn(),
	loadActivitySummary: vi.fn(async () => null),
}))

function activityPage(
	id: string | null,
	nextCursor: string | null,
): Awaited<ReturnType<typeof loadActivityPage>> {
	return {
		payload: {
			ranOnContexts: [],
			runs:
				id === null
					? []
					: [
							{
								id,
								surface: 'execute',
								status: 'success',
								ranOn: { kind: 'cloud', id: 'cloud', name: 'Kody cloud' },
								name: null,
								startedAt: '2026-01-01',
								finishedAt: null,
								durationMs: null,
								errorName: null,
								errorMessage: null,
								errorTriage: null,
								packageId: null,
								jobId: null,
								logCount: 0,
								idempotencyKey: null,
								entry: null,
								workerId: null,
								startedBy: null,
							},
						],
			nextCursor,
			retentionDays: 30,
		},
		head: absolutizeDocumentHead(
			resolveDocumentHead('orgActivity', '/account/activity'),
			'https://example.com',
		),
	}
}
it('reuses loader data and preserves org and filters across cursor pages', async () => {
	const read = vi.mocked(loadActivityPage)
	const rows = vi.mocked(loadActivityRows)
	const later = activityPage('second', null).payload!
	rows.mockResolvedValue({ runs: later.runs, nextCursor: later.nextCursor })
	read.mockImplementation(async ({ data }) =>
		activityPage(
			data.cursor ?? 'first',
			data.cursor === 'second' ? null : 'second',
		),
	)
	const client = new QueryClient()
	const href = activityInput('team-one', '?status=error&surface=execute')
	await loadActivityQuery(client, 'actor', href)
	const observer = new InfiniteQueryObserver(
		client,
		activityQuery('actor', href),
	)
	const unsubscribe = observer.subscribe(() => {})
	expect(read).toHaveBeenCalledTimes(1)
	await observer.fetchNextPage()
	expect(read).toHaveBeenCalledTimes(1)
	expect(rows).toHaveBeenCalledTimes(1)
	const { viewFilter: _view, selectedRunId: _run, ...filters } = href
	expect(rows.mock.calls[0]?.[0].data).toEqual({ ...filters, cursor: 'second' })
	expect(
		observer
			.getCurrentResult()
			.data?.pages.map((page) => page.payload?.runs[0]?.id),
	).toEqual(['first', 'second'])
	expect(observer.getCurrentResult().hasNextPage).toBe(false)
	await loadActivityQuery(
		client,
		'actor',
		activityInput('team-two', '?status=error&surface=execute'),
	)
	expect(read).toHaveBeenCalledTimes(2)
	expect(observer.getCurrentResult().data?.pages).toHaveLength(2)
	unsubscribe()
	client.clear()
})

it('reuses cached runs while a background refresh checks membership', async () => {
	const read = vi.mocked(loadActivityPage)
	read.mockReset()
	const client = new QueryClient()
	const input = activityInput('team-one', '')
	const options = activityQuery('actor', input)
	const cached = activityPage('old', null)
	client.setQueryData(options.queryKey, { pages: [cached], pageParams: [null] })
	await client.invalidateQueries({
		queryKey: options.queryKey,
		refetchType: 'none',
	})
	let completeRead!: (
		value: Awaited<ReturnType<typeof loadActivityPage>>,
	) => void
	read.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				completeRead = resolve
			}),
	)

	await loadActivityQuery(client, 'actor', input)
	expect(client.getQueryData(options.queryKey)?.pages[0]).toEqual(cached)
	expect(read).toHaveBeenCalledTimes(1)

	completeRead({ payload: null, head: cached.head })
	await vi.waitFor(() => {
		expect(client.getQueryData(options.queryKey)?.pages[0]?.payload).toBeNull()
	})
	client.clear()
})

it('opening a run reuses the filtered list and independently caches the run', async () => {
	const list = vi.mocked(loadActivityPage)
	const detail = vi.mocked(loadActivityRun)
	list.mockReset().mockResolvedValue(activityPage('run-one', null))
	detail.mockReset().mockResolvedValue(null)
	const client = new QueryClient()
	const input = activityInput('team-one', '?status=error')
	await loadActivityQuery(client, 'actor', input)

	await loadActivityQuery(client, 'actor', {
		...input,
		selectedRunId: 'run-one',
	})
	await loadActivityQuery(client, 'actor', {
		...input,
		selectedRunId: 'run-two',
	})
	await loadActivityQuery(client, 'actor', {
		...input,
		selectedRunId: 'run-one',
	})

	expect(list).toHaveBeenCalledTimes(1)
	expect(detail.mock.calls.map(([call]) => call.data)).toEqual([
		{ orgSlug: 'team-one', runId: 'run-one' },
		{ orgSlug: 'team-one', runId: 'run-two' },
	])
	expect(activityRunQuery('actor', 'team-two', 'run-one').queryKey).not.toEqual(
		activityRunQuery('actor', 'team-one', 'run-one').queryKey,
	)
	client.clear()
})

it('reuses the same authorized summary across filters, but keeps organizations isolated', async () => {
	const summary = vi.mocked(loadActivitySummary)
	summary.mockClear()
	vi.mocked(loadActivityPage).mockResolvedValue(activityPage('run-one', null))
	const client = new QueryClient()
	await loadActivityQuery(
		client,
		'actor',
		activityInput('team-one', '?status=error'),
	)
	await loadActivityQuery(
		client,
		'actor',
		activityInput('team-one', '?status=success'),
	)
	await loadActivityQuery(
		client,
		'actor',
		activityInput('team-two', '?status=success'),
	)
	expect(summary.mock.calls.map(([request]) => request.data.orgSlug)).toEqual([
		'team-one',
		'team-two',
	])
	client.clear()
})
