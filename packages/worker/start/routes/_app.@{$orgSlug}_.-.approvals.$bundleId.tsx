import { createFileRoute } from '@tanstack/react-router'
import {
	createPageQuery,
	ensurePageQuery,
	usePageQuery,
} from '../page-query.ts'
import { loadApprovalBundle } from '#start/server/approval-bundles'
import {
	ApprovalBundleRoute,
	ApprovalBundleFailure,
} from '../pages/approval-bundle.tsx'
const pageQuery = createPageQuery('loadApprovalBundle', loadApprovalBundle, {
	freshAuthorization: true,
})
export const Route = createFileRoute(
	'/_app/@{$orgSlug}_/-/approvals/$bundleId',
)({
	staticData: {
		sessionVerification: 'page-data',
		navigation: { rail: 'workspace', item: 'waiting' },
		orgScope: {},
		shell: { mode: 'focused' },
	},
	context: ({ params }) => ({
		pageQueryInput: { orgSlug: params.orgSlug, bundleId: params.bundleId },
	}),
	loader: async ({ context, preload }) => {
		await ensurePageQuery(
			context.queryClient,
			pageQuery(context.actorKey, context.pageQueryInput),
			preload,
		)
	},
	head: () => ({
		meta: [
			{ title: 'Review approvals' },
			{ name: 'robots', content: 'noindex, nofollow' },
		],
	}),
	errorComponent: BundleError,
	component: Page,
})
function BundleError() {
	const { orgSlug } = Route.useParams()
	return <ApprovalBundleFailure orgSlug={orgSlug} />
}

function Page() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	const options = pageQuery(actorKey, pageQueryInput)
	const { data: payload } = usePageQuery(options)
	return (
		<ApprovalBundleRoute
			key={`${actorKey}:${pageQueryInput.orgSlug}:${pageQueryInput.bundleId}`}
			payload={payload}
			orgSlug={pageQueryInput.orgSlug}
			bundleId={pageQueryInput.bundleId}
			queryKey={options.queryKey}
		/>
	)
}
