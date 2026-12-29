import {
	queryOptions,
	useQuery,
	hashKey,
	useSuspenseQuery,
	type QueryClient,
	type FetchQueryOptions,
	type QueryFunctionContext,
	type QueryKey,
	type UseSuspenseQueryOptions,
	type UseQueryOptions,
} from '@tanstack/react-query'
import { isNotFound, isRedirect, type AnyRoute } from '@tanstack/react-router'
import { createIsomorphicFn } from '@tanstack/react-start'
import type { ResolvedDocumentHead } from '#universal/document-head.ts'
import { getRequestContext } from '#worker/request-context.ts'
import { isPermissionDeniedError } from '#universal/permission-denied.ts'
import { readThroughPageInvalidation } from './page-invalidation-cache.ts'

export type PageQueryPolicy<TInput = unknown> = {
	/** How long Query considers the data fresh. */
	staleTime?: number
	gcTime?: number
	/** Entry requires a recent server read for this query key. */
	freshAuthorization?: boolean | ((input: TInput) => boolean)
	/** Keep loader promises shared while replacing reads invalidated by a write. */
	restartPendingReads?: boolean
}

type PageSectionQueryOptions = Pick<
	FetchQueryOptions<unknown, Error, unknown, QueryKey>,
	'queryKey' | 'meta'
> & {
	queryFn?: {
		bivarianceHack(context: QueryFunctionContext<QueryKey>): unknown
	}['bivarianceHack']
}

/**
 * How recently a permission-sensitive read must have been sent to the server
 * for a navigation to accept it. Covers the gap between hovering a link and
 * clicking it, so the hover's read is the click's read.
 */
export const freshAuthorizationWindowMs = 5_000
export const pageRenderBudgetMs = { app: 1_000, marketing: 300 }
export const forcedPageSectionDelayMs = 750

const pageReadStartedAt = createIsomorphicFn()
	.client(() => Date.now())
	.server(() => getRequestContext()?.receivedAt ?? Date.now())

const forcePageSectionsToStream = createIsomorphicFn()
	.client(() => false)
	.server(
		() =>
			import.meta.env.DEV &&
			import.meta.env.VITE_KODY_PERF_PROBE === '1' &&
			getRequestContext()?.request.headers.get('x-kody-perf-stream') === '1',
	)

const recordStreamedQuery = createIsomorphicFn()
	.client((_queryKey: QueryKey) => {})
	.server((queryKey: QueryKey) => {
		getRequestContext()?.serverTiming.push({
			name: 'streamed',
			durationMs: 0,
			desc: String(queryKey[2] ?? queryKey[0] ?? ''),
		})
	})

type ReadTimes = {
	/** When the read now in flight was sent. */
	inFlight?: number
	/** When the read that produced the cached data was sent. */
	arrived?: number
}

const readTimesByClient = new WeakMap<QueryClient, Map<string, ReadTimes>>()

function readTimesFor(client: QueryClient, queryKey: QueryKey) {
	let all = readTimesByClient.get(client)
	if (!all) readTimesByClient.set(client, (all = new Map()))
	const now = Date.now()
	if (all.size > 100) {
		for (const [key, times] of all) {
			const latest = Math.max(times.inFlight ?? 0, times.arrived ?? 0)
			if (now - latest >= freshAuthorizationWindowMs) all.delete(key)
		}
	}
	const key = hashKey(queryKey)
	let times = all.get(key)
	if (!times) all.set(key, (times = {}))
	return times
}

/** Query owns transport cancellation, independently of an individual navigation. */
export function createPageQuery<TInput, TData>(
	resource: string,
	read: (
		options: { data: TInput; signal: AbortSignal },
		/**
		 * For a read that sends what the cache already holds. Passed only to a
		 * reader that declares it, so every other reader is called as before.
		 */
		cache: { client: QueryClient; queryKey: QueryKey },
	) => Promise<TData>,
	policy: PageQueryPolicy<TInput> = {},
) {
	return (actorKey: string | null, input: TInput) =>
		queryOptions({
			queryKey: ['page', actorKey, resource, input] as const,
			queryFn: ({ signal, client, queryKey }) => {
				const load = () =>
					trackPageRead(client, queryKey, signal, () =>
						read.length > 1
							? read({ data: input, signal }, { client, queryKey })
							: (
									read as (options: {
										data: TInput
										signal: AbortSignal
									}) => Promise<TData>
								)({ data: input, signal }),
					)
				return policy.restartPendingReads
					? readThroughPageInvalidation(client, queryKey, signal, load)
					: load()
			},
			staleTime: policy.staleTime ?? 30_000,
			gcTime: policy.gcTime ?? 5 * 60_000,
			meta: {
				actorKey,
				freshAuthorization:
					typeof policy.freshAuthorization === 'function'
						? policy.freshAuthorization(input)
						: policy.freshAuthorization === true,
			},
		})
}

export function isPageAccessError(error: unknown) {
	return (
		isNotFound(error) || isPermissionDeniedError(error) || isRedirect(error)
	)
}

/** Surface access failures from background reads even when data is cached. */
export function usePageQuery<TData, TKey extends QueryKey>(
	options: UseSuspenseQueryOptions<TData, Error, TData, TKey>,
) {
	const result = useSuspenseQuery(options)
	if (isPageAccessError(result.error)) throw result.error
	return result
}

/**
 * Run a page read and remember when it was sent, so a navigation moments
 * later can reuse it under {@link recentAuthorizedRead}.
 */
export async function trackPageRead<TData>(
	client: QueryClient,
	queryKey: QueryKey,
	signal: AbortSignal,
	read: () => Promise<TData>,
) {
	const times = readTimesFor(client, queryKey)
	const sentAt = Date.now()
	times.inFlight = sentAt
	try {
		const data = await read()
		// An aborted read can leave older data in Query's cache. Do not let
		// recentAuthorizedRead treat that data as freshly authorized.
		if (!signal.aborted) times.arrived = sentAt
		return data
	} finally {
		if (times.inFlight === sentAt) times.inFlight = undefined
	}
}

/**
 * Whether this query has a recent server read: `fetching` while it is in
 * flight, `cached` when a successful result is available for reuse.
 */
export function recentAuthorizedRead(
	client: QueryClient,
	queryKey: QueryKey,
): 'fetching' | 'cached' | null {
	const state = client.getQueryState(queryKey)
	if (state?.isInvalidated) return null
	const times = readTimesByClient.get(client)?.get(hashKey(queryKey))
	const now = Date.now()
	const recent = (sentAt: number | undefined) =>
		sentAt !== undefined && now - sentAt < freshAuthorizationWindowMs
	if (state?.fetchStatus === 'fetching' && recent(times?.inFlight)) {
		return 'fetching'
	}
	if (
		state?.fetchStatus === 'idle' &&
		state.status === 'success' &&
		recent(times?.arrived) &&
		// Data restored after a canceled refetch predates the timed read.
		state.dataUpdatedAt >= (times?.arrived ?? Infinity)
	) {
		return 'cached'
	}
	return null
}

/**
 * Apply the page's freshness and authorization policy to a navigation or
 * preload. Access can change even when the actor stays the same.
 */
export async function ensurePageQuery<TData, TKey extends QueryKey>(
	client: QueryClient,
	options: FetchQueryOptions<TData, Error, TData, TKey>,
	preload: boolean,
) {
	const state = client.getQueryState(options.queryKey)
	if (options.meta?.freshAuthorization === true) {
		const recent = recentAuthorizedRead(client, options.queryKey)
		// The server is authorizing this read right now: wait for it. Cached
		// data from an older read must not answer in its place.
		if (recent === 'fetching') {
			return client.fetchQuery({ ...options, staleTime: 0 })
		}
		// The cached data came from a read the server authorized moments ago.
		if (recent === 'cached') {
			return client.fetchQuery({ ...options, staleTime: Infinity })
		}
		if (preload) {
			// Hovering a link back to the mounted page uses ordinary freshness
			// rules instead of forcing another authorization read.
			const mounted = client
				.getQueryCache()
				.find({ queryKey: options.queryKey, exact: true })
				?.isActive()
			if (mounted && !state?.isInvalidated) {
				return client.ensureQueryData({ ...options, revalidateIfStale: true })
			}
			// Otherwise a preload repeats an older read so the click that
			// follows finds one inside the window. It leaves a read in flight
			// alone, since a navigation may be waiting on it.
			if (state?.fetchStatus === 'fetching') return client.fetchQuery(options)
		}
		// An older read may predate a revocation. Its late result must not
		// satisfy the foreground authorization check.
		await client.cancelQueries({ queryKey: options.queryKey, exact: true })
		return client.fetchQuery({ ...options, staleTime: 0 })
	}
	return client.ensureQueryData({ ...options, revalidateIfStale: true })
}

/**
 * Load the main page and return its document-head fallback and key, if present.
 * Optional section reads run in parallel and wait only up to the render budget.
 */
export async function loadPageQuery<
	TData extends object,
	TKey extends QueryKey,
>(
	client: QueryClient,
	options: FetchQueryOptions<TData, Error, TData, TKey>,
	preload: boolean,
	pageOptions: {
		sections?: ReadonlyArray<PageSectionQueryOptions>
		route?: AnyRoute
	} = {},
) {
	const startedAt = pageReadStartedAt()
	const sections = pageOptions.sections ?? []
	const forceStream = forcePageSectionsToStream()
	const sectionReads = sections.map((section) => {
		const queryFn = section.queryFn
		const sectionOptions =
			forceStream && typeof queryFn === 'function'
				? {
						...section,
						queryFn: async (context: Parameters<typeof queryFn>[0]) => {
							await new Promise<void>((resolve) =>
								setTimeout(resolve, forcedPageSectionDelayMs),
							)
							return queryFn(context)
						},
					}
				: section
		return ensurePageQuery(client, sectionOptions, preload).then(
			() => undefined,
			(error: unknown) => {
				console.error('page section read failed', section.queryKey[2], error)
			},
		)
	})
	const sectionSettled = Promise.all(sectionReads).then(() => true)
	const marketing =
		(
			pageOptions.route?.options.staticData as
				| { anonymousDocumentCache?: string }
				| undefined
		)?.anonymousDocumentCache === 'marketing'
	const budgetMs = forceStream
		? 0
		: marketing
			? pageRenderBudgetMs.marketing
			: pageRenderBudgetMs.app
	const deadline = startedAt + budgetMs
	const dataPromise = ensurePageQuery(client, options, preload)
	if (sections.length > 0) {
		let timeout: ReturnType<typeof setTimeout> | undefined
		try {
			await Promise.all([
				dataPromise,
				Promise.race([
					sectionSettled,
					new Promise<void>((resolve) => {
						timeout = setTimeout(
							() => {
								for (const section of sections) {
									const state = client.getQueryState(section.queryKey)
									if (
										state?.fetchStatus === 'fetching' &&
										state.data === undefined
									) {
										recordStreamedQuery(section.queryKey)
									}
								}
								resolve()
							},
							Math.max(0, deadline - Date.now()),
						)
					}),
				]),
			])
		} finally {
			if (timeout) clearTimeout(timeout)
		}
	} else {
		await dataPromise
	}
	const data = await dataPromise
	const head = ('head' in data ? data.head : undefined) as
		| ResolvedDocumentHead
		| undefined
	// Only content resources own reactive metadata. Shared resources leave it
	// to the matched route, such as Profile, Security and Data using one account read.
	return { head, ...(head ? { pageHeadQueryKey: options.queryKey } : {}) }
}

/** Previous rows belong only to the same account and mounted resource scope. */
export function filteredPageQueryOptions<TData, TKey extends QueryKey>(
	options: UseSuspenseQueryOptions<TData, Error, TData, TKey>,
	scope: QueryKey,
): UseQueryOptions<TData, Error, TData, TKey> {
	const filterScope = hashKey(scope)
	return {
		...options,
		meta: { ...options.meta, filterScope },
		placeholderData: (data, previous) =>
			previous?.meta?.filterScope === filterScope ? data : undefined,
		throwOnError: true,
	}
}

/** Filter changes stay inside Query rather than suspending the mounted page. */
export function useFilteredPageQuery<TData, TKey extends QueryKey>(
	options: UseSuspenseQueryOptions<TData, Error, TData, TKey>,
	scope: QueryKey,
) {
	return useQuery(filteredPageQueryOptions(options, scope))
}
