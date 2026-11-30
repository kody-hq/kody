/** @jsxImportSource @emotion/react */
import { createFileRoute } from '@tanstack/react-router'
import { loadPackageMergeRequestReview } from '#start/server/package-merge-request-review'
import { PackageMergeRequestDetailRoute } from '../pages/package-merge-request.tsx'

export const Route = createFileRoute(
	'/_app/@{$username}_/$kodyId_/merge-requests_/$requestId',
)({
	staticData: {
		workspaceLayout: 'resource',
		navigation: { rail: 'workspace', item: 'packages' },
	},
	loader: ({ abortController, params }) =>
		loadPackageMergeRequestReview({
			signal: abortController.signal,
			data: params,
		}),
	component: Page,
})

function Page() {
	const params = Route.useParams()
	const data = Route.useLoaderData()
	if (data.kind !== 'detail') return null
	return (
		<PackageMergeRequestDetailRoute
			username={params.username}
			kodyId={params.kodyId}
			data={data.data}
		/>
	)
}
