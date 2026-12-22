/** @jsxImportSource @emotion/react */
import { AdminForbidden } from '../components/admin-forbidden.tsx'
import { loadPageQuery, createPageQuery, usePageQuery } from '../page-query.ts'
import { createFileRoute } from '@tanstack/react-router'
import { AdminFeatureFlagsPage } from '../pages/admin-feature-flags.tsx'
import { loadAdminFeatureFlags } from '#start/server/admin-feature-flags'
import { documentHead } from '../components/document-head.ts'
const pageQuery = createPageQuery(
	'loadAdminFeatureFlags',
	loadAdminFeatureFlags,
	{ freshAuthorization: true },
)

export const Route = createFileRoute('/_app/admin/feature-flags')({
	staticData: {
		sessionVerification: 'page-data',
		navigation: { rail: 'admin', item: 'feature-flags' },
	},
	validateSearch: (search: Record<string, unknown>) => search,
	context: () => ({ pageQueryInput: undefined }),
	loader: ({ context, preload }) =>
		loadPageQuery(
			context.queryClient,
			pageQuery(context.actorKey, context.pageQueryInput),
			preload,
		),
	head: ({ loaderData }) => documentHead(loaderData?.head),
	component: FeatureFlagsPage,
})
function FeatureFlagsPage() {
	const data = usePageData()
	const { pageLocation: location } = Route.useRouteContext()
	return data.forbidden ? (
		<AdminForbidden />
	) : (
		<AdminFeatureFlagsPage payload={data.payload} currentHref={location.href} />
	)
}

function usePageData() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	return usePageQuery(pageQuery(actorKey, pageQueryInput)).data
}
