import {
	loadJobDetail,
	loadJobParams,
	loadJobRecentRuns,
	loadJobsPage,
} from '#start/server/account-collections'
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { collectionSearch } from './filter-search.ts'
import { createPageQuery, loadPageQuery, usePageQuery } from './page-query.ts'

const jobsQuery = createPageQuery('loadJobsPage', loadJobsPage, {
	staleTime: 10_000,
})
const detailQuery = createPageQuery('loadJobDetail', loadJobDetail, {
	staleTime: 10_000,
})

export const jobRecentRunsQuery = createPageQuery(
	'loadJobRecentRuns',
	loadJobRecentRuns,
	{
		staleTime: 10_000,
	},
)

export const jobParamsQuery = createPageQuery('loadJobParams', loadJobParams, {
	staleTime: 10_000,
})

export type JobDetailForPage = NonNullable<
	Awaited<ReturnType<typeof loadJobDetail>>
>

type JobsInput = {
	orgSlug: string
	page?: number
	work?: string
	jobId: string | null
}

export function jobsSearch(search: Record<string, unknown>) {
	const page = Number(search.page)
	return {
		...collectionSearch(search),
		work:
			typeof search.work === 'string' && search.work ? search.work : undefined,
		page: Number.isInteger(page) && page > 1 ? page : undefined,
	}
}

export async function loadJobsQuery(
	client: QueryClient,
	actorKey: string | null,
	input: JobsInput,
	preload: boolean,
) {
	const { orgSlug, page, work, jobId } = input
	const listInput = { orgSlug, page, work }
	const list = jobsQuery(actorKey, listInput)
	const detail = jobId ? detailQuery(actorKey, { orgSlug, jobId }) : null
	const combine =
		detail &&
		client.getQueryState(list.queryKey) === undefined &&
		client.getQueryState(detail.queryKey) === undefined
	const listLoad = loadPageQuery(
		client,
		combine
			? {
					...list,
					queryFn: ({ signal }) =>
						loadJobsPage({
							data: { ...listInput, jobId: jobId ?? undefined },
							signal,
						}),
				}
			: list,
		preload,
	)
	if (!detail) return listLoad
	if (!combine) {
		const [head] = await Promise.all([
			listLoad,
			client.ensureQueryData({ ...detail, revalidateIfStale: true }),
		])
		return head
	}
	const head = await listLoad
	const selection = client.getQueryData(list.queryKey)?.payload.selection
	if (
		selection?.jobId === jobId &&
		client.getQueryState(detail.queryKey) === undefined
	) {
		client.setQueryData(detail.queryKey, selection.detail)
	}
	await client.ensureQueryData({ ...detail, revalidateIfStale: true })
	return head
}

export function useJobsList(actorKey: string | null, input: JobsInput) {
	return usePageQuery(
		jobsQuery(actorKey, {
			orgSlug: input.orgSlug,
			page: input.page,
			work: input.work,
		}),
	).data.payload
}

export function useJobDetail(
	actorKey: string | null,
	orgSlug: string,
	jobId: string | null,
) {
	return (
		useQuery({
			...detailQuery(actorKey, { orgSlug, jobId: jobId ?? '' }),
			enabled: jobId !== null,
			throwOnError: true,
		}).data ?? null
	)
}
