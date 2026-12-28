/** @jsxImportSource @emotion/react */
import { createFileRoute } from '@tanstack/react-router'
import { createPageQuery, loadPageQuery, usePageQuery } from '../page-query.ts'
import { loadMcpServerInputPage } from '#start/server/mcp-server-input'
import { NotFoundPage } from '../components/not-found-page.tsx'
import { documentHead } from '../components/document-head.ts'
import { AccountMcpServerInputPage } from '../pages/account-mcp-server-input.tsx'
const pageQuery = createPageQuery(
	'loadMcpServerInputPage',
	loadMcpServerInputPage,
	{ staleTime: 0, gcTime: 0, freshAuthorization: true },
)
export const Route = createFileRoute(
	'/_app/@{$orgSlug}_/-/mcp-servers_/$serverId_/input/$inputId',
)({
	staticData: {
		sessionVerification: 'page-data',
		workspaceSwitch: {
			section: 'mcp-servers',
			suffix: [{ param: 'serverId' }],
		},
		navigation: { rail: 'workspace', item: 'credentials' },
		orgScope: { section: 'mcp-servers' },
	},
	context: ({ params }) => ({
		pageQueryInput: {
			orgSlug: params.orgSlug,
			serverId: params.serverId,
			inputId: params.inputId,
		},
	}),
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
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	const { data } = usePageQuery(pageQuery(actorKey, pageQueryInput))
	const { pageLocation: location } = Route.useRouteContext()
	return data.payload ? (
		<AccountMcpServerInputPage
			payload={data.payload}
			currentHref={location.href}
		/>
	) : (
		<NotFoundPage />
	)
}
