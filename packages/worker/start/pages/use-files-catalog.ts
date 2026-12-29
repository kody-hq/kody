import { useInfiniteQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { readFilesBatch, type loadFilesPage } from '#start/server/files'
import { useResourceLifetime } from '../lib/primitives.ts'

type Page = Extract<
	Awaited<ReturnType<typeof loadFilesPage>>,
	{ enabled: true }
>

/** Keep the initial tree while looking up a folder, a name, or the next page. */
export function useFilesCatalog(
	initial: Page,
	actorKey: string | null,
	search: string,
	trash: boolean,
	folder?: string,
) {
	const term = search.trim().slice(0, 200)
	const [settled, setSettled] = useState('')
	useResourceLifetime(() => {
		const timer = setTimeout(() => setSettled(term), 200)
		return () => clearTimeout(timer)
	}, [term])
	const query = term && term === settled ? term : undefined
	const parentId = term || trash ? undefined : folder
	const filtered = !!(query || parentId || trash)
	const more = useInfiniteQuery({
		queryKey: [
			'page',
			actorKey,
			'readFilesBatch',
			{
				orgSlug: initial.orgSlug,
				batchVersion: initial.batchVersion,
				query,
				parentId,
				trash,
			},
		],
		initialPageParam: filtered ? undefined : (initial.nextCursor ?? undefined),
		staleTime: 10_000,
		queryFn: ({ pageParam, signal }) =>
			readFilesBatch({
				data: {
					orgSlug: initial.orgSlug,
					cursor: pageParam,
					search: query,
					trash,
					parentId,
				},
				signal,
			}),
		meta: { actorKey },
		enabled: ({ state }: { state: { data: unknown } }) =>
			!!initial.nextCursor && (filtered || !!state.data) && (!term || !!query),
		getNextPageParam: (last) => last.nextCursor ?? undefined,
		gcTime: 60_000,
	})
	const data = useMemo(() => {
		if (!more.data) return initial
		const all = new Map(
			[...initial.files, ...initial.trashed].map((file) => [file.id, file]),
		)
		for (const page of more.data.pages)
			for (const file of page.files)
				if (!all.has(file.id)) all.set(file.id, file)
		const files = Array.from(all.values())
		return {
			...initial,
			files: files.filter((file) => !file.trashedAt),
			trashed: files.filter((file) => !!file.trashedAt),
		}
	}, [initial, more.data])
	return {
		data,
		loading: more.isFetching || (!!initial.nextCursor && !!term && !query),
		error: more.isError,
		canLoad:
			!!initial.nextCursor && (!more.data || more.hasNextPage || more.isError),
		load: () => void (more.data ? more.fetchNextPage() : more.refetch()),
	}
}
