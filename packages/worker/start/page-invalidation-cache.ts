import { pageQueryInputOrg, type PageOrgScope } from './page-query-scope.ts'
import type {
	QueryClient,
	Query,
	InvalidateQueryFilters,
} from '@tanstack/react-query'
import type { PageResource } from './page-resources.ts'

export type PageMutationDependencies =
	| ReadonlyArray<PageResource>
	| 'permissions'

const readGenerations = new WeakMap<Query, object>()

export async function readThroughPageInvalidation<T>(
	client: QueryClient,
	queryKey: ReadonlyArray<unknown>,
	signal: AbortSignal,
	read: () => Promise<T>,
) {
	const query = client.getQueryCache().find({ queryKey, exact: true })
	let generation = query && readGenerations.get(query)
	for (;;) {
		try {
			const data = await read()
			if (!query || signal.aborted || generation === readGenerations.get(query))
				return data
		} catch (error) {
			if (!query || signal.aborted || generation === readGenerations.get(query))
				throw error
		}
		generation = readGenerations.get(query)
	}
}

export function invalidateRestartablePageQueries(
	client: QueryClient,
	filters: InvalidateQueryFilters,
) {
	// Keep the shared loader promise alive while it replaces a pre-mutation read.
	for (const query of client.getQueryCache().findAll(filters)) {
		if (query.state.fetchStatus !== 'idle') readGenerations.set(query, {})
	}
	return client.invalidateQueries(filters, { cancelRefetch: false })
}

/** Permission policy changes can affect every resource. Ordinary writes name
 * their dependencies, including inactive cached pages visited later. */
export async function invalidatePageResources(
	client: QueryClient,
	actorKey: string | null,
	resources: PageMutationDependencies,
	refetchType: 'active' | 'all' | 'none' = 'active',
	scope?: PageOrgScope,
	{ restartPendingReads = false }: { restartPendingReads?: boolean } = {},
) {
	const filters = {
		queryKey: resources === 'permissions' ? undefined : ['page', actorKey],
		predicate: (query: Query) =>
			(resources === 'permissions' && query.meta?.actorKey === actorKey) ||
			(resources !== 'permissions' &&
				resources.some((resource) => query.queryKey[2] === resource) &&
				(scope === undefined ||
					pageQueryInputOrg(query.queryKey[3]) === scope.orgSlug)),
	}
	if (restartPendingReads) {
		return invalidateRestartablePageQueries(client, { ...filters, refetchType })
	}
	// A read started before the write must not satisfy its confirming refresh.
	// Keep uncached reads waiting on a pending mutation barrier alive, because
	// a navigation may already be awaiting that shared promise.
	await client.cancelQueries({
		...filters,
		predicate: (query) =>
			query.state.data !== undefined && filters.predicate(query),
	})
	await client.invalidateQueries({ ...filters, refetchType })
}
