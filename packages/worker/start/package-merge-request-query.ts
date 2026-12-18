import {
	loadPackageMergeRequestDiff,
	loadPackageMergeRequestReview,
} from '#start/server/package-merge-request-review'
import { createPageQuery } from './page-query.ts'

export const packageMergeRequestQuery = createPageQuery(
	'loadPackageMergeRequestReview',
	loadPackageMergeRequestReview,
)

export const packageMergeRequestDiffQuery = createPageQuery(
	'loadPackageMergeRequestDiff',
	loadPackageMergeRequestDiff,
)

export function workspaceOpenMergeRequestQueryFilter(
	actorKey: string | null,
	username: string,
) {
	return {
		queryKey: ['page', actorKey, 'loadOrgRepositories'] as const,
		predicate: ({ queryKey }: { queryKey: ReadonlyArray<unknown> }) => {
			const input = queryKey[3]
			return (
				typeof input === 'object' &&
				input !== null &&
				'slug' in input &&
				input.slug === username &&
				'includeOpenMergeRequests' in input &&
				input.includeOpenMergeRequests === true
			)
		},
	}
}
