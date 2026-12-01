import { infiniteQueryOptions, type QueryClient } from '@tanstack/react-query'
import { loadActivityPage } from '#start/server/account-collections'
import { recentAuthorizedRead, trackPageRead } from './page-query.ts'

export type ActivityInput = Parameters<typeof loadActivityPage>[0]['data']

export function activityQuery(actorKey: string | null, input: ActivityInput) {
	return infiniteQueryOptions({
		meta: { actorKey },
		queryKey: ['page', actorKey, 'loadActivityPage', input] as const,
		initialPageParam: null as string | null,
		queryFn: ({ pageParam, signal, client, queryKey }) =>
			trackPageRead(client, queryKey, signal, () =>
				loadActivityPage({
					data: { ...input, cursor: pageParam ?? input.cursor },
					signal,
				}),
			),
		getNextPageParam: (lastPage) => lastPage.payload?.nextCursor ?? undefined,
		staleTime: 10_000,
	})
}
export async function loadActivityQuery(
	client: QueryClient,
	actorKey: string | null,
	input: ActivityInput,
	preload = false,
) {
	const options = activityQuery(actorKey, input)
	// A foreground entry must recheck organization membership. A read the
	// server authorized moments ago (the hover preload) answers it; an older
	// flight must not.
	const recent = preload ? null : recentAuthorizedRead(client, options.queryKey)
	if (!preload && recent === null)
		await client.cancelQueries({ queryKey: options.queryKey, exact: true })
	const data = !preload
		? await client.fetchInfiniteQuery({
				...options,
				staleTime: recent === 'cached' ? Infinity : 0,
			})
		: await client.ensureInfiniteQueryData({
				...options,
				revalidateIfStale: true,
			})
	return { head: data.pages[0]?.head, pageHeadQueryKey: options.queryKey }
}
