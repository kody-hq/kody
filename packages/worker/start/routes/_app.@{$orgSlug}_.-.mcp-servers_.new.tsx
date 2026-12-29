/** @jsxImportSource @emotion/react */
import { mcpServerNamePattern } from '@kody-internal/shared/mcp-servers.ts'
import { readAddServerPrefill } from '#universal/hosted-mcp-presets.ts'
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
	beforeLoad: ({ params, location }) => {
		const { name, url, listingRevision } = readAddServerPrefill(location.href)
		// Keep the custom URL out of the query key and server function input.
		return {
			pageQueryInput: {
				orgSlug: params.orgSlug,
				...(url && mcpServerNamePattern.test(name)
					? { hostedName: name, listingRevision }
					: {}),
			},
		}
	},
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
	const { payload, hostedPreset } = usePageData()
	const { pageLocation: location } = Route.useRouteContext()
	return (
		<AccountMcpServersPage
			payload={payload}
			hostedPreset={hostedPreset}
			currentHref={location.href}
			selection={{ selectedId: null, isCreating: true }}
		/>
	)
}

function usePageData() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	return usePageQuery(pageQuery(actorKey, pageQueryInput)).data
}
