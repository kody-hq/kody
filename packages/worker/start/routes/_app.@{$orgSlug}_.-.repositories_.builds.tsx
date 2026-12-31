/** @jsxImportSource @emotion/react */
import { createFileRoute } from '@tanstack/react-router'
import { buildFilters } from '#universal/builds.ts'
import { loadPageQuery } from '../page-query.ts'
import { buildListQuery } from '../builds-query.ts'
import { AccountManagementShell } from '../pages/account-management-components.tsx'
import { BuildHistory } from '../pages/build-history.tsx'

export const Route = createFileRoute(
	'/_app/@{$orgSlug}_/-/repositories_/builds',
)({
	staticData: {
		sessionVerification: 'page-data',
		filterSearchKeys: [
			'repo',
			'q',
			'state',
			'kind',
			'period',
			'before',
			'after',
		],
		workspaceSwitch: { section: 'repositories', suffix: ['builds'] },
		navigation: { rail: 'workspace', item: 'repositories' },
		orgScope: { section: 'repositories' },
		shell: { gutters: 'page' },
	},
	beforeLoad: ({ params, location }) => ({
		pageQueryInput: {
			orgSlug: params.orgSlug,
			...buildFilters(location.searchStr),
		},
	}),
	shouldReload: ({ context }) => !context.inPlaceNavigation,
	loader: ({ context, preload }) =>
		loadPageQuery(
			context.queryClient,
			buildListQuery(context.actorKey, context.pageQueryInput),
			preload,
		),
	head: () => ({ meta: [{ title: 'Builds' }] }),
	component: Page,
})
function Page() {
	const { actorKey, pageQueryInput, pageLocation } = Route.useRouteContext()
	const { orgSlug } = pageQueryInput
	return (
		<AccountManagementShell layout="list" currentHref={pageLocation.href}>
			<BuildHistory
				key={actorKey + ':' + orgSlug}
				actorKey={actorKey}
				input={pageQueryInput}
				currentHref={pageLocation.href}
			/>
		</AccountManagementShell>
	)
}
