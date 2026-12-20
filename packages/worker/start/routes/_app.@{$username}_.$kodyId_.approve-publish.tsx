import { css } from '@tokenami/css'
import { createFileRoute } from '@tanstack/react-router'
import { loadPublishReview } from '#start/server/package-review'
import { AccountPackageApprovePublishRoute } from '../pages/account-package-approve-publish.tsx'
import { documentHead } from '../components/document-head.ts'
import {
	illustratedErrorHeadingCss,
	illustratedErrorPageCss,
} from '#client/illustrated-error-page.ts'
export const Route = createFileRoute(
	'/_app/@{$username}_/$kodyId_/approve-publish',
)({
	staticData: {
		sessionVerification: 'page-data',
		workspaceLayout: 'resource',
		navigation: { rail: 'workspace', item: 'packages' },
	},
	validateSearch: (search: Record<string, unknown>) => ({
		commit: typeof search.commit === 'string' ? search.commit : undefined,
	}),
	loaderDeps: ({ search }) => search,
	loader: ({ abortController, params, deps }) =>
		loadPublishReview({
			signal: abortController.signal,
			data: { ...params, ...deps },
		}),
	head: ({ loaderData }) =>
		documentHead(
			loaderData && 'head' in loaderData ? loaderData.head : undefined,
		),
	component: Page,
})
function Page() {
	const params = Route.useParams()
	const data = Route.useLoaderData()
	if ('error' in data) {
		return (
			<section
				data-testid="approve-publish-commit-error"
				{...css(illustratedErrorPageCss)}
			>
				<h1 {...css(illustratedErrorHeadingCss)}>{data.error}</h1>
			</section>
		)
	}
	// A successful promotion can stay on this page while the listing syncs.
	// A new pin or a refreshed HEAD must start its own review and receipt.
	const { package: pkg, pendingCommit, pendingIsDefaultHead } = data.payload
	return (
		<AccountPackageApprovePublishRoute
			key={`${pkg.id}:${pendingCommit}:${pendingIsDefaultHead}`}
			{...params}
			payload={data.payload}
		/>
	)
}
