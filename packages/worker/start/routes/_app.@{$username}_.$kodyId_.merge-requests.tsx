/** @jsxImportSource @emotion/react */
import { useMutationState } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import {
	packageMergeRequestQuery,
	invalidateWorkspaceOpenMergeRequests,
	mergeMutationKey,
	mergeRequestListRefetchInterval,
} from '../package-merge-request-query.ts'
import { loadPageQuery, usePageQuery } from '../page-query.ts'
import { PackageMergeRequestListRoute } from '../pages/package-merge-request.tsx'

export const Route = createFileRoute(
	'/_app/@{$username}_/$kodyId_/merge-requests',
)({
	staticData: {
		sessionVerification: 'page-data',
		workspaceLayout: 'resource',
		navigation: { rail: 'workspace', item: 'packages' },
		shell: { gutters: 'page' },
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
	const pendingMergePackageIds = useMutationState({
		filters: { mutationKey: mergeMutationKey(), status: 'pending' },
		select: (mutation) => mutation.options.mutationKey?.[1],
	})
	const { data } = usePageQuery({
		...query,
		refetchInterval: ({ state }) =>
			state.data?.kind === 'list'
				? mergeRequestListRefetchInterval(
						state.data.data.package.id,
						state.data.data.requests,
						pendingMergePackageIds,
					)
				: false,
	})
	if (data.kind !== 'list') return null
	return (
		<PackageMergeRequestListRoute
			username={params.username}
			kodyId={params.kodyId}
			data={data.data}
			onOpened={async () => {
				await Promise.all([
					queryClient.invalidateQueries({
						queryKey: query.queryKey,
						exact: true,
					}),
					invalidateWorkspaceOpenMergeRequests(
						queryClient,
						actorKey,
						params.username,
					),
				])
			}}
		/>
	)
}
