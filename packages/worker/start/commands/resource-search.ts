import type { QueryClient } from '@tanstack/react-query'
import { commandResultLimit, type Command } from './model.ts'

type Search = {
	orgSlug: string
	kind: 'repository' | 'job' | 'credential' | 'memory' | 'workflow'
	query: string
	mode: 'all' | 'actions' | 'resources'
	preferredIds: Array<string>
}

const freshMs = 15_000

/** Rows to show from one resource-search observer.
 *
 * A background refetch sets `isFetching` while `isSuccess` and `data` stay
 * from the last good answer. Dropping those rows makes keyboard Open a no-op
 * (the selected command is gone). A new query key starts unsuccessful, so a
 * different search string cannot keep the previous hits. */
export function visibleResourceSearchHits<T>(search: {
	isEnabled: boolean
	isSuccess: boolean
	data: Array<T> | undefined
}): Array<T> {
	return search.isEnabled && search.isSuccess && search.data ? search.data : []
}

/** The picker ranks again using current text, history and favorites. Only an
 * uncapped, unfiltered result can replace a new server query. Every job has
 * at least one action, so hitting the 20 destination cap also fills 40 rows.
 * Memory search is query-specific even on short pages. */
export function resourceSearchOptions(
	client: QueryClient,
	access: {
		username: string | undefined
		role: string | null | undefined
		personal: boolean | undefined
		dialogId: string
	},
	data: Search,
	request: (input: {
		data: Search
		signal: AbortSignal
	}) => Promise<Array<Omit<Command, 'run'>>>,
) {
	const scope = [
		'command-search',
		access.username,
		data.orgSlug,
		data.kind,
		access.role,
		access.personal,
		access.dialogId,
		data.preferredIds,
	] as const
	const index = [...scope, '', 'all']
	const useIndex =
		data.kind !== 'memory' && (data.query !== '' || data.mode !== 'all')
	return {
		queryKey: [...scope, data.query, data.mode],
		queryFn: ({ signal }: { signal: AbortSignal }) => {
			const cached = useIndex
				? client.getQueryState<Array<Command>>(index)
				: undefined
			if (
				cached?.status === 'success' &&
				cached.fetchStatus === 'idle' &&
				!cached.isInvalidated &&
				Date.now() - cached.dataUpdatedAt < freshMs &&
				cached.data &&
				cached.data.length < commandResultLimit
			)
				return cached.data
			return request({ data, signal })
		},
		// Derived queries must not extend the original inventory's lifetime.
		staleTime: useIndex ? 0 : freshMs,
		gcTime: useIndex ? 0 : freshMs,
		retry: false as const,
	}
}
