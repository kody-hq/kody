/** @jsxImportSource @emotion/react */
import { textSearch, withoutTextSearch } from '../filter-search.ts'
import { loadPageQuery, usePageQuery } from '../page-query.ts'
import { createFileRoute } from '@tanstack/react-router'
import { AccountMcpServersPage } from '../pages/account-mcp-servers.tsx'
import { mcpServersPageQuery as pageQuery } from '../mcp-servers-query.ts'
import { documentHead } from '../components/document-head.ts'

export const Route = createFileRoute('/_app/@{$orgSlug}_/-/mcp-servers_/new')({
	staticData: {
		sessionVerification: 'page-data',
		presentationSearchKeys: ['q'],
		workspaceSwitch: { section: 'mcp-servers', suffix: ['new'] },
		navigation: { rail: 'workspace', item: 'credentials' },
		orgScope: { section: 'mcp-servers' },
	},
	validateSearch: textSearch,
	loaderDeps: ({ search }) => withoutTextSearch(search),
	beforeLoad: ({ params }) => ({
		pageQueryInput: { orgSlug: params.orgSlug, serverId: undefined },
	}),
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
	const { payload } = usePageData()
	const { pageLocation: location } = Route.useRouteContext()
	return (
		<AccountMcpServersPage
			payload={payload}
			currentHref={location.href}
			selection={{ selectedId: null, isCreating: true }}
		/>
	)
}

function usePageData() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	return usePageQuery(pageQuery(actorKey, pageQueryInput)).data
}
