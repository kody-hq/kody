import { AdminForbidden } from '../components/admin-forbidden.tsx'
import { createFileRoute } from '@tanstack/react-router'
import { loadAdminClientVersions } from '#start/server/admin-client-versions'
import { createPageQuery, loadPageQuery, usePageQuery } from '../page-query.ts'
import { documentHead } from '../components/document-head.ts'
import { AdminClientVersionsPage } from '../pages/admin-client-versions.tsx'

const pageQuery = createPageQuery(
	'loadAdminClientVersions',
	loadAdminClientVersions,
	{
		freshAuthorization: true,
	},
)

export const Route = createFileRoute('/_app/admin/insights_/client-versions')({
	staticData: {
		sessionVerification: 'page-data',
		navigation: { rail: 'admin', item: 'insights' },
	},
	loader: ({ context, preload }) =>
		loadPageQuery(
			context.queryClient,
			pageQuery(context.actorKey, undefined),
			preload,
		),
	head: ({ loaderData }) => documentHead(loaderData?.head),
	component: Page,
})

function Page() {
	const { actorKey } = Route.useRouteContext()
	const { data } = usePageQuery(pageQuery(actorKey, undefined))
	return data.forbidden ? (
		<AdminForbidden />
	) : (
		<AdminClientVersionsPage data={data.payload} />
	)
}
