import { queryOptions, type QueryClient } from '@tanstack/react-query'
import { loadShell } from '#start/server/shell'

export function shellSearch(search: string) {
	const input = new URLSearchParams(search)
	const output = new URLSearchParams()
	for (const key of ['youtubeId']) {
		const value = input.get(key)
		if (value !== null) output.set(key, value)
	}
	const value = output.toString()
	return value ? `?${value}` : ''
}

/**
 * `orgSlug` is the matched route's org scope. Session feature flags apply
 * that org's flag rows, so each org gets its own shell entry.
 */
export function shellQuery(
	actorKey: string | null,
	search: string,
	orgSlug: string | null = null,
) {
	const relevantSearch = shellSearch(search)
	const pathname = orgSlug ? `/@${encodeURIComponent(orgSlug)}` : '/'
	return queryOptions({
		meta: { actorKey },
		queryKey: ['shell', actorKey, relevantSearch, orgSlug] as const,
		queryFn: ({ signal }) =>
			loadShell({ data: { pathname, search: relevantSearch }, signal }),
		staleTime: 60_000,
		gcTime: 5 * 60_000,
	})
}

export async function ensureShellQuery(
	client: QueryClient,
	actorKey: string | null,
	search: string,
	orgSlug: string | null,
	revalidateIfStale = true,
) {
	const options = shellQuery(actorKey, search, orgSlug)
	return client.ensureQueryData({ ...options, revalidateIfStale })
}

/** Every shell read for this actor, whatever its search or organization. */
export function shellQueriesKey(actorKey: string | null) {
	return ['shell', actorKey] as const
}

export function invalidateShellQueries(
	client: QueryClient,
	actorKey: string | null,
	options?: { throwOnError?: boolean },
) {
	return client.invalidateQueries(
		{ queryKey: shellQueriesKey(actorKey) },
		options,
	)
}
