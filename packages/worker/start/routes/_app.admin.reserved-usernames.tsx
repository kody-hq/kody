/** @jsxImportSource @emotion/react */
import { AdminForbidden } from '../components/admin-forbidden.tsx'
import { loadPageQuery, createPageQuery, usePageQuery } from '../page-query.ts'
import { createFileRoute } from '@tanstack/react-router'
import { AdminReservedUsernamesPage } from '../pages/admin-reserved-usernames.tsx'
import { loadAdminReservedUsernames } from '#start/server/admin-reserved-usernames'
import { documentHead } from '../components/document-head.ts'
const pageQuery = createPageQuery(
	'loadAdminReservedUsernames',
	loadAdminReservedUsernames,
	{ freshAuthorization: true },
)

export const Route = createFileRoute('/_app/admin/reserved-usernames')({
	staticData: {
		sessionVerification: 'page-data',
		navigation: { rail: 'admin', item: 'reserved-usernames' },
	},
	context: ({ location }) => ({
		pageQueryInput: { returnTo: location.pathname },
	}),
	loader: ({ context, preload }) =>
		loadPageQuery(
			context.queryClient,
			pageQuery(context.actorKey, context.pageQueryInput),
			preload,
		),
	head: ({ loaderData }) => documentHead(loaderData?.head),
	component: ReservedUsernamesPage,
})
function ReservedUsernamesPage() {
	const data = usePageData()
	const { pageLocation: location } = Route.useRouteContext()
	return data.forbidden ? (
		<AdminForbidden />
	) : (
		<AdminReservedUsernamesPage
			payload={data.payload}
			currentHref={location.href}
		/>
	)
}

function usePageData() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	return usePageQuery(pageQuery(actorKey, pageQueryInput)).data
}
