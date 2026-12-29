/** @jsxImportSource @emotion/react */
import { createFileRoute } from '@tanstack/react-router'
import { loadPageQuery, usePageQuery } from '../page-query.ts'
import { workspaceLibraryQuery } from '../workspace-library-query.ts'
import { homeOverviewQuery } from '../pages/workspace-home-sections.tsx'
import { WorkspaceHome } from '../pages/workspace-home.tsx'

export const Route = createFileRoute('/_app/@{$orgSlug}_/-/home')({
	staticData: {
		sessionVerification: 'page-data',
		workspaceSwitch: { section: 'home' },
		navigation: { rail: 'workspace', item: 'home' },
		orgScope: { section: 'home' },
	},

	shouldReload: ({ context }) => !context.inPlaceNavigation,
	loader: ({ context, params, preload }) =>
		loadPageQuery(
			context.queryClient,
			workspaceLibraryQuery(context.actorKey, { slug: params.orgSlug }),
			preload,
			{
				sections: [
					homeOverviewQuery(context.actorKey, { slug: params.orgSlug }),
				],
			},
		),
	head: () => ({ meta: [{ title: 'Home' }] }),
	component: Page,
})

function Page() {
	const { actorKey } = Route.useRouteContext()
	const { orgSlug } = Route.useParams()
	const { data } = usePageQuery(
		workspaceLibraryQuery(actorKey, { slug: orgSlug }),
	)
	return <WorkspaceHome slug={orgSlug} data={data} actorKey={actorKey} />
}
