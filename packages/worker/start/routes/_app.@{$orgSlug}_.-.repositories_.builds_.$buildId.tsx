/** @jsxImportSource @emotion/react */
import { createFileRoute } from '@tanstack/react-router'
import { buildView } from '#universal/builds.ts'
import { loadPageQuery } from '../page-query.ts'
import { buildDetailQuery } from '../builds-query.ts'
import { AccountManagementShell } from '../pages/account-management-components.tsx'
import { BuildPage } from '../pages/workspace-builds.tsx'

export const Route = createFileRoute(
	'/_app/@{$orgSlug}_/-/repositories_/builds_/$buildId',
)({
	staticData: {
		sessionVerification: 'page-data',
		presentationSearchKeys: [
			'repo',
			'q',
			'state',
			'kind',
			'period',
			'before',
			'after',
			'stage',
			'log',
			'executor',
			'compare',
			'line',
		],
		workspaceSwitch: { section: 'repositories', suffix: ['builds'] },
		navigation: { rail: 'workspace', item: 'repositories' },
		orgScope: { section: 'repositories' },
		shell: { gutters: 'page' },
	},
	context: ({ params }) => ({
		pageQueryInput: { orgSlug: params.orgSlug, id: params.buildId },
	}),
	shouldReload: ({ context }) => !context.inPlaceNavigation,
	loader: ({ context, preload }) =>
		loadPageQuery(
			context.queryClient,
			buildDetailQuery(context.actorKey, context.pageQueryInput),
			preload,
		),
	head: ({ params }) => ({
		meta: [{ title: 'Build ' + params.buildId.slice(-10) }],
	}),
	component: Page,
})
function Page() {
	const { actorKey, pageQueryInput, pageLocation } = Route.useRouteContext()
	return (
		<AccountManagementShell layout="list" currentHref={pageLocation.href}>
			<BuildPage
				key={JSON.stringify([actorKey, pageQueryInput])}
				actorKey={actorKey}
				{...pageQueryInput}
				view={buildView(pageLocation.searchStr)}
			/>
		</AccountManagementShell>
	)
}
