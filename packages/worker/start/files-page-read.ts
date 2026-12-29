import type { QueryClient, QueryKey } from '@tanstack/react-query'
import { loadFilesPage } from '#start/server/files'

type FilesPageInput = {
	orgSlug: string
	fileId?: string
	focusId?: string
	includeTrash?: true
}
type FilesPage = Awaited<ReturnType<typeof loadFilesPage>>

/** The newest Files page this person has loaded for the same list. */
function loadedFilesPage(
	client: QueryClient,
	queryKey: QueryKey,
	input: FilesPageInput,
) {
	let newest: Extract<FilesPage, { enabled: true }> | undefined
	let newestAt = -1
	for (const query of client
		.getQueryCache()
		.findAll({ queryKey: queryKey.slice(0, 3) })) {
		const other = query.queryKey[3] as Partial<FilesPageInput> | undefined
		const page = query.state.data as FilesPage | undefined
		if (
			other?.orgSlug !== input.orgSlug ||
			other.includeTrash !== input.includeTrash ||
			!page?.enabled ||
			!page.listVersion ||
			page.listOmitted ||
			query.state.dataUpdatedAt < newestAt
		)
			continue
		newest = page
		newestAt = query.state.dataUpdatedAt
	}
	return newest
}

/**
 * A Files page answer carries the first page and its ancestors, and each open file has its
 * own read. So a read says which list this person already holds, the server
 * leaves an unchanged list out, and this fills it back in. The server builds
 * and filters the list for every read either way, so a change by anyone
 * arrives with the next read.
 */
export async function readFilesPage(
	{ data, signal }: { data: FilesPageInput; signal: AbortSignal },
	{ client, queryKey }: { client: QueryClient; queryKey: QueryKey },
): Promise<FilesPage> {
	const loaded = loadedFilesPage(client, queryKey, data)
	const page = await loadFilesPage({
		data: loaded ? { ...data, knownList: loaded.listVersion } : data,
		signal,
	})
	if (!page.enabled || !page.listOmitted) return page
	// Only a read that named a list gets an answer without one.
	if (!loaded) return loadFilesPage({ data, signal })
	return {
		...page,
		files: loaded.files,
		trashed: loaded.trashed,
		listOmitted: false,
	}
}
