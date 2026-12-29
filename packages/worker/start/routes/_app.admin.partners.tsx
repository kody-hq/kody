/** @jsxImportSource @emotion/react */
import { loadPageQuery, createPageQuery, usePageQuery } from '../page-query.ts'
import { createFileRoute } from '@tanstack/react-router'
import { AdminPartnersPage } from '../pages/admin-partners.tsx'
import { loadAdminPartners } from '#start/server/admin-partners'
import { documentHead } from '../components/document-head.ts'
const pageQuery = createPageQuery('loadAdminPartners', loadAdminPartners, {
	freshAuthorization: true,
})

export const Route = createFileRoute('/_app/admin/partners')({
	staticData: {
		sessionVerification: 'page-data',
		navigation: { rail: 'admin', item: 'partners' },
	},
	loaderDeps: ({ search }) => search,
	context: ({ location }) => ({
		pageQueryInput: { returnTo: location.pathname + location.searchStr },
	}),
	loader: ({ context, preload }) =>
		loadPageQuery(
			context.queryClient,
			pageQuery(context.actorKey, context.pageQueryInput),
			preload,
		),
	head: ({ loaderData }) => documentHead(loaderData?.head),
	component: PartnersPage,
})
function PartnersPage() {
	const data = usePageData()
	return data.forbidden ? (
		<p>Forbidden</p>
	) : (
		<AdminPartnersPage payload={data.payload} />
	)
}

function usePageData() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	return usePageQuery(pageQuery(actorKey, pageQueryInput)).data
}
