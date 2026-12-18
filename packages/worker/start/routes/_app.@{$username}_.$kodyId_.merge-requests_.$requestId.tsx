/** @jsxImportSource @emotion/react */
import { createFileRoute } from '@tanstack/react-router'
import { PageSection } from '../components/page-section.tsx'
import { PublishDiffList } from '../components/publish-diff-list.tsx'
import {
	packageMergeRequestDiffQuery,
	packageMergeRequestQuery,
	workspaceOpenMergeRequestQueryFilter,
} from '../package-merge-request-query.ts'
import { loadPageQuery, usePageQuery } from '../page-query.ts'
import { PackageMergeRequestDetailRoute } from '../pages/package-merge-request.tsx'

export const Route = createFileRoute(
	'/_app/@{$username}_/$kodyId_/merge-requests_/$requestId',
)({
	staticData: {
		sessionVerification: 'page-data',
		workspaceLayout: 'resource',
		navigation: { rail: 'workspace', item: 'packages' },
	},

	loader: ({ context, params, preload }) =>
		loadPageQuery(
			context.queryClient,
			packageMergeRequestQuery(context.actorKey, params),
			preload,
		),
	component: Page,
})

function Page() {
	const params = Route.useParams()
	const { actorKey, queryClient } = Route.useRouteContext()
	const query = packageMergeRequestQuery(actorKey, params)
	const diffQuery = packageMergeRequestDiffQuery(actorKey, params)
	const { data } = usePageQuery(query)
	if (data.kind !== 'detail') return null
	return (
		<PackageMergeRequestDetailRoute
			key={params.requestId}
			username={params.username}
			kodyId={params.kodyId}
			data={data.data}
			diff={
				<PageSection
					query={diffQuery}
					label="Published tree vs merge result"
					loadWhenVisible
					minBlockSize="5rem"
					placeholder={null}
				>
					{(result) => (
						<div>
							<PublishDiffList
								files={result.diff.files}
								omittedCount={result.diff.omittedCount}
								heading="Published tree vs merge result"
							/>
							{result.diffAvailable ? null : (
								<p
									data-testid="package-merge-request-diff-unavailable"
									role="status"
								>
									{result.diffUnavailableNote ??
										'The published tree or merge result could not be loaded for comparison.'}
								</p>
							)}
						</div>
					)}
				</PageSection>
			}
			onChanged={async () => {
				const { username, kodyId } = params
				const listQuery = packageMergeRequestQuery(actorKey, {
					username,
					kodyId,
				})
				const affected = [
					listQuery.queryKey,
					query.queryKey,
					diffQuery.queryKey,
				].map((queryKey) => ({
					queryKey,
					exact: true,
				}))
				await Promise.all(
					affected.map((filters) => queryClient.cancelQueries(filters)),
				)
				await Promise.all([
					...affected.map((filters) =>
						queryClient.invalidateQueries({ ...filters, refetchType: 'all' }),
					),
					queryClient.invalidateQueries(
						workspaceOpenMergeRequestQueryFilter(actorKey, username),
					),
				])
			}}
		/>
	)
}
