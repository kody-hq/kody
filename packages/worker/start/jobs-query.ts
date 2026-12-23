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
type JobTarget = { orgSlug: string; jobId: string; work?: string }

// A filter changes the sign-in destination. The cached job is the same.
function jobReadQuery<T>(
	resource: string,
	read: (options: { data: JobTarget; signal: AbortSignal }) => Promise<T>,
) {
	return (actorKey: string | null, { work, ...job }: JobTarget) =>
		createPageQuery<typeof job, T>(
			resource,
			({ data, signal }) => read({ data: { ...data, work }, signal }),
			{ staleTime: 10_000 },
		)(actorKey, job)
}

const detailQuery = jobReadQuery('loadJobDetail', loadJobDetail)
export const jobRecentRunsQuery = jobReadQuery(
	'loadJobRecentRuns',
	loadJobRecentRuns,
)
export const jobParamsQuery = jobReadQuery('loadJobParams', loadJobParams)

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
	const detail = jobId ? detailQuery(actorKey, { orgSlug, jobId, work }) : null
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
	{ orgSlug, jobId, work }: JobsInput,
) {
	return (
		useQuery({
			...detailQuery(actorKey, { orgSlug, jobId: jobId ?? '', work }),
			enabled: jobId !== null,
			throwOnError: true,
		}).data ?? null
	)
}
