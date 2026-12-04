/** @jsxImportSource @emotion/react */
import { ensurePageQuery } from '../page-query.ts'
import { createFileRoute, notFound } from '@tanstack/react-router'
import { AccountConnectionsPage } from '../pages/account-connections.tsx'
import { connectionUsageQuery } from '../connection-usage-query.ts'
import { staticDocumentHead } from '../components/document-head.ts'

export const Route = createFileRoute('/_app/@{$orgSlug}_/-/agents_/usage')({
	staticData: {
		sessionVerification: 'page-data',
		workspaceSwitch: { section: 'agents', suffix: ['usage'] },
		navigation: { rail: 'workspace', item: 'agents' },
		orgScope: { section: 'agents' },
	},
	loaderDeps: ({ search }) => search,
	context: ({ location, params }) => {
		if (!params.orgSlug) throw notFound()
		return {
			orgSlug: params.orgSlug,
			pageQueryInput: location.pathname + location.searchStr,
		}
	},
	loader: async ({ context, preload }) => {
		await ensurePageQuery(
			context.queryClient,
			connectionUsageQuery(context.actorKey, context.orgSlug),
			preload,
		)
	},
	head: staticDocumentHead('orgAgents'),
	component: Page,
})
function Page() {
	const { pageQueryInput, orgSlug } = Route.useRouteContext()
	return (
		<AccountConnectionsPage
			view={{ kind: 'usage' }}
			currentHref={pageQueryInput}
			orgSlug={orgSlug}
		/>
	)
}
