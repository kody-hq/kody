import {
	infiniteQueryOptions,
	queryOptions,
	type QueryClient,
} from '@tanstack/react-query'
import {
	loadActivityPage,
	loadActivityRows,
	loadActivityRun,
	loadActivitySummary,
} from '#start/server/account-collections'

export type ActivityInput = Parameters<typeof loadActivityPage>[0]['data']

export function activityQuery(actorKey: string | null, input: ActivityInput) {
	const listInput = { ...input, selectedRunId: null }
	return infiniteQueryOptions({
		meta: { actorKey },
		queryKey: ['page', actorKey, 'loadActivityPage', listInput] as const,
		initialPageParam: null as string | null,
		queryFn: async ({ pageParam, signal }) => {
			if (pageParam === null)
				return loadActivityPage({ data: listInput, signal })
			const {
				orgSlug,
				statusFilter,
				surfaceFilter,
				triageFilter,
				ranOnFilter,
			} = listInput
			return {
				payload: await loadActivityRows({
					data: {
						orgSlug,
						statusFilter,
						surfaceFilter,
						triageFilter,
						ranOnFilter,
						cursor: pageParam,
					},
					signal,
				}),
				head: undefined,
			}
		},
		getNextPageParam: (lastPage) => lastPage.payload?.nextCursor ?? undefined,
		staleTime: 10_000,
	})
}
export function activityRunQuery(
	actorKey: string | null,
	orgSlug: string,
	runId: string | null,
) {
	return queryOptions({
		meta: { actorKey },
		queryKey: [
			'page',
			actorKey,
			'loadActivityRun',
			{ orgSlug, runId },
		] as const,
		queryFn: ({ signal }) =>
			runId
				? loadActivityRun({ data: { orgSlug, runId }, signal })
				: Promise.resolve(null),
		staleTime: 10_000,
	})
}

export function activitySummaryQuery(actorKey: string | null, orgSlug: string) {
	return queryOptions({
		meta: { actorKey },
		queryKey: ['page', actorKey, 'loadActivitySummary', { orgSlug }] as const,
		queryFn: ({ signal }) => loadActivitySummary({ data: { orgSlug }, signal }),
		staleTime: 30_000,
	})
}

export async function loadActivityQuery(
	client: QueryClient,
	actorKey: string | null,
	input: ActivityInput,
) {
	const options = activityQuery(actorKey, input)
	const [data] = await Promise.all([
		client.ensureInfiniteQueryData({ ...options, revalidateIfStale: true }),
		client.ensureQueryData({
			...activitySummaryQuery(actorKey, input.orgSlug),
			revalidateIfStale: true,
		}),
		input.selectedRunId
			? client.ensureQueryData({
					...activityRunQuery(actorKey, input.orgSlug, input.selectedRunId),
					revalidateIfStale: true,
				})
			: undefined,
	])
	return { head: data.pages[0]?.head, pageHeadQueryKey: options.queryKey }
}
