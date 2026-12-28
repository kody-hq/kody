/** @jsxImportSource @emotion/react */
import { loadPageQuery, usePageQuery } from '../page-query.ts'
import { createFileRoute, notFound } from '@tanstack/react-router'
import { AccountConnectionsPage } from '../pages/account-connections.tsx'
import { connectionsPageQuery as pageQuery } from '../connections-page-query.ts'
import { staticDocumentHead } from '../components/document-head.ts'

export const Route = createFileRoute('/_app/@{$orgSlug}_/-/agents')({
	staticData: {
		sessionVerification: 'page-data',
		presentationSearchKeys: ['q', 'host'],
		workspaceSwitch: { section: 'agents' },
		navigation: { rail: 'workspace', item: 'agents' },
		orgScope: { section: 'agents' },
	},
	beforeLoad: ({ location, params }) => {
		if (!params.orgSlug) throw notFound()
		return {
			queryInput: { orgSlug: params.orgSlug, view: 'list' as const },
			pageQueryInput: location.pathname + location.searchStr,
		}
	},
	shouldReload: ({ context }) => !context.inPlaceNavigation,
	loader: ({ context, preload }) =>
		loadPageQuery(
			context.queryClient,
			pageQuery(context.actorKey, context.queryInput),
			preload,
		),
	head: staticDocumentHead('orgAgents'),
	component: Page,
})
function Page() {
	const { payload } = usePageData()
	const { pageQueryInput, queryInput } = Route.useRouteContext()
	return (
		<AccountConnectionsPage
			view={{ kind: 'list' }}
			payload={payload}
			currentHref={pageQueryInput}
			orgSlug={queryInput.orgSlug}
		/>
	)
}

function usePageData() {
	const { actorKey, queryInput } = Route.useRouteContext()
	return usePageQuery(pageQuery(actorKey, queryInput)).data
}
