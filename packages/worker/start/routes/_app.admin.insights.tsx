/** @jsxImportSource @emotion/react */
import { AdminForbidden } from '../components/admin-forbidden.tsx'
import { loadPageQuery, createPageQuery, usePageQuery } from '../page-query.ts'
import { createFileRoute } from '@tanstack/react-router'
import { AdminInsightsRoute } from '../pages/admin-insights.tsx'
import { loadAdminInsights } from '#start/server/admin-insights'
import { documentHead } from '../components/document-head.ts'
const pageQuery = createPageQuery('loadAdminInsights', loadAdminInsights, {
	freshAuthorization: true,
})

export const Route = createFileRoute('/_app/admin/insights')({
	staticData: {
		sessionVerification: 'page-data',
		presentationSearchKeys: ['tab', 'period'],
		navigation: { rail: 'admin', item: 'insights' },
	},
	context: () => ({ pageQueryInput: undefined }),
	shouldReload: ({ context }) => !context.inPlaceNavigation,
	loader: ({ context, preload }) =>
		loadPageQuery(
			context.queryClient,
			pageQuery(context.actorKey, context.pageQueryInput),
			preload,
		),
	head: ({ loaderData }) => documentHead(loaderData?.head),
	component: Page,
})
function Page() {
	const data = usePageData()
	return data.forbidden ? (
		<AdminForbidden />
	) : (
		<AdminInsightsRoute data={data.payload} />
	)
}

function usePageData() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	return usePageQuery(pageQuery(actorKey, pageQueryInput)).data
}
