/** @jsxImportSource @emotion/react */
import { AdminForbidden } from '../components/admin-forbidden.tsx'
import { loadPageQuery, createPageQuery, usePageQuery } from '../page-query.ts'
import { createFileRoute } from '@tanstack/react-router'
import { AdminCodemodsPage } from '../pages/admin-codemods.tsx'
import { loadAdminCodemods } from '#start/server/admin-codemods'
import { documentHead } from '../components/document-head.ts'
const pageQuery = createPageQuery('loadAdminCodemods', loadAdminCodemods, {
	freshAuthorization: true,
})

export const Route = createFileRoute('/_app/admin/codemods')({
	staticData: {
		sessionVerification: 'page-data',
		navigation: { rail: 'admin', item: 'codemods' },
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
	component: CodemodsPage,
})
function CodemodsPage() {
	const { data, isRefetchError } = usePageData()
	const { pageLocation: location } = Route.useRouteContext()
	return data.forbidden ? (
		<AdminForbidden />
	) : (
		<AdminCodemodsPage
			payload={data.payload}
			currentHref={location.href}
			historyRefreshFailed={isRefetchError}
		/>
	)
}

function usePageData() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	return usePageQuery(pageQuery(actorKey, pageQueryInput))
}
