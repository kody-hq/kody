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
