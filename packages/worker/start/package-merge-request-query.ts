import type { QueryClient } from '@tanstack/react-query'
import {
	loadPackageMergeRequestDiff,
	loadPackageMergeRequestReview,
} from '#start/server/package-merge-request-review'
import type { PackageMergeRequestReviewData } from '#universal/loader-data.ts'
import { createPageQuery } from './page-query.ts'
import { invalidateRestartablePageQueries } from './page-invalidation-cache.ts'

export const packageMergeRequestQuery = createPageQuery(
	'loadPackageMergeRequestReview',
	loadPackageMergeRequestReview,
)

export const packageMergeRequestDiffQuery = createPageQuery(
	'loadPackageMergeRequestDiff',
	loadPackageMergeRequestDiff,
)

export function mergeMutationKey(
	...scope: [] | [packageId: string, requestId: string]
) {
	return ['package-merge-request-merge', ...scope] as const
}

export function mergeRequestListRefetchInterval(
	packageId: string,
	requests: ReadonlyArray<
		Pick<PackageMergeRequestReviewData, 'merging' | 'checkStatus'>
	>,
	pendingMergePackageIds: ReadonlyArray<unknown>,
) {
	return pendingMergePackageIds.includes(packageId) ||
		requests.some(
			(request) => request.merging || request.checkStatus === 'running',
		)
		? 5_000
		: false
}

export function invalidateWorkspaceOpenMergeRequests(
	queryClient: QueryClient,
	actorKey: string | null,
	username: string,
) {
	const slug = username.trim().toLowerCase()
	const filters = {
		queryKey: ['page', actorKey, 'loadOrgRepositories'] as const,
		predicate: ({ queryKey }: { queryKey: ReadonlyArray<unknown> }) => {
			const input = queryKey[3]
			return (
				typeof input === 'object' &&
				input !== null &&
				'slug' in input &&
				typeof input.slug === 'string' &&
				input.slug.trim().toLowerCase() === slug &&
				'includeOpenMergeRequests' in input &&
				input.includeOpenMergeRequests === true
			)
		},
	}
	return invalidateRestartablePageQueries(queryClient, filters)
}
