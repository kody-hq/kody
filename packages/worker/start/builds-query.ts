import { queryOptions } from '@tanstack/react-query'
import { createPageQuery } from './page-query.ts'
import {
	listBuilds,
	listBuildRepositories,
	readBuild,
} from '#start/server/builds'

export const buildListQuery = createPageQuery('listBuilds', listBuilds, {
	staleTime: 5_000,
	freshAuthorization: true,
})
export const buildDetailQuery = createPageQuery('readBuild', readBuild, {
	staleTime: 15_000,
	freshAuthorization: true,
})

export function buildRepositoriesQuery(
	actorKey: string | null,
	orgSlug: string,
) {
	return queryOptions({
		meta: { actorKey },
		queryKey: ['build-repositories', actorKey, orgSlug],
		queryFn: ({ signal }) =>
			listBuildRepositories({ data: { orgSlug }, signal }),
		staleTime: 30_000,
	})
}
