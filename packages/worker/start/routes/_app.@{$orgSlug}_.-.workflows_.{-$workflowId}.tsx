/** @jsxImportSource @emotion/react */
import { loadWorkflowsQuery, useWorkflowsPage } from '../workflows-query.ts'
import { collectionSearch } from '../filter-search.ts'
import { createFileRoute, stripSearchParams } from '@tanstack/react-router'
import { AccountWorkflowsPage } from '../pages/account-workflows.tsx'
import { documentHead } from '../components/document-head.ts'

export const Route = createFileRoute(
	'/_app/@{$orgSlug}_/-/workflows_/{-$workflowId}',
)({
	staticData: {
		sessionVerification: 'page-data',
		presentationSearchKeys: ['q', 'view'],
		workspaceSwitch: {
			section: 'workflows',
			suffix: [{ param: 'workflowId', optional: true }],
		},
		navigation: { rail: 'workspace', item: 'workflows' },
		orgScope: { section: 'workflows' },
	},
	validateSearch: collectionSearch,
	search: { middlewares: [stripSearchParams({ view: 'active' })] },
	loaderDeps: ({ search }) => ({
		selected: search.selected,
	}),
	beforeLoad: ({ params, search }) => ({
		pageQueryInput: {
			orgSlug: params.orgSlug,
			workflowId: params.workflowId?.trim() || search.selected?.trim() || null,
		},
	}),
	shouldReload: ({ context }) => !context.inPlaceNavigation,
	loader: ({ context, preload }) =>
		loadWorkflowsQuery(
			context.queryClient,
			context.actorKey,
			context.pageQueryInput,
			preload,
		),
	head: ({ loaderData }) => documentHead(loaderData?.head),
	component: Page,
})
function Page() {
	const { actorKey, pageLocation, pageQueryInput } = Route.useRouteContext()
	const payload = useWorkflowsPage(actorKey, pageQueryInput)
	return (
		<AccountWorkflowsPage
			key={JSON.stringify([actorKey, pageQueryInput.orgSlug])}
			selectedId={pageQueryInput.workflowId}
			payload={payload}
			currentHref={pageLocation.href}
		/>
	)
}
